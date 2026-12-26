const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const skill = path.resolve(__dirname, '../seedance25-prompt');

test('asset omission, short and extended timelines', () => {
  const ref = path.join(skill, 'references');
  for (const number of ['00','01']) {
    const text = fs.readFileSync(path.join(ref, fs.readdirSync(ref).find(x=>x.startsWith(number))), 'utf8');
    for (const [duration, low, high, cap] of [[30,4,6,10],[180,12,15,15]]) {
      assert.ok(text.includes(duration + ' 秒分 ' + low + '-' + high + ' 段'));
      for(let n=low;n<=high;n++) {
        assert.ok(Math.floor(duration/n)>=3 && Math.ceil(duration/n)<=cap);
      }
    }
    assert.match(text, /无素材/);
    assert.match(text, /模式二按连续时间块/);
  }
});

for (const mode of ['missing', 'duplicate', 'invalid', 'success', 'upload-failed']) {
  test('ima ' + mode, () => {
    const script = path.join(skill, 'scripts', 'ima-sync.cjs');
    const result = spawnSync(process.execPath, ['-r', path.join(__dirname,'mock.cjs'), script,
      '--file',__filename,'--title','review', ...mode === 'missing' ? [] : ['--kb','demo','--folder','dest']],
      {env:{...process.env, IMA_KB:'',IMA_FOLDER:'', MODE:mode}, encoding:'utf8'});
    assert.equal(result.status, ['duplicate','success'].includes(mode) ? 0 : 1);
    const calls = result.stdout.split('\n').filter(x=>x.startsWith('call '));
    const steps = ['call check_repeated_names','call create_media','call upload','call add_knowledge'];
    assert.deepEqual(calls,steps.slice(0,{missing:0,duplicate:1,invalid:1,success:4,'upload-failed':3}[mode]));
    assert.doesNotMatch(result.stdout + result.stderr, /temporary_secret/);
  });
}
