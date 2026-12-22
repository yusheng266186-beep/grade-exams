'use strict';
// Synthetic image identifiers and isolated scorers. No credentials or school service.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const pilot=require('../../engine/pilot.cjs');
const {ledger,save}=require('../../engine/records.cjs');
const {identity,load}=require('../../engine/policy.cjs');
const {readCachedPages}=require('../../engine/runner.cjs');
const {rubric}=require('../demo.cjs');
const ws=require('../workspace.cjs');
const command=path.resolve(__dirname,'../../commander.cjs');
const base={...ws.defaults,engine:'doubao',model:'DeepSeek V4.1 Flash',effort:'max',batch:2,lanes:4,chunk:1};
const cfg=pilot.config(base);
function setup(t,total=36){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const dir=path.join(home,'records'),file=path.join(home,'job.json');
  save(file,rubric);
  const info={scope:identity('scope'),binding:identity('owner'),jobHash:identity(load(file)),checksum:identity([]),count:0,total};
  const journal=ledger(dir,info.scope),events=[],sent=[];
  const policy={id:identity('policy'),limits:[5,5],step:1,source:'istudyway',model:base.model,effort:base.effort};
  const image=(i,p)=>'data:image/jpeg;base64,'+Buffer.from('paper-'+i+'-'+p).toString('base64');
  const call=async(op,a)=>{
    events.push([op,a?.n]);
    if(op==='history')return info;
    if(op==='discard')return;
    assert.equal(op,'read');
    return {count:info.count,time:180,lease:'mock',rows:Array.from({length:a.n},(_,i)=>({id:'p'+i,pngs:[image(i,1),image(i,2)]}))};
  };
  const judge=async(role,rows,signal,opts)=>{
    assert.equal(opts.trial,true);
    assert.ok(rows.every(r=>r.pngs.length===2));
    sent.push(role);
    return {papers:rows.map(({id})=>({id,status:'OK',points:[4,4],total:8,note:'模拟阅卷证据'}))};
  };
  const run=(c=cfg,extra={})=>pilot.trial({dir,info,policy,config:c,n:c.batch,judge,check:()=>policy,
    call,journal,images:new Set(),used:new Set(),readCachedPages,log:()=>{},stop:new AbortController().signal,...extra});
  const gate=(c=cfg,changes={})=>pilot.guard({dir,info,policy,config:c,records:journal.records,...changes});
  const cli=()=>spawnSync(process.execPath,[command,'--mode','recommend','--job-dir',home],{encoding:'utf8'});
  return {home,dir,journal,info,policy,events,sent,run,gate,cli,call};
}
test('10–20 total is independent of batch size; malformed counts are rejected by UI and both CLIs',()=>{
  for(const trialCount of [10,11,15,20]){
    ws.validateOptions({...base,trialCount});pilot.validate({...cfg,trialCount});
  }
  for(const trialCount of [0,9,21,10.5,NaN,null]){
    assert.throws(()=>ws.validateOptions({...base,trialCount}),/试评总数/);
    assert.throws(()=>pilot.validate({...cfg,trialCount}),/试评份数/);
  }
  for(const value of ['9','21','10.5']){
    const r=spawnSync(process.execPath,[command,'--mode','trial','--trial-count',value],{encoding:'utf8'});
    assert.equal(r.status,2);assert.match(r.stderr,/trial-count/);
    const g=spawnSync(process.execPath,[path.resolve(__dirname,'../../grade.cjs'),'.','--trial-count',value,'--validate'],{encoding:'utf8'});
    assert.notEqual(g.status,0);assert.match(g.stderr+g.stdout,/trial-count/);
  }
});
test('Ten distinct multi-page samples in five real-sized batches, no submits, one-use gate, CLI reads local report',async t=>{
  const s=setup(t);
  assert.throws(()=>s.gate(),/完成试评/);
  const r=await s.run();
  assert.deepEqual(s.events.map(e=>e[0]),['read','discard','history']);
  assert.equal(s.events[0][1],10);
  assert.equal(r.metrics.batches,5);assert.equal(r.metrics.count,10);
  assert.equal(s.sent.filter(x=>x==='A').length,10);assert.equal(s.sent.filter(x=>x==='B').length,10);
  assert.equal(r.ready,true);
  const p=s.cli();assert.equal(p.status,0,p.stderr);
  const report=JSON.parse(p.stdout);
  assert.equal(report.verified,true);assert.equal(report.recommendation.model,cfg.model);
  assert.ok(!p.stdout.includes('base64')&&!p.stdout.includes(s.info.binding));
  for(const patch of [{trialCount:11},{batch:1},{chunk:2},{lanes:6},{hedgeAfter:70},{engine:'codebuddy'},{effort:'high'},
    {model:'GLM 5.4'},{mergeMode:'high'},{sentinel:'flag'},{cliId:'new-id'}])
    assert.throws(()=>s.gate({...cfg,...patch}),/完成试评/);
  for(const patch of [{jobHash:'changed'},{binding:'other'},{count:1},{checksum:'new'}])
    assert.throws(()=>s.gate(cfg,{info:{...s.info,...patch}}),/完成试评/);
  assert.throws(()=>s.gate(cfg,{records:s.journal.records.slice(1)}),/完成试评/);
  assert.throws(()=>s.gate(cfg,{policy:{id:'revised'}}),/完成试评/);
  const file=pilot.reportPath(s.dir,s.info.scope);
  save(file,{...r,time:Date.now()-86400001});
  assert.throws(()=>s.gate(),/完成试评/);save(file,r);
  s.gate();assert.throws(()=>s.gate(),/完成试评/);
  assert.equal(JSON.parse(s.cli().stdout).verified,false);
});
test('Verified progress from 24 to 44/54 allows only the original pilot or a smaller batch',async t=>{
  const s=setup(t,54),c={...cfg,engine:'codebuddy',batch:4,lanes:8};
  s.info.count=24;
  const report=await s.run(c);
  assert.throws(()=>s.gate({...c,batch:2}),/完成试评/);
  s.gate(c);
  const file=pilot.reportPath(s.dir,s.info.scope),consumed=pilot.read(s.dir,s.info.scope);
  const info={...s.info,count:44,checksum:identity('progress')},logs=[];
  const trial=s.journal.records;
  const first={policy:s.policy.id,binding:info.binding,before:s.info.checksum,state:'已核对',start:24,
    plan:Array.from({length:4},(_,i)=>({id:'p'+i,score:8}))};
  const records=[...trial,...Array.from({length:5},(_,i)=>({...first,start:24+i*4}))];
  const resume=(patch={},extra={})=>s.gate({...c,...patch},{info,records,log:s=>logs.push(s),...extra});
  resume();
  resume({batch:2});
  assert.deepEqual(logs,Array(2).fill('沿用本轮已验证试评配置继续批阅剩余答卷。'));
  assert.deepEqual(pilot.read(s.dir,s.info.scope),consumed);
  for(const patch of [{batch:5},{batch:0},{batch:1.5},{engine:'doubao'},{model:'GLM 5.4'},{effort:'high'},
    {chunk:2},{lanes:4},{trialCount:11},{sentinel:'flag'},{mergeMode:'high'},{split:true},{cliId:'other'},{hedgeAfter:90}])
    assert.throws(()=>resume({batch:2,...patch}),/完成试评/);
  for(const patch of [{count:24},{count:23},{jobHash:'changed'},{binding:'other'}])
    assert.throws(()=>resume({},{info:{...info,...patch}}),/完成试评/);
  assert.throws(()=>resume({},{policy:{id:'revised'}}),/完成试评/);
  for(const patch of [{state:'已发起待核'},{state:'已作废'},{policy:'other'},{start:20},{before:'other'}])
    assert.throws(()=>resume({},{records:[...trial,{...first,...patch}]}),/完成试评/);
  assert.throws(()=>resume({},{records:trial}),/完成试评/);
  assert.throws(()=>resume({},{records:records.slice(1)}),/完成试评/);
  for(const patch of [{ready:false},{used:false},{time:Date.now()-86400001},{digest:'changed'}]){
    save(file,{...report,used:true,...patch});
    assert.throws(()=>resume(),/完成试评/);
  }
});
test('Same images compare settings. A changed sample or changed progress cannot reuse verification',async t=>{
  const s=setup(t);
  const first=await s.run({...cfg,trialCount:20,batch:4});
  assert.equal(first.metrics.count,20);assert.equal(first.metrics.batches,5);
  const second=await s.run({...cfg,trialCount:20,effort:'high'});
  assert.equal(second.history.length,2);assert.equal(s.events.filter(([k])=>k==='read').length,1);
  const smaller=await s.run();
  assert.equal(smaller.history.length,1);assert.equal(smaller.metrics.count,10);
  const stale=await s.run(cfg,{call:async op=>{assert.equal(op,'history');return {...s.info,checksum:'changed'};}});
  assert.equal(stale.ready,false);assert.match(stale.reason,/进度/);
  assert.throws(()=>s.gate(),/完成试评/);
});
test('Changing engines regrades the same samples without carrying over timing advice',async t=>{
  const s=setup(t);
  await s.run();
  const backup={...cfg,engine:'codebuddy'};
  assert.throws(()=>s.gate(backup),/完成试评/);
  const second=await s.run(backup);
  assert.equal(s.events.filter(([k])=>k==='read').length,1);
  assert.equal(s.sent.filter(k=>k==='A').length,20);
  assert.deepEqual(second.history.map(h=>h.config.engine),['codebuddy']);
  assert.equal(second.recommendation.engine,'codebuddy');
  s.gate(backup);
});
test('Interrupted trial resumes completed batches only if their records and images match',async t=>{
  const s=setup(t);
  const controller=new AbortController();
  let i=0;
  await assert.rejects(s.run(cfg,{stop:controller.signal,activity:{begin(){},batch(){return {
    received(){},saved(){if(++i===2)controller.abort();}
  };}}}),/abort/i);
  assert.equal(s.journal.records.length,2);
  const r=await s.run();
  assert.equal(r.metrics.count,10);
  assert.equal(s.sent.length,20);
  assert.equal(s.events.filter(([k])=>k==='read').length,1);
  assert.equal(s.journal.records.length,5);s.gate();
});
test('A rejected or partial report never authorizes marking even if an older trial passed',async t=>{
  const s=setup(t,7);
  const r=await s.run();assert.equal(r.metrics.count,7);assert.equal(r.ready,true);
  await assert.rejects(s.run(cfg,{judge:async()=>{throw Error('429');}}),/429/);
  assert.throws(()=>s.gate(),/完成试评/);
  const bad=await s.run(cfg,{judge:async(_,rows)=>({papers:rows.map(({id})=>({id,status:'HOLD',note:'模糊'}))})});
  assert.equal(bad.metrics.held,7);assert.equal(bad.ready,false);
  assert.throws(()=>s.gate(),/完成试评/);
  const cached=await s.run(cfg,{call:null});
  assert.equal(cached.metrics.count,7);assert.equal(cached.ready,false);
  assert.match(cached.reason,/在线核对/);
});
test('Decision thresholds, limited service, scores and speed ranking',()=>{
  const good={requested:10,count:10,held:0,thirds:5,disputed:3,p95:120,budget:150,perMinute:2,meanGap:0.7,overBudget:0};
  assert.equal(pilot.decision(good,cfg).ready,true);
  for(const patch of [{held:1},{count:9},{disputed:4},{thirds:6},{p95:121},{overBudget:1}])
    assert.equal(pilot.decision({...good,...patch},cfg).ready,false);
  const slow=pilot.decision({...good,overBudget:2,p95:210},cfg);
  assert.deepEqual([slow.candidate.batch,slow.candidate.lanes,slow.candidate.chunk,slow.candidate.effort],[1,2,1,'xhigh']);
  const dispute=pilot.decision({...good,disputed:5},cfg);
  assert.equal(dispute.candidate.model,'DeepSeek V4 Pro');assert.equal(dispute.ready,false);
  const trial={time:Date.now(),version:1,timingVersion:require('../../engine/timing.cjs').timingVersion,config:cfg,metrics:good,ready:true};
  const quick={...trial,config:{...cfg,lanes:8},metrics:{...good,perMinute:6}};
  assert.equal(pilot.best([trial,quick]),quick);
  assert.equal(pilot.best([trial,{...quick,metrics:{...quick.metrics,meanGap:1.5}}]),trial);
  assert.equal(pilot.best([trial,{...trial,ready:false}]),undefined);
});
test('Essay packets ask for text evidence and omit math-specific grading instructions',()=>{
  const {buildPrompt}=require('../../orchestrator/prompt-and-validate.cjs');
  const essay={...rubric,prompt:'自拟标题，不少于800字。',answer:'作文等级评分标准'};
  const req={operation:'score',images:[{id:'01',files:['a.png','b.png','c.png']}],schema:{}};
  const prompt=buildPrompt(req,'/mock',essay);
  assert.match(prompt,/作文/);assert.match(prompt,/c\.png/);
  assert.doesNotMatch(prompt,/韦达|公式|等价解法/);
  assert.match(buildPrompt(req,'/mock',rubric),/韦达/);
});

