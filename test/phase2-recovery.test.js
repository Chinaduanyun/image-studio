const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');

for (const fault of ['wire','partial-receipt','partial-image','archive','commit','missing-image','conflict','background-conflict','delete-race','delete-interrupted','post-commit','quick-partial-image','quick-commit']) {
  test(`cold restart twice: ${fault} preserves one charge, never reposts or revives deleted assets`, t=>{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'phase2-recovery-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const run = phase => {
      const child = spawnSync(process.execPath,[require.resolve('./phase2-recovery.cjs'),phase,fault],{
        env:{DATA_DIR:dir,PATH:process.env.PATH,NODE_OPTIONS:process.env.NODE_OPTIONS || ''},timeout:15000,encoding:'utf8'
      });
      assert.equal(child.status,phase === 'start' ? 71 : 0,`${phase}: ${child.stderr || child.error}`);
      if (phase !== 'start') assert.equal(child.stdout,'verified');
      return fs.readFileSync(path.join(dir,'events'),'utf8').trim().split('\n');
    };
    const alreadySettled = ['delete-interrupted','post-commit'].includes(fault);
    assert.deepEqual(run('start'),alreadySettled ? ['post','settled'] : ['post']);
    const readStore = () => JSON.parse(fs.readFileSync(path.join(dir,'app-data.json'),'utf8'));
    const initial = readStore();
    const [before] = initial.spendLogs;
    assert.equal(before.settled,alreadySettled);
    if (fault === 'delete-interrupted') assert.equal(before.assetDeletionStatus,'pending');
    if (fault.endsWith('partial-image')) {
      const folder = path.join(dir,'images');
      const candidate = fs.readdirSync(folder).find(name=>name.endsWith('.tmp'));
      assert.equal(fs.statSync(path.join(folder,candidate)).size,9);
    }
    const image = path.join(dir,'images','phase2_result_0.png');
    if (fault === 'missing-image') fs.renameSync(image,`${image}.unavailable`);
    if (fault.endsWith('conflict')) fs.writeFileSync(image,'truncated');
    const blocked = fault === 'partial-receipt' || fault.endsWith('conflict');
    const expected = fault.startsWith('quick') || blocked ? ['post'] : ['post','settled'];
    let completion = before.completedAt;
    for (let i=0;i<2;i++) {
      const phase = blocked ? 'blocked' : fault === 'delete-race' && !i ? 'race' : 'recover';
      assert.deepEqual(run(phase),expected);
      const restored = readStore();
      assert.equal(restored.users[before.email].balanceMicros,initial.users[before.email].balanceMicros);
      if (!blocked) {
        completion ||= restored.spendLogs[0].completedAt;
        assert.ok(completion); assert.equal(restored.spendLogs[0].completedAt,completion);
      }
      if (fault === 'partial-receipt') assert.equal(fs.statSync(path.join(dir,'pending-results','phase2.json.tmp')).size,9);
      if (fault.endsWith('conflict')) assert.equal(fs.readFileSync(image,'utf8'),'truncated');
    }
  });
}
