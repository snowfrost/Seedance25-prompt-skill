const cp = require('node:child_process'), fs = require('node:fs');
const assert = require('node:assert/strict');
const read = fs.readFileSync;
fs.readFileSync = (p,...args) => String(p).includes('.config') ? 'mock' : read(p,...args);
const mode = process.env.MODE;
cp.spawnSync = (_, args, opts) => {
  if (args.includes('--file')) return {status:0,stdout:JSON.stringify({pass:true, file_path:args.at(-1),
    file_name:'a.md',file_size:1,file_ext:'md',content_type:'text/markdown',media_type:1})};
  assert.ok(opts.input.includes('temporary_secret'));
  assert.ok(!JSON.stringify(args).includes('temporary_secret'));
  console.log('call upload');
  return {status:mode==='upload-failed' ? 1 : 0};
};
global.fetch = async (url,opts) => {
  const ep = url.split('/').at(-1);
  const data = JSON.parse(opts.body);
  assert.equal(data.knowledge_base_id,'demo');
  if (ep==='check_repeated_names') assert.deepEqual(data.params.map(x=>x.name),['a.md','review']);
  console.log('call '+ep);
  return {ok:true, json:async()=>({code:0,data:{media_id:'demo',cos_credential:{
    secret_id:'a',secret_key:'temporary_secret',token:'fake',bucket_name:'a',region:'a',cos_key:'a',
    start_time:1,expired_time:2},results:mode==='invalid'?[]:[{is_repeated:false},{is_repeated:mode==='duplicate'}]}})};
};