test('A later platform check is reported separately without upgrading cached results',()=>{
  const report={time:100,ready:false,problem:'offline',reason:'仅用已保存的答卷复试，尚未在线核对进度。两次评分分歧较多。'};
  for(const x of [{at:90,mode:'verify',ok:true},{at:110,mode:'verify',ok:false},{at:110,mode:'check',ok:true},null]){
    assert.match(pilot.explain(report,x),/复试结束时未在线核对/);
  }
  const msg=pilot.explain(report,{at:110,mode:'verify',ok:true});
  assert.match(msg,/已单独核对平台进度/);assert.match(msg,/分歧/);
  assert.equal(report.ready,false);
});

test('WO-11 serial dual ratings use the single lease, legacy reports cannot pass',async t=>{
  const s=setup(t),c=pilot.config({...base,batch:1,chunk:1,lanes:1});
  assert.throws(()=>pilot.config({...base,merge:'single'}),/双评/);
  const r=await s.run(c,{call:async(op,a)=>{
    const value=await s.call(op,a);
    if(op==='read')value.time-=7;
    return value;
  }});
  assert.ok(r.ready);
  assert.equal(r.metrics.budget,338);
  assert.deepEqual(s.sent,Array(10).fill(['A','B']).flat());
  assert.ok(pilot.decision({...r.metrics,p95:270},c).ready);
  assert.ok(!pilot.decision({...r.metrics,p95:271},c).ready);
  const file=pilot.reportPath(s.dir,s.info.scope);
  save(file,{...r,timingVersion:undefined});
  assert.throws(()=>s.gate(c),/完成试评/);
  const replay=await s.run(c);
  assert.equal(replay.id,r.id);
  assert.equal(s.sent.length,20);
  assert.equal(replay.metrics.budget,338);
  s.gate(c);
});
