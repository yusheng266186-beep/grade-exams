'use strict';
// Real local ledger, image store, approvals and pilot receipts, with fake A/B services.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeSyntheticPng } = require('../orchestrator/synthetic.cjs');
const { confirm, load, identity, draft } = require('../engine/policy.cjs');
const { save, done } = require('../engine/records.cjs');
const { run } = require('../engine/runner.cjs');
const { teacher, revise } = require('../engine/post-actions.cjs');
const { config } = require('../engine/pilot.cjs');
const scoring = require('../engine/scoring.js');

module.exports = async function wo15(tmp) {
  const home=path.join(tmp,'wo15'),dir=path.join(home,'records'),file=path.join(home,'job.json');
  fs.mkdirSync(dir,{recursive:true});
  fs.mkdirSync(path.join(home,'papers'));
  for(let i=0;i<5;i++)makeSyntheticPng(path.join(home,'papers',i+'.png'),String(120+i));
  const job={source:'local',exam:'月考',question:'18',block:'18',maxScore:10,step:1,
    prompt:'求值',answer:'过程和结果',criteria:[{key:'计算',points:10,rule:'按步骤给分'}]};
  save(file,job);
  const local=require('../engine/local-source.cjs')(dir,load(file));
  const {scope,binding}=await local.page('info');
  const base=path.join(dir,scope);
  const read=s=>JSON.parse(fs.readFileSync(base+s,'utf8'));
  const checked=()=>read('.json').filter(done);
  const approval=()=>fs.readFileSync(base+'-approval.json','utf8');
  const stop=new AbortController().signal;
  const a={engine:'doubao',model:'Model A',effort:'high',cliId:'model-a'};
  const b={engine:'codebuddy',model:'Model B',effort:'max',cliId:'model-b',serviceRoute:'international'};
  let provider=a,mergeMode='balanced',interrupted=false;
  const calls=[],writes=[],prompts=[],logs=[];
  const page=async(op,arg)=>{
    if(op==='correct'||op==='submit')writes.push({op,...arg});
    const h=await local.page(op,arg);
    return {...h,scoring:provider,jobHash:identity(load(file)),step:1,maxScore:10,mergeMode,auditRate:1};
  };
  const score=async(role,rows,signal,policy,opts)=>{
    assert.equal(policy.model,provider.model);
    calls.push(...rows.map(r=>({role,key:r.imgKey,phase:opts.phase})));
    if(interrupted && role==='B')throw Object.assign(Error('HTTP 429'),{rateLimited:true});
    const total=(opts.phase==='revision'?6:8)+Number(role==='B');
    return {papers:rows.map(({id})=>({id,status:'OK',total,points:[total],note:'步骤完整'}))};
  };
  const input={question:async msg=>{prompts.push(msg);return msg.match(/「([^」]+)」/)[1];}};
  const approve=async()=>confirm(dir,await page('info'),input);
  const args=()=>({dir,page,input,score,stop,provider,mergeMode,log:s=>logs.push(s),n:2,chunkSize:1,
    pilot:config({...provider,batch:2,chunk:1,lanes:2,sentinel:'third',mergeMode})});
  const grade=(limit,opts)=>run({...args(),limit,auditRate:1,...opts});
  const audit=()=>grade(-2);
  const correction=()=>revise({...args(),recalculate:true,approveRules:approve});
  await approve();
  await grade(0);
  await assert.rejects(grade(1,{provider:{...a,cliId:'other-cli'}}),/重新试评/);
  assert.equal(writes.length,0);
  await grade(1);
  const original=checked()[0],receipt=approval();
  const [first,second]=original.plan;
  assert.ok(original.result.every(r=>r.a&&r.b));
  assert.equal(writes.length,1);

  // Force a real on-disk A-only checkpoint. A different CLI ID, even with
  // the same policy hash and display name, must run both lanes again.
  provider=b;
  interrupted=true;
  await assert.rejects(audit(),/429/);
  assert.ok(Object.keys(read('-audit-eval-cache.json').roles).length);
  interrupted=false;
  provider={...b,cliId:'new-cli-id'};
  calls.length=0;
  await audit();
  assert.deepEqual(calls.map(c=>c.role).sort(),['A','A','B','B']);
  const state=read('-audit.json');
  assert.ok(state.rows.every(r=>r.origPoints[0]===9 && r.label.startsWith('第1批')));
  const report=fs.readFileSync(base+'-抽查.md','utf8');
  for(const [key,value] of Object.entries(provider)){
    assert.equal(state[key],value);
    assert.ok(report.includes(value));
  }
  assert.ok(fs.existsSync(path.join(dir,state.policy+'-confirmed.json')));
  assert.equal(approval(),receipt);
  await audit();
  assert.equal(calls.length,4);
  for(const change of [{effort:'high'},{model:'Model C'},{serviceRoute:'internal'},{engine:'doubao'}]){
    provider={...provider,...change};
    calls.length=0;
    await audit();
    assert.equal(calls.length,4);
  }
  assert.equal(approval(),receipt);
  assert.equal(writes.length,1);

  // The previous review predates the new rubric and the direct teacher decision.
  save(file,{...job,answer:'补充等价解法'});
  provider=b;
  await teacher({...args(),paperId:first.id,score:3,phrase:'核定 9 → 3'});
  const decided=checked()[0].plan[0];
  assert.equal(decided.teacher.score,3);
  calls.length=0;
  await audit();
  assert.deepEqual(calls.map(r=>r.key),[second.imgKey,second.imgKey]);
  assert.deepEqual(read('-audit.json').rows.find(r=>r.id===first.id).teacher,decided.teacher);
  assert.equal(approval(),receipt);
  await approve();
  await assert.rejects(grade(1),/完成试评/);
  await grade(0);
  await grade(1);
  await grade(Infinity,{n:1,pilot:config({...b,batch:1,chunk:1,lanes:2,sentinel:'third'})});
  assert.deepEqual(checked()[0],{...original,plan:[decided,second]});
  assert.deepEqual(checked().map(x=>x.model),[a.model,b.model,b.model]);
  assert.equal(read('-audit-partial-2.json').totalPool,2);
  assert.equal(read('-audit.json').rows.length,5);
  assert.ok(read('-audit.json').rows.every(r=>r.origPoints));
  assert.equal(writes.filter(w=>w.op==='submit').length,3);

  // Recombine ratings across two different rubrics and engines in one operation.
  mergeMode=scoring.mode('low');
  calls.length=0;
  await correction();
  assert.equal(calls.length,0);
  assert.deepEqual(checked().map(x=>x.model),[a.model,b.model,b.model]);
  assert.deepEqual(checked()[0].plan[0],decided);
  assert.equal(checked()[0].policy,original.policy);
  assert.deepEqual((await page('history')).marks.map(m=>m.score),[3,8,8,8,8]);
  await audit();

  // Only one non-adjudicated paper still needs revision. The other batches
  // were already graded by B under the new rubric.
  calls.length=0;
  await revise(args());
  assert.deepEqual(calls.map(c=>c.key),[second.imgKey,second.imgKey]);
  assert.match(prompts.at(-1),/跳过 1 份/);
  assert.equal(checked()[0].plan[1].score,6);
  assert.ok(!fs.existsSync(base+'-audit.json'));
  await audit();
  provider=a;
  mergeMode='balanced';
  calls.length=0;
  await correction();
  assert.equal(calls.length,0);
  assert.match(prompts.at(-2),/跳过 1 份/);
  assert.match(fs.readFileSync(base+'-回评差异.md','utf8'),/跳过 1 份/);
  assert.equal(fs.readdirSync(dir).filter(n=>n.endsWith('-previous-audit.json')).length,3);
  assert.deepEqual(checked()[0].plan[0],decided);
  assert.deepEqual(checked()[0].result[0],original.result[0]);
  assert.ok(checked().every(batch=>batch.model===b.model));
  assert.deepEqual((await page('history')).marks.map(m=>m.score),[3,7,9,9,9]);
  assert.equal(writes.filter(w=>w.id===first.id).length,1);
  const before=writes.length;
  await correction();
  assert.match(logs.at(-1),/无需重评/);
  for(const patch of [{question:'19'},{block:'19'},{maxScore:9,criteria:[{...job.criteria[0],points:9}]}]){
    save(file,{...job,...patch});
    const meta=await page('info');
    assert.throws(()=>draft(dir,meta),/题号、题块或满分/);
  }
  save(file,job);
  await assert.rejects(teacher({...args(),page:async()=>({...await page('history'),binding:identity('other')})}),/教师身份/);
  assert.equal(writes.length,before);
  assert.equal(checked()[0].binding,binding);
  console.log('PASS [WO-15] cross-service audits, isolated ratings, mixed batches, protected teacher decisions and correction history');
};
