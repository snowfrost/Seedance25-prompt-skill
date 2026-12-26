#!/usr/bin/env node
'use strict';

/**
 * ima 知识库上传（备用 API 通道）— 每日电影精读同步用
 *
 * 仅在用户批准同步及目标位置后执行。
 * node ima-sync.cjs --file archive.md --title Title --kb ID --folder ID
 * Credentials: ~/.config/ima/client_id and ~/.config/ima/api_key
 *
 * 链路：preflight-check.cjs → check_repeated_names → create_media → cos-upload.cjs → add_knowledge
 *
 * ⚠️ 历史踩坑（已在本脚本内规避）：
 *   1. ima API 响应统一为 {code, msg, data} 包装 → 必须先判 code===0 再取 data
 *   2. create_media 的 media_id（90 字符）与 cos_key（73 字符）很长 → 必须从 JSON 原样透传，禁止手工抄写/截断
 *   3. cos-upload 与 add_knowledge 的 cos_key 必须来自同一来源（create_media 响应）
 *   4. Node spawnSync 判子进程退出码用 `status`，**不是 `statusCode`**（后者恒 undefined，!==0 恒真）
 *   5. 中间产物不要放 /tmp（Git Bash 的 /tmp ≠ Python 的 C:\tmp），一律用完整 Windows 绝对路径
 *
 * 退出码：0=成功或同名跳过；1=失败
 */

const fs = require('fs');
const { spawnSync } = require('child_process');

const path = require('node:path');
const HOME = require('node:os').homedir();
const SKILL = process.env.IMA_SCRIPTS || path.join(HOME, '.workbuddy/skills/ima-skill/knowledge-base/scripts');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 2) {
    if (!['--file','--title','--folder','--kb'].includes(argv[i]) ||
        !argv[i+1]?.trim() || argv[i+1].startsWith('--') || Object.hasOwn(out, argv[i].slice(2))) {
      console.error('Invalid or duplicate argument');
      process.exit(1);
    }
    out[argv[i].replace(/^--/, '')] = argv[i + 1];
  }
  return out;
}

const args = parseArgs(process.argv);
const FILE = args.file;
const TITLE = args.title;
const KB = (args.kb || process.env.IMA_KB || '').trim();
const FOLDER = (args.folder || process.env.IMA_FOLDER || '').trim();

if (!FILE || !TITLE || !KB || !FOLDER || !fs.statSync(FILE, {throwIfNoEntry: false})?.isFile()) {
  console.error('Usage: node ima-sync.cjs --file <path> --title <title> --kb <kb_id> --folder <folder_id>');
  process.exit(1);
}

function credential(name) {
  try {
    const value = fs.readFileSync(path.join(HOME, '.config/ima', name), 'utf8').trim();
    if (value) return value;
  } catch {}
  console.error('Missing ima credentials');
  process.exit(1);
}
const clientId = credential('client_id');
const apiKey = credential('api_key');

async function api(ep, body) {
  const r = await fetch('https://ima.qq.com/openapi/wiki/v1/' + ep, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: {
      'ima-openapi-clientid': clientId,
      'ima-openapi-apikey': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error('HTTP');
  return r.json();
}

(async () => {
  // 1. preflight（校验类型/大小，并抽出 create_media 所需元数据）
  const pf = spawnSync(process.execPath, [path.join(SKILL, 'preflight-check.cjs'), '--file', FILE],
                       { encoding: 'utf8', timeout: 30000 });
  if (pf.status !== 0) throw new Error('preflight');
  const info = JSON.parse(pf.stdout);
  if (!info.pass || !info.file_name || !info.media_type || !info.content_type || !info.file_ext ||
      !(info.file_size > 0) || fs.realpathSync(FILE) !== fs.realpathSync(info.file_path)) {
    throw new Error('invalid file metadata');
  }

  // 2. 同名检查
  const names = [...new Set([info.file_name, TITLE])];
  const chk = await api('check_repeated_names', {
    knowledge_base_id: KB, folder_id: FOLDER,
    params: names.map(name => ({ name, media_type: info.media_type })),
  });
  const rows = chk.data?.results;
  if (chk.code !== 0 || !Array.isArray(rows) || rows.length !== names.length ||
      rows.some(r => typeof r.is_repeated !== 'boolean')) throw new Error('duplicate check');
  const dup = rows.some(r => r.is_repeated);
  console.log('[is_repeated]', dup);
  if (dup) { console.log('SKIP: 同名文件已存在，跳过上传'); process.exit(0); }

  // 3. create_media 取 COS 凭证
  const cm = await api('create_media', {
    file_name: info.file_name,
    file_size: info.file_size,
    content_type: info.content_type,
    knowledge_base_id: KB,
    file_ext: info.file_ext,
  });
  if (cm.code !== 0) throw new Error('create media');
  const mediaId = cm.data.media_id;
  const cred = cm.data.cos_credential;

  // 4. 传 COS
  if (!mediaId || ['secret_id','secret_key','token','bucket_name','region','cos_key','start_time','expired_time']
      .some(k => !cred?.[k])) throw new Error('incomplete upload credentials');
  // Keep transient secrets out of command lines and logs. Adapt argv in the child only.
  const runner = "const args=JSON.parse(require('node:fs').readFileSync(0,'utf8'));" +
                 "process.argv=[process.execPath,...args];require(args[0]);";
  const args = [path.resolve(SKILL, 'cos-upload.cjs'), '--file', info.file_path,
    '--secret-id', cred.secret_id, '--secret-key', cred.secret_key, '--token', cred.token,
    '--bucket', cred.bucket_name, '--region', cred.region, '--cos-key', cred.cos_key,
    '--content-type', info.content_type, '--start-time', String(cred.start_time),
    '--expired-time', String(cred.expired_time)];
  const up = spawnSync(process.execPath, ['-e', runner],
    { input: JSON.stringify(args), encoding: 'utf8', timeout: 120000 });
  if (up.status !== 0) throw new Error('COS upload');

  // 5. 关联进知识库（传 folder_id 落到目标文件夹）
  const ak = await api('add_knowledge', {
    media_type: info.media_type,
    media_id: mediaId,
    title: TITLE,
    knowledge_base_id: KB,
    folder_id: FOLDER,
    file_info: {
      cos_key: cred.cos_key,
      file_size: info.file_size,
      last_modify_time: Math.floor(Date.now() / 1000),
      file_name: info.file_name,
    },
  });
  if (ak.code !== 0) throw new Error('add knowledge');
  console.log('SUCCESS');
})().catch(() => {
  console.error('Sync failed. Verify the target and existing uploads before retrying.');
  process.exitCode = 1;
});
