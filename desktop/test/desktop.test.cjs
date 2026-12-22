'use strict';
// Offline site and CLI fixtures. No requests, user profile or student data.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const path=require('node:path'),fs=require('node:fs');
const {identity}=require('../../engine/policy.cjs');
const {allowed}=require('../../engine/platform.cjs');
const {rubric}=require('../demo.cjs');
const ws=require('../workspace.cjs');

const {site}=require('./fixture.cjs');
function temp(t){
  const root=path.join(__dirname,'../build/.qa');fs.mkdirSync(root,{recursive:true});
  const dir=fs.mkdtempSync(path.join(root,'spec-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const cfg={...ws.defaults,batch:2,chunk:2,engine:'codebuddy',model:'DeepSeek V4.1 Flash',effort:'high',lanes:2};
async function session(t,execArgv=[]){
  const s=site(),root=temp(t);
  const preview=await s.call('preview');
  assert.equal(preview.exam,'测试学期');
  const dir=ws.init(root,'istudyway',preview);
  const job={...structuredClone(rubric),source:'istudyway',exam:preview.exam};
  ws.saveJob(dir,job,cfg,true);
  const fixture=path.join(root,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy');
  fs.mkdirSync(path.dirname(fixture),{recursive:true});
  // This executable lives only inside the temporary unit-test fixture.
  fs.writeFileSync(fixture,`
    const request=require(process.cwd()+'/request.json');
    const send=m=>console.log(JSON.stringify(m));
    for(const img of request.images){
      for(const f of img.files||[img.file]){
        const id='view'+f;
        require('node:fs').readFileSync(f);
        send({type:'assistant',message:{content:[{type:'tool_use',name:'ViewImage',id,input:{image_path:f}}]}});
        send({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,is_error:false}]}});
      }
    }
    const reply=request.operation==='probe'?{vision:true}:{papers:request.images.map(({id})=>({
      id,points:[5,5],total:10,note:'离线合成测试用例',status:'OK'
    }))};
    send({type:'result',session_id:require('node:crypto').randomUUID(),result:JSON.stringify(reply)});
  `);
  const activity=[];
  const usage=[];
  const run=(mode,ack,proposal,answer,cli)=>new Promise((resolve,reject)=>{
    activity.length=0;
    const child=fork(path.join(__dirname,'../worker.cjs'),[],{cwd:dir,execArgv,env:{...process.env,JW_CLI_ROOT:root},silent:true,timeout:18000});
    let out='',result;
    child.on('error',reject);
    for(const stream of [child.stdout,child.stderr])stream.on('data',buf=>{out+=buf;});
    child.on('message',async msg=>{
      if(msg.type==='usage')usage.push(msg.data);
      if(msg.type==='activity')activity.push(msg.data);
      if(msg.type==='result')result=msg.data;
      if(msg.type==='question')child.send({type:'reply',id:msg.data.id,value:answer?.(msg.data)||''});
      if(msg.type==='page'){
        const {id,op,arg}=msg.data;
        if(op==='submit')assert.equal(arg.deadline,activity.findLast(a=>a.deadline)?.deadline+5000);
        const value=await s.call(op,arg);
        if(child.connected)child.send({type:'reply',id,value});
      }
    });
    child.on('close',()=>result?.ok?resolve(out):reject(Object.assign(Error((result?.error||'worker stopped')+'\n'+out.slice(-950)),{reason:result?.reason,resetAt:result?.resetAt})));
    const m=ws.metaFor(dir);
    child.send({type:'start',cli,data:{dir,mode,proposal,ack:ack??identity({job:m.job,cfg:m.settings,mode,proposal})}});
  });
  return {...s,preview,dir,run,activity,fixture,usage};
}
test('Only the official grading view is accepted, and preview reads history without claiming a paper',async()=>{
  const s=site();
  assert.ok(allowed(s.location.href));
  assert.ok(!allowed('https://fake.example/zhihuiyun/readoverhomework/index.html'));
  assert.ok(!allowed('https://www.istudyway.com.cn/zhihuiyun/readoverhomework/index.html.other'));
  const located=await s.call('locate');
  assert.equal(located.ready,true);
  assert.equal(s.events.length,0);
  assert.equal((await s.call('preview')).binding,located.binding);
  assert.deepEqual(s.events,['hasReadList']);
  s.state.multiPerson=true;
  assert.match((await s.call('preview')).error,/普通单份/);
});
test('The page title fills an empty exam name without overriding a teacher edit',async t=>{
  const s=site();
  s.state.examName='';
  s.location.hash='#/?version=3&pageName='+encodeURIComponent('示例测验 12 月');
  const preview=await s.call('preview');
  assert.equal(preview.exam,'示例测验 12 月');
  const dir=ws.init(temp(t),'istudyway',{...preview,exam:''});
  ws.bindOnline(dir,preview);
  assert.equal(ws.metaFor(dir).job.exam,preview.exam);
  const job={...ws.metaFor(dir).job,exam:'自定义考试'};
  ws.saveJob(dir,job,cfg);
  ws.bindOnline(dir,preview);
  assert.equal(ws.metaFor(dir).job.exam,job.exam);
  assert.deepEqual(s.events,['hasReadList']);
});
test('Wrong teacher, changed exam or missing confirmation stops before any claim',async t=>{
  const s=await session(t);
  assert.throws(()=>ws.bindOnline(s.dir,{...s.preview,scope:'d'.repeat(64)}),/切换教师/);
  assert.throws(()=>ws.bindOnline(s.dir,{...s.preview,count:99}),/不完整/);
  await assert.rejects(s.run('once','missing'),/核对本次/);
  s.owner.fkMarkingTeacherId='changed';
  await assert.rejects(s.run('once'),/已切换/);
  assert.deepEqual(s.events,['hasReadList']);
  assert.equal(s.marks.length,0);
});
test('Two online papers, trial then batch, lost receipt reconciled with history and no duplicate on verify',async t=>{
  const s=await session(t);
  await s.run('trial');
  assert.ok(s.activity.some(x=>x.percent>0&&x.percent<99));
  assert.ok(!s.activity.some(x=>/提交成绩/.test(x.stage)));
  assert.equal(s.marks.length,0);
  assert.ok(!s.events.includes('uploadManyResult'));
  assert.equal(ws.snapshot(s.dir).trials.length,5);
  assert.ok(s.activity.some(a=>a.deadline>Date.now()&&a.deadline<=Date.now()+165000));
  assert.ok(ws.imageData(s.dir,ws.snapshot(s.dir).trials[0])[0].startsWith('data:image/png;'));
  s.config.loseReceipt=true;
  await s.run('once');
  const values=s.activity.map(x=>x.percent);
  assert.deepEqual(values,[...values].sort((a,b)=>a-b));
  assert.ok(new Set(values).size>=6&&Math.max(...values)<100);
  assert.ok(s.activity.some(x=>x.stage.includes('核对成绩')));
  assert.equal(s.marks.length,2);
  assert.equal(ws.snapshot(s.dir).checked,2);
  assert.equal(ws.snapshot(s.dir).pendingCount,0);
  assert.equal(s.events.at(-1),'hasReadList');
  await s.run('verify');
  assert.equal(s.events.filter(e=>e==='uploadManyResult').length,1);
  const record=ws.snapshot(s.dir).rows[0];
  assert.ok(record.result.a&&record.result.b);
  assert.match(ws.imageData(s.dir,record)[0],/^data:image\/png;base64,/);
  assert.match(ws.csv(s.dir),/已核对/);
  assert.match(ws.csv(s.dir,true),/试评/);
  s.config.loseReceipt=false;
  ws.saveJob(s.dir,ws.metaFor(s.dir).job,{...cfg,batch:1,chunk:1},true);
  await assert.rejects(s.run('once'),/完成试评/);
  await s.run('trial');
  await s.run('once');
  assert.equal(s.events.filter(e=>e==='singleSend').length,1);
  assert.ok(s.activity.some(a=>a.deadline>Date.now()+300000&&a.deadline<=Date.now()+345000));
  assert.equal(ws.snapshot(s.dir).checked,3);
  assert.equal(ws.snapshot(s.dir).count,3);
  s.marks[0].score=8;
  await assert.rejects(s.run('once'),/已有成绩变动/);
  assert.equal(s.marks.length,3);
});


test('Invalid primary JSON and a hedge timeout retry the original stop point without duplicate submission', async t=>{
  const preload=path.join(temp(t),'slow-lane.cjs');
  fs.writeFileSync(preload,`
    const cli=require(${JSON.stringify(require.resolve('../../orchestrator/cli-runner.cjs'))});
    const real=cli.runCliLane;
    let remaining=4;
    cli.runCliLane=async(...args)=>{
      const req=require('node:fs').readFileSync(args[1]+'/request.json','utf8');
      if(!JSON.parse(req).trial && JSON.parse(req).role==='A' && args[3].length && remaining-- > 0){
        if(args[7].endsWith('_primary'))return {rc:0,sessionId:'primary',missing:[],text:'{broken'};
        return {rc:-1,timedOut:true,errors:['timeout after '+args[6]+'s']};
      }
      return real(...args);
    };
  `);
  const s=await session(t,['--require',preload]);
  ws.saveJob(s.dir,ws.metaFor(s.dir).job,{...cfg,limit:'until',quantity:2,auditAtLimit:true},true);
  // Keep the same fixture, with the latency injection off for the trial.
  await s.run('trial');
  const output=await s.run('full');
  assert.match(output,/核对进度并重试（1\/2）/);
  assert.equal(s.events.filter(x=>x==='getManyContent').length,3);
  assert.equal(s.events.filter(x=>x==='uploadManyResult').length,1);
  assert.equal(ws.snapshot(s.dir).checked,2);
  assert.equal(s.marks.length,2);
  assert.ok(ws.snapshot(s.dir).audit.rows.length>0);
});

// Run the worker, grading loop, pilot and platform fixture together. Only replace
// the external scorer and the three-second wait in this isolated child process.
async function scriptedRatings(t,sequence,settings={},prepare){
  const preload=path.join(temp(t),'ratings.cjs');
  fs.writeFileSync(preload,`
    const timers=require('node:timers/promises'),sleep=timers.setTimeout,now=Date.now;
    timers.setTimeout=(ms,...args)=>{
      if(ms!==3000)return sleep(ms,...args);
      Date.now=now;
      return sleep(0,...args);
    };
    require(${JSON.stringify(require.resolve('../../engine/bridge.cjs'))}).connect=async()=>{};
    const steps=${JSON.stringify(sequence)};
    require(${JSON.stringify(require.resolve('../../engine/grading.cjs'))}).modelAgent=()=>async(role,rows,opts)=>{
      const step=role==='A'&&opts.phase==='formal'?steps.shift():'ok';
      if(step==='timeout')throw Object.assign(Error('slow'),{timedOut:true});
      if(step==='deadline')Date.now=()=>now()+180000;
      if(step==='limited')throw Object.assign(Error('限流'),{rateLimited:true,timedOut:true});
      if(step==='invalid')throw Error('配置错误');
      if(step==='stop'){
        process.emit('message',{type:'stop'});
        throw Object.assign(Error('stop'),{timedOut:true});
      }
      return {papers:rows.map(({id})=>({id,points:[5,5],total:10,note:'离线评分依据',status:step==='hold'?'HOLD':'OK'}))};
    };
  `);
  const s=await session(t,['--require',preload]);
  prepare?.(s);
  ws.saveJob(s.dir,ws.metaFor(s.dir).job,{...cfg,limit:'until',quantity:3,...settings},true);
  await s.run('trial');
  s.events.length=0;
  return s;
}

test('Each verified batch resets the timeout streak while a smaller batch cap stays in effect',async t=>{
  const s=await scriptedRatings(t,['timeout','timeout','ok','timeout','timeout','ok','timeout','ok']);
  const out=await s.run('full');
  assert.deepEqual([...out.matchAll(/3 秒后核对进度并重试（(\d)\/2）/g)].map(m=>m[1]),['1','2','1','2','1']);
  assert.equal(s.events.filter(x=>x==='getManyContent').length,2);
  assert.equal(s.events.filter(x=>x==='singleGet').length,6);
  assert.equal(s.events.filter(x=>x==='singleSend').length,3);
  assert.equal(new Set(s.marks.map(x=>x.fkPaperStudentId)).size,3);
  const snapshot=ws.snapshot(s.dir);
  assert.equal(snapshot.checked,3);
  assert.equal(snapshot.settings.batch,2);
  assert.equal(snapshot.pilot.canResume,true);
});

test('Three timeouts at one count stop before a fourth claim even after reducing the batch',async t=>{
  const s=await scriptedRatings(t,['timeout','timeout','timeout']);
  await assert.rejects(s.run('full'),/同一进度连续 3 次评分超时/);
  assert.deepEqual(s.events.filter(x=>['getManyContent','singleGet'].includes(x)),['getManyContent','getManyContent','singleGet']);
  assert.equal(s.marks.length,0);
  assert.equal(ws.snapshot(s.dir).pilot.canResume,false);
  await assert.rejects(s.run('full'),/完成试评/);
});

test('Finishing ratings after the submission deadline counts as another timeout and preserves the cache',async t=>{
  const s=await scriptedRatings(t,['timeout','deadline'],{quantity:2});
  const out=await s.run('full');
  assert.match(out,/核对进度并重试（2\/2）/);
  assert.equal(s.events.filter(x=>x==='singleSend').length,2);
  assert.equal(s.events.filter(x=>x==='uploadManyResult').length,0);
  assert.ok(ws.snapshot(s.dir).rows.every(x=>x.result.fromCache));
});

test('Restarting after real progress and three timeouts reuses the original pilot and the completed shard',async t=>{
  const s=await scriptedRatings(t,['ok','ok','timeout','ok','timeout','timeout'],{chunk:1,lanes:4,quantity:4});
  await assert.rejects(s.run('full'),/同一进度连续 3 次评分超时/);
  const before=ws.snapshot(s.dir);
  assert.equal(before.checked,2);
  assert.equal(before.pilot.canResume,true);
  const out=await s.run('full');
  assert.match(out,/沿用本轮已验证试评配置继续批阅剩余答卷/);
  assert.match(out,/复用已评缓存 1 份/);
  assert.equal(ws.snapshot(s.dir).checked,4);
  assert.equal(s.marks.length,4);
  assert.equal(new Set(s.marks.map(x=>x.fkPaperStudentId)).size,4);
});

test('HOLD, rate limits, bad configuration, teacher stop and one-batch timeouts never auto-retry',async t=>{
  for(const [step,reason] of [['hold',/需要人工核对/],['limited',/限流/],['invalid',/配置错误/],['stop',/已停止/],['timeout',/评分超时/]]){
    const s=await scriptedRatings(t,[step]);
    await assert.rejects(s.run(step==='timeout'?'once':'full'),reason);
    assert.equal(s.events.filter(x=>['getManyContent','singleGet'].includes(x)).length,1);
    assert.equal(s.marks.length,0);
  }
});

test('A used pilot allows a confirmed smaller batch in a new worker and rejects changed settings',async t=>{
  const s=await scriptedRatings(t,[],{chunk:1,lanes:8,batch:4,quantity:2});
  await s.run('full');
  const {settings,job,pilot}=ws.snapshot(s.dir);
  assert.ok(pilot.used&&pilot.current&&pilot.canResume);
  for(const patch of [{batch:5},{model:'GLM 5.4'},{engine:'doubao'},{lanes:4},{chunk:2},{sentinel:'flag'},{merge:'high'}]){
    ws.saveJob(s.dir,job,{...settings,...patch},true);
    assert.equal(ws.snapshot(s.dir).pilot.canResume,false);
  }
  ws.saveJob(s.dir,{...job,answer:'修改答案'},settings,true);
  assert.equal(ws.snapshot(s.dir).pilot.canResume,false);
  ws.saveJob(s.dir,job,{...settings,batch:2,quantity:4},true);
  assert.ok(ws.snapshot(s.dir).pilot.canResume);
  assert.match(await s.run('full'),/沿用本轮已验证试评配置继续批阅剩余答卷/);
  assert.equal(ws.snapshot(s.dir).checked,4);
  assert.equal(s.marks.length,4);
  assert.equal(s.events.filter(x=>x==='getManyContent').length,2);
});

test('A long multi-part note retains the evidence for the final part',()=>{
  const {validate}=require('../../engine/grading.cjs');
  const answer={id:'01',status:'OK',points:[2,3],total:5,note:'依据。'.repeat(76)+'最后一行只写了中间结果'};
  const result=note=>validate({papers:[{...answer,note}]},[{id:'01'}],[2,3]).get('01').note;
  assert.equal(result(answer.note),answer.note);
  assert.equal(result('字'.repeat(1400)).length,1200);
});

test('A timeout cannot mask a HOLD, invalid score, rate limit or teacher stop',async()=>{
  const {screenAndGrade,ratingTimedOut}=require('../../engine/grading.cjs');
  const err=()=>Object.assign(Error('timeout after 85s'),{timedOut:true});
  assert.equal(ratingTimedOut(err()),true);
  assert.equal(ratingTimedOut(Object.assign(err(),{rateLimited:true})),false);
  assert.equal(ratingTimedOut(Object.assign(err(),{paperId:'01'})),false);
  assert.equal(ratingTimedOut(Error('timeout after 85s')),false);
  assert.equal(ratingTimedOut(new DOMException('stop','AbortError')),false);
  const one={id:'01',png:'one'},two={id:'02',png:'two'};
  const hold={papers:[{id:'01',status:'HOLD',note:'笔迹无法判读'}]};
  for(const together of [true,false]){
    const judge=async(role,group)=>{
      if(together?role==='A':group[0].png==='one')throw err();
      return hold;
    };
    await assert.rejects(screenAndGrade(together?[one]:[one,two],judge,()=>{},[5],1,true),
      e=>!!e.paperId&&!ratingTimedOut(e));
  }
});

test('Continuous marking honors the stop point, then handles a one-paper tail and performs the audit', async t=>{
  const s=await session(t);
  const job=ws.metaFor(s.dir).job;
  ws.saveJob(s.dir,job,{...cfg,limit:'leave',quantity:1},true);
  await s.run('trial');
  await s.run('full');
  assert.equal(s.marks.length,4);
  assert.equal(ws.snapshot(s.dir).checked,4);
  assert.equal(ws.snapshot(s.dir).audit,null);
  ws.saveJob(s.dir,job,cfg,true);
  await s.run('trial');
  await s.run('full');
  assert.equal(s.marks.length,5);
  assert.equal(ws.snapshot(s.dir).checked,5);
  assert.equal(new Set(s.marks.map(x=>x.fkPaperStudentId)).size,5);
  assert.ok(ws.snapshot(s.dir).audit.rows.length>0);
  assert.ok(s.activity.some(x=>x.stage.includes('抽查')&&x.percent>=90));
  assert.ok(s.activity.every((x,i)=>!i||x.percent>=s.activity[i-1].percent));
  assert.equal(s.events.filter(e=>e==='singleSend').length,1);
  assert.equal(s.events.filter(e=>e==='uploadManyResult').length,2);
  assert.equal(ws.snapshot(s.dir).issueCount,0);
});

const advice=require('../ui/advice.js');
test('The on-screen plan explains full batches, partial groups and idle capacity',()=>{
  const {groups,sessions,parallel,waiting}=advice.plan(ws.defaults);
  assert.deepEqual([groups,sessions,parallel,waiting],[1,2,2,0]);
  for(const [,batch,chunk,lanes] of advice.presets)ws.validateOptions({...cfg,batch,chunk,lanes});
  assert.deepEqual(advice.plan({...cfg,batch:7,chunk:3,lanes:4},false).waiting,2);
  assert.match(advice.plan({...cfg,batch:1,chunk:4,lanes:8}).hint,/其余 6 个名额/);
  for(const [k,values] of Object.entries({batch:[0,31],chunk:[5,1.1],lanes:[0,25,NaN]})){
    for(const n of values){
      assert.ok(advice.plan({...cfg,[k]:n}).error);
      assert.throws(()=>ws.validateOptions({...cfg,[k]:n}),/整数/);
    }
  }
});
test('Every desktop model has guidance and the displayed effort choices match the worker',()=>{
  const pages=JSON.stringify(require('../ui/guide.js'));
  assert.match(pages,/刷新模型/);
  assert.equal(ws.models.doubao.length,20);
  assert.equal(ws.models.codebuddy.length,19);
  for(const [engine,list] of Object.entries(ws.models)){
    const next=advice.selection({},'engine',engine,ws.models);
    assert.equal(next.effort,'high');
    assert.equal(next.model,advice.recommended);
    for(const model of list){
      assert.ok(advice.modelNotes[model],model);
      for(const effort of advice.efforts(engine,model))ws.validateOptions({...cfg,engine,model,effort});
    }
  }
  assert.deepEqual(advice.efforts('codebuddy','Hy4'),['high']);
  assert.throws(()=>ws.validateOptions({...cfg,model:'Hy4',effort:'max'}),/high/);
  assert.throws(()=>ws.validateOptions({...cfg,effort:'xhigh'}),/high/);
  const changed=advice.selection({...cfg,engine:'doubao',effort:'xhigh'},'engine','codebuddy',ws.models);
  assert.equal(changed.effort,'high');
});
test('Only a compatible probe recommendation can be applied, with no writes to existing job settings',t=>{
  const dir=ws.init(temp(t),'local'),saved={...cfg,batch:12,chunk:3,lanes:8};
  ws.saveJob(dir,ws.metaFor(dir).job,saved);
  const probe={engine:cfg.engine,model_display:cfg.model,effort:cfg.effort,chunk_size:3,max_safe_concurrency:4,recommended_batch_size:6};
  assert.deepEqual(advice.probeResult(saved,probe),{batch:4,chunk:3,lanes:4});
  for(const change of [{effort:'max'},{model:'Hy4'},{engine:'doubao'},{chunk:2}]){
    assert.equal(advice.probeResult({...saved,...change},probe),null);
  }
  assert.equal(advice.probeResult(saved,{...probe,max_safe_concurrency:25}),null);
  assert.deepEqual(ws.snapshot(dir).settings,saved);
});

const {accountStore,isAccountPage}=require('../cloud-account.cjs');
test('Autofill is restricted to the exact official HTTPS sign-in documents',()=>{
  const site='https://www.istudyway.com.cn',base=site+'/zhihuiyun/login/';
  assert.ok(isAccountPage(base+'index.html'));
  assert.ok(isAccountPage(base+'pc/login.html#/'));
  for(const other of ['about:blank','not a URL',site+'/zhihuiyun/home/index.html',base+'reset.html',
    base+'index.html?return=1',base+'index.html#/reset',base.replace('https:','http:')+'index.html',
    base.replace('www.','verify.')+'index.html',base.replace('.cn/','.cn.example.org/')+'index.html',
    base.replace('www.','user@www.')+'index.html',base.replace('.cn/','.cn:7777/')+'index.html']){
    assert.equal(isAccountPage(other),false);
  }
});
test('Saved accounts use the OS provider with no plaintext fallback and support forgetting',async t=>{
  const dir=temp(t);
  let cleartext;
  const fake={
    isAsyncEncryptionAvailable:async()=>true,
    encryptStringAsync:async value=>{cleartext=value;return Buffer.from([5,6,7]);},
    decryptStringAsync:async cipher=>{assert.deepEqual(cipher,Buffer.from([5,6,7]));return {result:cleartext};}
  };
  const store=accountStore(dir,fake,'win32');
  await assert.rejects(store.save(' ','abc'),/账号/);
  assert.ok(!store.has());
  await store.save('  mock  ',' fake-secret ');
  assert.deepEqual(fs.readFileSync(path.join(dir,'cloud-account.bin')),Buffer.from([5,6,7]));
  assert.deepEqual(await store.load(),{account:'mock',password:' fake-secret '});
  const locked=accountStore(dir,{isAsyncEncryptionAvailable:async()=>false},'darwin');
  await assert.rejects(locked.save('mock','new'),/加密存储/);
  await assert.rejects(locked.load(),/无法解锁/);
  assert.equal((await store.load()).password,' fake-secret ');
  cleartext=JSON.stringify({version:1,origin:'https://example.org',account:'untrusted',password:'no'});
  await assert.rejects(store.load(),/无法解锁/);
  store.forget();assert.equal(await store.load(),null);
  assert.deepEqual(fs.readdirSync(dir),[]);
});
test('Cancelling or forgetting during an OS prompt cannot resurrect saved credentials',async t=>{
  const dir=temp(t);
  let finish;
  const fake={isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:()=>new Promise(resolve=>{finish=resolve;})};
  const store=accountStore(dir,fake,'darwin');
  for(const cancel of [store.cancelSave,store.forget]){
    const writing=store.save('mock','sample');await new Promise(resolve=>setImmediate(resolve));
    cancel();await assert.rejects(writing,/加密存储/);
    finish(Buffer.from([0]));await new Promise(resolve=>setImmediate(resolve));
    assert.ok(!store.has());
  }
});

test('Task events deduplicate retries, include cache hits and wait for third ratings',()=>{
  const out=[];
  const tracker=require('../task-progress.cjs').taskProgress('full',(type,data)=>{assert.equal(type,'activity');out.push(data);});
  tracker.begin('grading',2,true);
  const batch=tracker.batch(0,2);
  batch.received(2);
  batch.rating('cache',['01']);
  batch.rating('A',['02']);
  const once=out.at(-1).percent;
  batch.rating('A',['02']);
  assert.equal(out.at(-1).percent,once);
  batch.rating('B',['02']);
  batch.rating('third',['02']);
  assert.match(out.at(-1).stage,/第三次评分/);
  batch.rating('C',['02']);
  batch.rating('merged',['02']);
  batch.submitting();batch.verifying();batch.saved();
  assert.equal(out.at(-1).percent,90);
  const before=out.length;
  batch.rating('A',['02']);assert.equal(out.length,before);
  assert.ok(out.every(x=>Object.keys(x).sort().join(',')==='deadline,detail,percent,stage'));
});
test('Automatic audit starts at batch one and separates saved papers from live ratings',()=>{
  const out=[];
  const tracker=require('../task-progress.cjs').taskProgress('full',(_,data)=>out.push(data));
  tracker.begin('grading',329,true);
  for(let i=0;i<329;i+=8)tracker.batch(i,Math.min(8,329-i)).saved();
  tracker.begin('audit',118);
  assert.equal(out.at(-1).percent,90);
  assert.equal(out.at(-1).detail,'已抽查 0 / 118 份');
  for(let i=0;i<64;i+=8)tracker.batch(i,8).saved();
  const steps=out.filter(x=>x.phase==='audit');
  assert.match(steps[1].stage,/^抽查 · 第 1 批 ·/);
  assert.ok(steps.every(x=>x.detail.startsWith('已抽查 '+x.completed+' / 118 份')));
  const batch=tracker.batch(64,8);
  batch.received(8);
  assert.equal(out.at(-1).detail,'已抽查 64 / 118 份 · 本批 8 份');
  const ids=Array.from({length:8},(_,i)=>String(i+1));
  batch.rating('A',ids);
  batch.rating('B',ids.slice(0,6));
  batch.rating('merged',ids.slice(0,6));
  assert.match(out.at(-1).detail,/已抽查 64 \/ 118 份 · 本批 第一次 8\/8\s+第二次 6\/8\s+评完 6\/8/);
  batch.rating('B',ids.slice(6));
  batch.rating('third',['7']);
  assert.match(out.at(-1).detail,/已抽查 64 \/ 118 份 · 本批 第三次评分/);
  batch.rating('C',['7']);
  batch.rating('merged',ids.slice(6));
  batch.saved();
  assert.equal(out.at(-1).detail,'已抽查 72 / 118 份');
  assert.ok(out.every((x,i)=>!i||x.percent>=out[i-1].percent));
});
test('Resumed audit and revision keep phase totals through cached ratings and a short last batch',()=>{
  for(const [mode,label] of [['audit','抽查'],['revision','回评']]){
    const out=[];
    const tracker=require('../task-progress.cjs').taskProgress(mode,(_,data)=>out.push(data));
    tracker.begin(mode,9,false,8);
    assert.equal(out.at(-1).detail,'已'+label+' 8 / 9 份');
    const batch=tracker.batch(8,1);
    batch.received(1);batch.rating('cache',['01']);batch.saved();
    assert.equal(out.length,5);
    for(const x of out.slice(1)){
      assert.ok(x.stage.startsWith(label+' · 第 1 批'));
      assert.equal(x.total,9);
      assert.equal(x.phase,mode);
      assert.ok(x.detail.startsWith('已'+label+' '+(x===out.at(-1)?9:8)+' / 9 份'));
    }
  }
});
test('CodeBuddy sign-in accepts only domestic login links, never writes arbitrary keys or prints a URL',async()=>{
  const {domesticLogin,loginScreens}=require('../codebuddy-login.cjs');
  const url='https://copilot.tencent.com/login?platform=cli&state=fixture&version=1';
  assert.equal(domesticLogin(url),true);
  for(const input of [url.replace('https:','http:'),url.replace('.com/','.com.fake.example/'),url+'&redirect=https://fake.example',url.replace('/login','/other'),url.replace('fixture','')]){
    assert.equal(domesticLogin(input),false);
  }
  const keys=[],links=[],ends=[];
  const screen=loginScreens({write:k=>keys.push(k),request:u=>links.push(u),done:ok=>ends.push(ok),privateDirectory:()=>false});
  const tick=()=>new Promise(resolve=>setTimeout(resolve,170));
  screen('Select login method:\n❯ Log in via Chinese Site\nEnter to login');await tick();
  assert.deepEqual(keys,['\r']);
  screen('Browser did not open: '+url.slice(0,22));screen(url.slice(22));await tick();
  assert.deepEqual(links,[url]);assert.deepEqual(ends,[]);
  screen('? for shortcuts');await tick();assert.deepEqual(ends,[true]);
  const unsafe=loginScreens({write:k=>keys.push(k),done:ok=>ends.push(ok),privateDirectory:()=>false});
  unsafe('Do you trust the files in this folder? 1. Trust folder only Enter to confirm');await tick();
  assert.deepEqual(keys,['\r']);assert.deepEqual(ends,[true,false]);
});

const scoring=require('../../engine/scoring.js');
const {grade}=require('../../engine/grading.cjs');
test('Teacher rules use exact step arithmetic and do not depend on reader order',()=>{
  for(const step of [1,0.5]){
    for(const rounding of ['up','down','nearest']){
      const fn={up:Math.ceil,down:Math.floor,nearest:Math.round}[rounding];
      for(let highShare=0;highShare<=100;highShare++){
        for(let a=0;a<=10;a+=step)for(let b=a;b<=Math.min(10,a+2);b+=step){
          const rule={merge:'weighted',highShare,rounding};
          const expected=step*fn(((100-highShare)*a+highShare*b)/(100*step));
          assert.equal(scoring.compute(a,b,null,step,rule).score,expected);
          assert.equal(scoring.compute(b,a,null,step,rule).score,expected);
        }
      }
    }
  }
  const s=(method,dir,step=1)=>scoring.compute(8,9,null,step,{merge:method,rounding:dir}).score;
  assert.equal(s('balanced','down'),9);
  assert.equal(s('high','down'),9);
  assert.equal(s('low','up'),8);
  assert.equal(s('average','up'),9);
  assert.equal(s('average','down'),8);
  assert.equal(s('average','nearest'),9);
  assert.equal(s('average','up',.5),8.5);
  assert.equal(scoring.mode({merge:'balanced'}),'balanced');
  assert.equal(scoring.mode({merge:'high'}),'high');
  for(const x of [101,-1,0.9,'60',NaN])assert.throws(()=>ws.validateOptions({...cfg,merge:'weighted',highShare:x}),/占比/);
  assert.throws(()=>scoring.compute(4,8,6,1,{merge:'low'}),/间隔相同/);
  assert.throws(()=>scoring.fromRecord({a:{total:1},b:{total:6}},1,'high'),/缺少三评/);
  assert.throws(()=>scoring.compute(1.5,2,null,1,'high'),/分值/);
});
test('Third ratings use the selected closest-pair method, including an item-only dispute',async()=>{
  const score=async(role)=>({papers:[{id:'01',status:'OK',points:({A:[3,5],B:[5,3],C:[4,5]})[role],total:role==='C'?9:8,note:'依据完整。'}]});
  const [item]=await grade([{id:'01'}],score,()=>{},[5,5],1,{mergeMode:{merge:'low',thirdPair:'same'}});
  assert.equal(item.score,8);assert.equal(item.needThird,true);
  assert.equal(scoring.compute(2,7,6,1,{merge:'low',thirdPair:'same'}).score,6);
  assert.equal(scoring.compute(2,7,6,1,{merge:'low',thirdPair:'average'}).score,7);
  assert.equal(scoring.compute(2,7,6,1,{merge:'high',rounding:'down'}).score,6);
  assert.equal(scoring.compute(2,7,6,.5,{merge:'weighted',highShare:40,rounding:'nearest',thirdPair:'same'}).score,6.5);
});
function disagree(s){
  fs.writeFileSync(s.fixture,fs.readFileSync(s.fixture,'utf8').replace('points:[5,5],total:10',"points:[5,request.role==='A'?4:5],total:request.role==='A'?9:10"));
}
const approveChange=({prompt})=>prompt.match(/「(确认[^」]+)」/)[1];
test('Change a completed grading rule after audit, cancel, resume a lost correction, and audit the new rule',async t=>{
  const s=await session(t);
  disagree(s);
  const proposal={merge:'weighted',rounding:'down',highShare:70,thirdPair:'average'};
  const job=ws.metaFor(s.dir).job;
  ws.saveJob(s.dir,job,{...cfg,limit:'until',quantity:2,auditAtLimit:true},true);
  await s.run('trial');
  await s.run('full');
  const prev=ws.snapshot(s.dir);
  assert.equal(prev.checked,2);assert.ok(prev.audit);assert.deepEqual(s.marks.map(x=>x.score),[10,10]);
  const mark=s.events.length;
  const results=path.join(s.dir,'records',prev.scope+'-models.jsonl');
  const before=fs.statSync(results).size;
  let preview;
  await s.run('recalculate',undefined,proposal,msg=>{preview=msg.rows;return '';});
  assert.deepEqual(preview,[{n:1,old:10,now:9},{n:2,old:10,now:9}]);
  assert.ok(!s.events.includes('saveRepeatResult'));
  assert.equal(ws.snapshot(s.dir).settings.merge,'balanced');
  assert.equal(ws.snapshot(s.dir).approval.id,prev.approval.id);
  s.config.disconnectOnChange=true;
  await assert.rejects(s.run('recalculate',undefined,proposal,approveChange),/平台请求失败或连接中断/);
  assert.equal(ws.snapshot(s.dir).recalculating,true);
  s.config.offline=false;
  await s.run('recalculate',undefined,proposal);
  assert.deepEqual(s.marks.map(x=>x.score),[9,9]);
  const updated=ws.snapshot(s.dir);
  assert.equal(updated.audit,null);
  assert.equal(updated.revision,undefined);
  assert.equal(updated.settings.highShare,70);
  assert.notEqual(prev.approval.id,updated.approval.id);
  assert.ok(!s.events.slice(mark).some(n=>['singleGet','getManyContent','uploadManyResult'].includes(n)));
  assert.equal(s.events.filter(v=>v==='saveRepeatResult').length,2);
  assert.equal(fs.statSync(results).size,before);
  await s.run('audit');
  assert.ok(ws.snapshot(s.dir).audit.rows.every(r=>r.review.total===9&&r.gap===0));
  assert.ok(fs.readdirSync(path.join(s.dir,'records')).some(f=>f.endsWith('previous-audit.json')));
});
test('Recalculation accepts a new effort, checks all marks and preserves legacy audit decisions',async t=>{
  const s=await session(t);
  disagree(s);
  const job=ws.metaFor(s.dir).job;
  ws.saveJob(s.dir,job,{...cfg,limit:'until',quantity:2,auditAtLimit:true},true);
  await s.run('trial');
  await s.run('full');
  const revise=()=>s.run('recalculate',undefined,{merge:'low'},approveChange);
  const info=ws.snapshot(s.dir);
  ws.saveJob(s.dir,job,{...cfg,effort:'max'},true);
  s.marks[0].score=8;
  await assert.rejects(revise(),/平台分数/);
  s.marks[0].score=10;
  const f=path.join(s.dir,'records',info.scope+'-audit.json');
  const audit=ws.json(f);
  audit.rows[0].teacher={score:10};fs.writeFileSync(f,JSON.stringify(audit));
  const output=await revise();
  assert.match(output,/跳过 1 份/);
  const after=ws.snapshot(s.dir);
  assert.equal(after.audit,null);
  assert.deepEqual(after.rows.find(r=>r.id===audit.rows[0].id).teacher,{score:10});
  assert.equal(after.rows.find(r=>!r.teacher).score,9);
  assert.ok(after.rows.every(r=>r.effort===cfg.effort));
  assert.equal(s.events.filter(x=>x==='saveRepeatResult').length,1);
});
test('Do not hold a second wave of online papers while slots are full',async t=>{
  const s=await session(t);
  ws.saveJob(s.dir,ws.metaFor(s.dir).job,{...cfg,batch:8,chunk:1,lanes:4},true);
  assert.equal(advice.plan(ws.metaFor(s.dir).settings).size,2);
  await s.run('trial');
  await s.run('once');
  assert.equal(ws.snapshot(s.dir).checked,2);
  assert.equal(s.events.filter(x=>x==='uploadManyResult').length,1);
  assert.equal(advice.scope({limit:'until',quantity:30},24,54).remaining,6);
  assert.equal(advice.scope({limit:'leave',quantity:10},24,54).remaining,20);
  assert.equal(advice.scope({limit:'until',quantity:24},24,54).remaining,0);
});

test('Changing audit coverage and scoring keeps confirmed marks and can continue a legacy job',async t=>{
  const s=await session(t);
  disagree(s);
  const job=ws.metaFor(s.dir).job;
  const first={...cfg,limit:'until',quantity:4,auditAtLimit:true};
  ws.saveJob(s.dir,job,first,true);
  await s.run('trial');
  await s.run('full');
  const before=ws.snapshot(s.dir);
  assert.equal(before.checked,4);
  assert.equal(before.audit.rows.length,1);
  assert.equal(before.audit.rows[0].review.total,10);
  const base=path.join(s.dir,'records',before.scope);
  const read=()=>ws.json(base+'-audit.json');
  const approval=ws.json(base+'-approval.json');
  approval.rules='原给分规则，抽查比例 25%（正批同口径一二三评）。';
  delete approval.formalRate;delete approval.auditOptions;delete approval.auditRate;
  fs.writeFileSync(base+'-approval.json',JSON.stringify(approval));
  const scores=fs.readFileSync(base+'.json','utf8');
  const start=s.events.length;
  ws.saveJob(s.dir,job,{...first,rate:75},true);
  await s.run('audit');
  assert.equal(read().rows.length,3);assert.equal(read().reused,1);
  assert.equal(s.activity[0].detail,'已抽查 1 / 3 份');
  assert.equal(s.activity.at(-1).detail,'已抽查 3 / 3 份');
  assert.equal(ws.snapshot(s.dir).approval.id,before.approval.id);
  const different={...first,rate:75,auditRule:{merge:'weighted',rounding:'down',highShare:70,thirdPair:'same',sentinel:'flag'}};
  ws.saveJob(s.dir,job,different,true);
  await s.run('audit');
  const audit=read();
  assert.equal(audit.auditRate,.75);assert.equal(audit.sentinelMode,'flag');
  assert.equal(audit.mergeMode.highShare,70);
  assert.equal(audit.rows.length,3);assert.ok(audit.rows.every(r=>r.score===10&&r.review.total===9));
  assert.match(fs.readFileSync(base+'-抽查.md','utf8'),/高分占 70%/);
  assert.equal(ws.snapshot(s.dir).approval.id,before.approval.id);
  await s.run('audit');
  assert.deepEqual(read().batches,audit.batches);
  assert.equal(s.activity[0].detail,'已抽查 3 / 3 份');
  ws.saveJob(s.dir,job,{...different,rate:1},true);
  await s.run('audit');
  assert.equal(read().rows.length,3);assert.equal(read().reused,3);
  assert.equal(fs.readFileSync(base+'.json','utf8'),scores);
  assert.ok(!s.events.slice(start).some(e=>['singleGet','singleSend','getManyContent','uploadManyResult','saveRepeatResult'].includes(e)));
  assert.ok(fs.readdirSync(path.join(s.dir,'records')).filter(n=>/-audit-.+\.json$/.test(n)).length>=3);
  ws.saveJob(s.dir,job,{...different,limit:'all',rate:100},true);
  await s.run('trial');
  await s.run('full');
  assert.deepEqual(s.marks.map(m=>m.score),[10,10,10,10,10]);
  assert.equal(read().rows.length,5);assert.ok(read().rows.every(r=>r.review.total===9));
  ws.saveJob(s.dir,job,{...cfg,rate:100},true);
  await s.run('audit');
  assert.ok(read().rows.every(r=>r.review.total===10));
  assert.ok(!s.events.includes('saveRepeatResult'));
});
test('Audit rate uses whole percentages, and mandatory papers do not reduce random coverage',()=>{
  for(const rate of [0,25.5,101])assert.throws(()=>ws.validateOptions({...cfg,rate}),/抽查比例/);
  assert.throws(()=>ws.validateOptions({...cfg,auditRule:{merge:'low'}}),/抽查给分/);
  const {choose}=require('../../engine/audit.cjs');
  const pool=Array.from({length:100},(_,i)=>({id:String(i),score:7}));
  assert.equal(choose(pool,'test',10,.07).sample.length,7);
  pool[0].thirdRated=true;pool[1].sentinelFlag=true;pool[2].score=0;
  assert.equal(choose(pool,'test',10,.01).sample.length,4);
});

test('A legacy Doubao partial audit can hand off the remaining papers to CodeBuddy only after a fresh trial',async t=>{
  // Both drivers use the same isolated synthetic executable for this test.
  const preload=path.join(temp(t),'offline.cjs');
  fs.writeFileSync(preload,`
    const cli=require(${JSON.stringify(require.resolve('../../orchestrator/cli-runner.cjs'))});
    const run=cli.runCliLane;
    cli.runCliLane=(_engine,...args)=>run('codebuddy',...args);
  `);
  const s=await session(t,['--require',preload]);
  const job=ws.metaFor(s.dir).job;
  const initial={...cfg,engine:'doubao',effort:'max',limit:'until',quantity:2,auditAtLimit:true,rate:100};
  ws.saveJob(s.dir,job,initial,true);
  await s.run('trial');
  await s.run('full');
  const {scope,approval}=ws.snapshot(s.dir);
  const dir=path.join(s.dir,'records'),base=path.join(dir,scope);
  const before=ws.json(base+'.json').filter(b=>b.state==='已核对');
  assert.equal(before.length,1);
  assert.equal(before[0].engine,'doubao');
  const partial=ws.json(base+'-audit.json');
  assert.equal(partial.totalPool,2);
  const old=path.join(dir,approval.id+'-confirmed.json');
  delete approval.rubricId;
  fs.writeFileSync(old,JSON.stringify(approval));
  fs.writeFileSync(base+'-approval.json',JSON.stringify(approval));
  const next={...initial,...advice.selection(initial,'engine','codebuddy',ws.models),limit:'all'};
  assert.equal(next.effort,'max');
  for(const change of [{model:'GLM 5.4'},{effort:'high'},{merge:'low'},{sentinel:'flag'}]){
    ws.saveJob(s.dir,job,{...next,...change},true);
    await s.run('trial');
    assert.ok(ws.snapshot(s.dir).pilot.passed);
    assert.equal(s.marks.length,2);
  }
  ws.saveJob(s.dir,{...job,answer:'新答案'},next,true);
  await s.run('trial');
  ws.saveJob(s.dir,job,next,true);
  await assert.rejects(s.run('full'),/完成试评/);
  assert.equal(s.marks.length,2);
  await s.run('trial');
  const batch=ws.json(base+'.json').at(-1);
  assert.equal(batch.engine,'codebuddy');
  assert.notEqual(batch.policy,approval.id);
  fs.writeFileSync(base+'-eval-cache.json',JSON.stringify({
    cacheKey:[approval.id,next.model,next.effort].join('|'),items:{[batch.plan[0].imgKey]:{score:0}}
  }));
  await s.run('full');
  const done=ws.json(base+'.json').filter(b=>b.state==='已核对');
  assert.deepEqual(done[0],before[0]);
  assert.ok(done.slice(1).every(b=>b.engine==='codebuddy'&&b.policy===batch.policy));
  assert.deepEqual(ws.json(old),approval);
  assert.deepEqual(ws.json(base+'-audit-partial-2.json'),partial);
  const audit=ws.json(base+'-audit.json');
  assert.equal(audit.policy,batch.policy);
  assert.equal(audit.totalPool,5);
  assert.ok(audit.rows.every(r=>r.label.startsWith('第')&&r.origPoints&&r.review.total===10));
  assert.equal(new Set(s.marks.map(m=>m.fkPaperStudentId)).size,5);
  assert.equal(s.marks.length,5);
  assert.ok(!s.events.includes('saveRepeatResult'));
});

test('After two formal timeouts the automatic audit still uses all lane pairs, including on resume',async t=>{
  const s=await scriptedRatings(t,['timeout','timeout'],{lanes:7,chunk:2,limit:'all',rate:100});
  const out=await s.run('full');
  assert.match(out,/每批最多领 1 份/);
  const file=path.join(s.dir,'records',ws.snapshot(s.dir).scope+'-audit.json');
  const audit=ws.json(file);
  assert.equal(audit.auditBatch,6);
  assert.deepEqual(audit.batches.map(b=>b.count),[5]);
  assert.ok(s.activity.some(x=>x.phase==='audit'&&x.detail.includes('本批 5 份')));
  audit.auditBatch=1;
  for(const r of audit.rows.slice(0,3)){r.status='已送评';delete r.graded;delete r.review;}
  fs.writeFileSync(file,JSON.stringify(audit));
  await s.run('audit');
  assert.equal(ws.json(file).auditBatch,6);
  assert.equal(ws.json(file).batches.at(-1).count,3);
  assert.equal(s.marks.length,5);
});

test('Teacher confirms an audit resumed under the other engine and checks all platform marks',async t=>{
  const s=await scriptedRatings(t,[],{limit:'all',rate:100,effort:'max'});
  await s.run('full');
  const {scope,settings,job,approval}=ws.snapshot(s.dir);
  const file=path.join(s.dir,'records',scope+'-audit.json');
  const before=ws.json(file);
  before.rows[0].status='已送评';
  before.rows[1].status='相差超过 2 分，请老师核实';
  fs.writeFileSync(file,JSON.stringify(before));
  ws.saveJob(s.dir,job,{...settings,engine:'doubao'},true);
  await s.run('audit');
  assert.deepEqual(ws.snapshot(s.dir).approval,approval);
  const cross=ws.json(file);
  assert.notEqual(cross.policy,approval.id);
  assert.equal(cross.engine,'doubao');
  assert.ok(cross.rows.every(r=>r.status==='一致'));
  cross.rows[1].status='相差超过 2 分，请老师核实';
  fs.writeFileSync(file,JSON.stringify(cross));
  const answer=({prompt})=>prompt.startsWith('选择')?'1':prompt.startsWith('请查看')?'8':prompt.match(/「(核定 [^」]+)」/)?.[1];
  const result=await s.run('teacher',undefined,undefined,answer);
  assert.match(result,/查回 5 份/);
  assert.equal(ws.json(file).rows[1].teacher.pending,false);
  assert.deepEqual(s.marks.map(m=>m.score).sort(),[10,10,10,10,8]);
  assert.equal(s.events.filter(e=>e==='saveRepeatResult').length,1);
});

test('Revision resumes only the interrupted rating after a 429, without claiming or changing papers',async t=>{
  const preload=path.join(temp(t),'revision.cjs');
  fs.writeFileSync(preload,`
    const fs=require('node:fs');
    require(${JSON.stringify(require.resolve('../../engine/bridge.cjs'))}).connect=async()=>{};
    require(${JSON.stringify(require.resolve('../../engine/grading.cjs'))}).modelAgent=()=>async(role,rows,opts)=>{
      if(opts.phase==='revision'){
        if(!opts.slowMode||opts.deadlineMs)throw Error('unexpected revision timeout');
        const seen=fs.existsSync('ratings.txt')?fs.readFileSync('ratings.txt','utf8'):'';
        fs.appendFileSync('ratings.txt',role);
        if(role==='B'&&!seen.includes('B'))throw Object.assign(Error('HTTP 429'),{rateLimited:true});
      }
      return {papers:rows.map(({id})=>({id,points:[5,5],total:10,note:'离线评分依据',status:'OK'}))};
    };
  `);
  const s=await session(t,['--require',preload]);
  const settings={...cfg,chunk:1,lanes:4};
  const {job}=ws.metaFor(s.dir);
  ws.saveJob(s.dir,job,settings,true);
  await s.run('trial');
  await s.run('once');
  const before=ws.snapshot(s.dir);
  ws.saveJob(s.dir,{...job,answer:job.answer+'。按步骤核对。'},settings,true);
  s.events.length=0;
  await assert.rejects(s.run('revision'),/429/);
  const calls=()=>fs.readFileSync(path.join(s.dir,'ratings.txt'),'utf8');
  assert.equal(calls().split('').sort().join(''),'AABB');
  assert.equal(ws.snapshot(s.dir).checked,2);
  await s.run('revision');
  assert.equal(calls().slice(4),'B');
  const ledger=ws.json(path.join(s.dir,'records',before.scope+'.json'));
  const checked=ledger.find(b=>b.state==='已核对');
  assert.equal(checked.revisions[0].policy,before.approval.id);
  assert.deepEqual(checked.plan.map(p=>p.score),[10,10]);
  assert.ok(!s.events.some(e=>['singleGet','getManyContent','saveRepeatResult','uploadManyResult'].includes(e)));
});

test('WO-07 direct change outside the sample, reconnect, full verification and re-adjudication',async t=>{
  const s=await scriptedRatings(t,[],{limit:'all',rate:25});
  await s.run('full');
  const before=ws.snapshot(s.dir);
  const base=path.join(s.dir,'records',before.scope),audit=ws.json(base+'-audit.json');
  const {id,batch,index}=before.rows.find(r=>!r.review);
  const raw=()=>ws.json(base+'.json')[batch-1].plan[index-1];
  const initial=raw();
  const change=(old,score)=>s.run('teacher',undefined,{paperId:id,score,phrase:'核定 '+old+' → '+score});
  const writes=()=>s.events.filter(e=>e==='saveRepeatResult').length;
  await assert.rejects(change(9,7),/短语/);
  s.marks.at(-1).score=8;
  await assert.rejects(change(10,7),/查回成绩/);
  assert.equal(writes(),0);
  s.marks.at(-1).score=10;
  s.config.disconnectOnChange=true;
  await assert.rejects(change(10,7),/中断/);
  const pending=ws.snapshot(s.dir);
  assert.equal(pending.rows.find(r=>r.id===id).score,10);
  assert.ok(pending.teacherPending);
  assert.equal(pending.issueCount,1);
  s.config.offline=false;
  await s.run('verify');
  assert.equal(writes(),1);
  assert.equal(raw().teacher.pending,false);
  assert.equal(ws.snapshot(s.dir).rows.find(r=>r.id===id).score,7);
  await change(7,8);
  const {teacher,...unchanged}=raw();
  assert.equal(teacher.history[0].score,7);
  assert.equal(teacher.old,7);
  assert.equal(teacher.score,8);
  assert.deepEqual(unchanged,initial);
  assert.deepEqual(ws.json(base+'-audit.json'),audit);
  assert.equal(ws.snapshot(s.dir).audit.rows.some(r=>r.id===id),false);
  const selection=[{id,batch,index}];
  const csv=ws.csv(s.dir,false,selection);
  assert.equal(csv.trim().split('\n').length,2);
  assert.match(csv,/"10","10","","8"/);
  assert.match(csv,/"已核定"/);
  assert.match(ws.csv(s.dir),/"10","10","","8"/);
  assert.throws(()=>ws.csv(s.dir,false,[{id,batch,index:index+1}]),/清单/);
  const events=s.events.length;
  ws.markReviewed(s.dir,id,true);
  assert.equal(ws.snapshot(s.dir).rows.find(r=>r.id===id).reviewed,true);
  assert.deepEqual(ws.metaFor(s.dir).reviewedIds,[id]);
  ws.markReviewed(s.dir,id,false);
  assert.deepEqual(ws.metaFor(s.dir).reviewedIds,[]);
  assert.equal(s.events.length,events);
  await s.run('audit');
  assert.equal(ws.snapshot(s.dir).audit.rows.length,audit.rows.length);
  await s.run('recalculate',undefined,{merge:'low'},approveChange);
  await s.run('revision');
  assert.equal(raw().teacher.score,8);
  assert.equal(writes(),2);
});

test('WO-07 external audit pages remain readable offline, never eligible for direct changes',async t=>{
  const s=await scriptedRatings(t,[],{limit:'all',rate:100});
  for(let i=1;i<=5;i++)s.marks.push({fkPaperStudentId:'s'+i,score:10,markingTaskDistributeId:'d'+i});
  await s.run('audit');
  const x=ws.snapshot(s.dir);
  assert.equal(x.external.length,5);
  for(const r of x.external){
    assert.equal(r.review.status,'一致');
    assert.match(ws.imageData(s.dir,r)[0],/^data:image\/png;base64,/);
  }
  await assert.rejects(s.run('teacher',undefined,{paperId:x.external[0].id,score:9,phrase:'核定 10 → 9'}),/前往平台/);
  assert.ok(!s.events.includes('saveRepeatResult'));
});

test('WO-07 shared warnings, half-point buckets, live queue, combined search and review filters',()=>{
  const rules=require('../../engine/review.js');
  const a={total:4.5,points:[2,2.5],note:'请核对末行'};
  const b={...a,note:''};
  assert.equal(rules.warning({a,b}),'reminder');
  assert.equal(rules.warning({a,b:a}),'priority');
  assert.equal(rules.warning({a,b:{...b,points:[1,3.5]}}),'priority');
  assert.equal(rules.warning({a,b:{...b,total:5}}),'priority');
  assert.equal(rules.warning({a:b,b}),'');
  for(const g of [{hold:true},{a:{status:'HOLD'}},{a:{note:'无法判读'}},{a:{total:0},b:{total:.5}},{a,b:{total:8}}])
    assert.equal(rules.warning(g),'critical');
  assert.equal(rules.warning(null,{score:1,review:{total:0}}),'critical');
  const rows=[0,4,4.5,4.5,5,7.5,8,9.5,10].map((score,i)=>({
    score,id:String(i),label:'卷 '+i,reviewed:i===2,warning:i<4?'priority':'reminder',
    review:{status:i===0?'已送评':i===1?'未开始':i===2?'老师核实':'一致',gap:i===2?3:0}
  }));
  const job={rows,trials:[],waiting:[],external:[],job:{maxScore:10}};
  const query=filters=>rules.select(job,{tab:'formal',...filters});
  assert.deepEqual(query({}).counts,[1,3,2,2,1]);
  assert.equal(query({range:1,filter:'卷'}).rows.length,3);
  assert.equal(query({tab:'issue',range:1,exact:4.5,filter:'卷2'}).rows[0].id,'2');
  assert.equal(query({tab:'difference',range:1}).rows.length,1);
  assert.equal(query({tab:'warning',level:'priority',exact:4.5,unread:true}).rows[0].id,'3');
  assert.equal(query({tab:'review'}).rows.length,7);
  assert.equal(query({tab:'review',queue:'queued'}).rows.length,2);
  assert.deepEqual(rules.auditCounts(rows.map(x=>x.review)),{queued:2,complete:7,consistent:6,small:0,issue:1,decided:0});
  rows[1].review={status:'相差不超过 2 分',gap:1};
  assert.equal(query({tab:'review',range:1}).rows.length,3);
  assert.equal(rules.auditCounts(rows.map(x=>x.review)).small,1);
});

test('WO-07 settings cleanup only trims expired or excessive diagnostic logs',t=>{
  const dir=ws.init(temp(t),'local'),logs=path.join(dir,'records','commander_logs');
  ws.mkdir(logs);
  for(const name of ['old.log','recent.log','audit.json','answer.png','marks.csv']){
    const file=path.join(logs,name);
    fs.writeFileSync(file,name);
    if(name!=='recent.log')fs.utimesSync(file,1,1);
  }
  assert.equal(ws.cleanLogs([dir]),1);
  assert.deepEqual(fs.readdirSync(logs).sort(),['answer.png','audit.json','marks.csv','recent.log']);
  assert.equal(ws.cleanLogs([dir]),0);
});

if(process.env.GRADE_TEST_WITH_PAGE)test('WO-07 live progress routes and refresh preserve the reader, filters, zoom and scroll',async()=>{
  await require(process.env.GRADE_TEST_WITH_PAGE)(require('./review-ui.cjs'));
});

test('WO-07 legacy pending audit recovery is read-only on the platform and direct changes overlay original evidence',async t=>{
  const s=await scriptedRatings(t,[],{limit:'all',rate:100});
  await s.run('full');
  const x=ws.snapshot(s.dir),base=path.join(s.dir,'records',x.scope);
  const file=base+'-audit.json',before=ws.json(file),row=before.rows.find(r=>r.id===x.rows[0].id);
  row.teacher={score:7,pending:true,at:'2025-01-08'};
  row.status='教师已核定，待查回';
  fs.writeFileSync(file,JSON.stringify(before));
  const oldJob=fs.readFileSync(base+'.json','utf8'),policy=fs.readFileSync(base+'-approval.json','utf8');
  assert.equal(ws.snapshot(s.dir).rows[0].score,10);
  await assert.rejects(s.run('verify'),/禁止重交/);
  assert.equal(fs.readFileSync(base+'.json','utf8'),oldJob);
  s.marks[0].score=7;
  await s.run('verify');
  assert.ok(!s.events.includes('saveRepeatResult'));
  const recovered=ws.snapshot(s.dir);
  assert.equal(recovered.rows[0].score,7);
  assert.equal(recovered.teacherPending,false);
  // Simulate interruption after the ledger was settled but before audit.json was saved.
  fs.writeFileSync(file,JSON.stringify(before));
  assert.equal(ws.snapshot(s.dir).teacherPending,true);
  await assert.rejects(s.run('audit'),/待核对/);
  await s.run('verify');
  assert.equal(ws.snapshot(s.dir).teacherPending,false);
  assert.deepEqual(ws.snapshot(s.dir).rows[0].teacher,recovered.rows[0].teacher);
  assert.ok(!s.events.includes('saveRepeatResult'));
  const receipt=fs.readFileSync(file,'utf8');
  await s.run('teacher',undefined,{paperId:row.id,score:6,phrase:'核定 7 → 6'});
  const edited=ws.snapshot(s.dir),merged=edited.audit.rows.find(r=>r.id===row.id);
  assert.equal(edited.rows[0].originalScore,10);
  assert.equal(merged.teacher.score,6);
  assert.equal(merged.status,'教师核定 6 分，已查回');
  assert.doesNotMatch(ws.csv(s.dir),/待查回|教师核定 7 分/);
  assert.equal(merged.teacher.history[0].score,7);
  assert.equal(merged.teacher.history[0].source,'audit');
  assert.equal(merged.score,10);
  assert.deepEqual(merged.graded,row.graded);
  assert.equal(fs.readFileSync(file,'utf8'),receipt);
  assert.equal(fs.readFileSync(base+'-approval.json','utf8'),policy);
  const report=fs.readFileSync(base+'-抽查.md','utf8');
  assert.match(report,/老师定分 6 分/);
  assert.doesNotMatch(report,/待查回/);
  await s.run('audit');
  assert.equal(fs.readFileSync(file,'utf8'),receipt);
  assert.equal(s.events.filter(e=>e==='saveRepeatResult').length,1);
});

test('WO-07 interrupted audit resumes after a decision and never overwrites or adds papers',async t=>{
  const s=await scriptedRatings(t,[],{limit:'all',rate:100});
  await s.run('full');
  const {scope,rows}=ws.snapshot(s.dir);
  const file=path.join(s.dir,'records',scope+'-audit.json'),state=ws.json(file);
  const queued=state.rows.find(r=>r.id===rows[0].id);
  queued.status='未开始';
  delete queued.review;delete queued.graded;
  fs.writeFileSync(file,JSON.stringify(state));
  await s.run('teacher',undefined,{paperId:queued.id,score:9,phrase:'核定 10 → 9'});
  await s.run('audit');
  const after=ws.snapshot(s.dir);
  assert.equal(after.rows[0].score,9);
  assert.equal(after.rows[0].review.score,10);
  assert.equal(after.rows[0].review.review,undefined);
  assert.match(after.rows[0].review.status,/教师核定/);
  assert.equal(after.rows[0].review.teacher.score,9);
  assert.deepEqual(after.audit.rows.map(r=>r.id),state.rows.map(r=>r.id));
  assert.equal(s.events.filter(e=>e==='saveRepeatResult').length,1);
});

test('WO-08 encrypted profiles, isolated process environments and packaging',async t=>{
  const {accountStore,gateway}=require('../codebuddy-accounts.cjs');
  const {configure,cliEnv,cleanEnv}=require('../../orchestrator/cli-context.cjs');
  t.after(()=>configure(null));
  const dir=temp(t),file=path.join(dir,'codebuddy-accounts.bin');
  let available=false,clear;
  const storage={isAsyncEncryptionAvailable:async()=>available,
    encryptStringAsync:async text=>{clear=text;return Buffer.from('OS cipher');},
    decryptStringAsync:async cipher=>{assert.equal(cipher.toString(),'OS cipher');return {result:clear};}};
  const store=accountStore(dir,storage);
  const entry={name:'主号',environment:'internal',apiKey:'ck_private_first_1234'};
  await assert.rejects(store.change('save',entry),/系统加密/);
  assert.ok(!fs.existsSync(file));available=true;
  const view=await store.change('save',entry),id=view.profiles[0].id;
  assert.equal(view.profiles[0].tail,'****1234');
  assert.doesNotMatch(JSON.stringify(view),/private|apiKey/);
  assert.equal(fs.readFileSync(file,'utf8'),'OS cipher');
  await store.change('switch',{profileId:id});
  await store.change('save',{profileId:id,name:'新名',environment:'internal'});
  assert.equal(store.context('codebuddy').env.CODEBUDDY_API_KEY,entry.apiKey);
  await store.change('save',{profileId:id,name:'新名',apiKey:'ck_second_secret',environment:'internal'});
  const reopened=accountStore(dir,storage);
  await reopened.load();
  assert.equal(reopened.view().active.profileId,id);
  assert.equal(reopened.view().profiles[0].name,'新名');
  const dirty={PATH:'/bin',CODEBUDDY_API_KEY:'outside',CODEBUDDY_BASE_URL:'x',CODEBUDDY_AUTH_TOKEN:'old',
    CODEBUDDY_INTERNET_ENVIRONMENT:'internal',CODEBUDDY_CONFIG_DIR:'old',codebuddy_api_key:'another'};
  assert.deepEqual(cleanEnv(dirty),{PATH:'/bin'});
  configure(store.context('codebuddy'));
  const first=cliEnv('codebuddy',dirty);
  assert.equal(first.CODEBUDDY_API_KEY,'ck_second_secret');assert.equal(first.CODEBUDDY_INTERNET_ENVIRONMENT,'internal');
  assert.equal(first.CODEBUDDY_AUTH_TOKEN,undefined);assert.equal(first.CODEBUDDY_BASE_URL,undefined);
  assert.deepEqual(cliEnv('doubao',dirty),{PATH:'/bin'});
  for(const value of ['http://host','https://','//host','https://user:pass@host','https://host?token=private','https://host/#secret','https:///foo','https://host/path\n']){
    assert.throws(()=>gateway(value),/HTTPS/);
  }
  for(const environment of ['global','custom']){
    const data=await store.change('save',{...entry,name:environment,environment,baseUrl:'https://EXAMPLE.com:443/v1/'});
    const profileId=data.profiles.at(-1).id;
    await store.change('switch',{profileId});
    configure(store.context('codebuddy'));
    const e=cliEnv('codebuddy',dirty);
    assert.notEqual(first.CODEBUDDY_CONFIG_DIR,e.CODEBUDDY_CONFIG_DIR);
    assert.equal(e.CODEBUDDY_INTERNET_ENVIRONMENT,undefined);
    assert.equal(e.CODEBUDDY_BASE_URL,environment==='custom'?'https://example.com/v1':undefined);
    assert.notEqual(store.view().serviceRoute,'internal');
    await assert.rejects(store.change('delete',{profileId}),/先切换/);
  }
  const qr=await store.change('switch',{profileId:'qr'});
  assert.equal(qr.profiles.length,3);assert.equal(qr.serviceRoute,'internal');
  configure(store.context('codebuddy'));
  assert.deepEqual(cliEnv('codebuddy',dirty),{PATH:'/bin'});
  await store.change('delete',{profileId:id});
  assert.equal(store.view().profiles.length,2);
  available=false;
  await assert.rejects(store.change('delete',{profileId:qr.profiles[1].id}),/系统加密/);
  assert.equal(store.view().profiles.length,2);
  await assert.rejects(reopened.load());assert.throws(()=>reopened.context('codebuddy'),/系统加密/);
  const pack=fs.readFileSync(path.join(__dirname,'../build/pack.cjs'),'utf8');
  for(const name of fs.readdirSync(path.join(__dirname,'..')).filter(x=>x.endsWith('.cjs')))assert.ok(pack.includes("'"+name+"'"),name);
});

test('WO-08 daily accounting includes cancelled attempts, retries, different jobs and engines without retaining raw payloads',t=>{
  const dir=temp(t),{ledger}=require('../../orchestrator/usage-ledger.cjs'),l=ledger(dir);
  const c={profileId:'profile',authMode:'api',switchedAt:97},today=new Date(2026,4,21,10).getTime();
  const stats={credits:.25,creditStatus:'known',modelCalls:2,tokens:15,tokenStatus:'known',apiKey:'private'};
  const launch=(job,time)=>{
    const run=l.track('codebuddy',c,job);
    run.receive({kind:'start',id:1},time);
    run.receive({kind:'update',id:1,usage:stats},time);
    run.receive({kind:'finish',id:1,usage:stats,connected:true},time);
    return run;
  };
  launch('a',today-86400000).close();launch('b',today).close();
  const run=launch('a',today);
  run.receive({kind:'start',id:2},today);
  run.receive({kind:'finish',id:2,reason:'quotaExhausted',resetAt:1800000000},today);
  run.receive({kind:'start',id:3},today);
  run.receive({kind:'update',id:3,usage:stats},today);
  assert.equal(l.view('a',[{id:c.profileId}],today).codebuddy.profile.today.starts,4);
  run.close();
  const alt=l.track('doubao',{profileId:'qr',authMode:'qr'},'b');
  alt.receive({kind:'start',id:1},today);alt.close();
  const report=ledger(dir).view('a',[{id:c.profileId}],today),s=report.codebuddy.profile;
  assert.equal(report.doubao.today.starts,1);
  assert.equal(report.codebuddy.qr.today.credits,null);
  assert.equal(s.job.starts,4);assert.equal(s.today.credits,.75);
  assert.equal(s.run.credits,.5);assert.equal(s.run.modelCalls,4);
  assert.equal(s.run.tokenStatus,'partial');assert.equal(s.today.creditStatus,'partial');
  assert.equal(s.incident.reason,'quotaExhausted');assert.equal(s.run.switchedAt,97);
  assert.doesNotMatch(fs.readFileSync(path.join(dir,'cli-usage.json'),'utf8'),/private|apiKey/);
  const {redact,writeDiagnostic}=require('../../orchestrator/diagnostic-logs.cjs');
  const logs=path.join(dir,'commander_logs');
  for(const v of ['apiKey=private','CODEBUDDY_AUTH_TOKEN: private','"CODEBUDDY_API_KEY":"private"','ck_private']){
    assert.doesNotMatch(redact(v),/private/);
    writeDiagnostic(logs,{apiKey:'private',log:v});
  }
  for(const f of fs.readdirSync(logs))assert.doesNotMatch(fs.readFileSync(path.join(logs,f),'utf8'),/private/);
});

test('WO-08 a real worker preserves a partial rating across manual switch after 6004, isolates routes and keeps provenance',async t=>{
  const s=await session(t);
  const cli=(profileId,serviceRoute='internal')=>({profileId,serviceRoute,authMode:'api',switchedAt:100,
    env:{CODEBUDDY_API_KEY:'ck_private_'+profileId,CODEBUDDY_CONFIG_DIR:path.dirname(s.fixture)}});
  const run=(mode,id,route)=>s.run(mode,undefined,undefined,undefined,cli(id,route));
  const code=fs.readFileSync(s.fixture,'utf8').replace("const reply=request",[
    "const api=process.env.CODEBUDDY_API_KEY;",
    "if(!api||process.env.CODEBUDDY_AUTH_TOKEN)throw Error('bad env');",
    "const stage={id:'model:1',source:'model',credits:.25};",
    "const turn={kind:'stage',requestId:'t',stage,total:{credits:.25,creditStatus:'known'}};",
    "send({type:'system',subtype:'usage_update',_meta:{'codebuddy.ai/turnUsage':turn}});",
    "if(request.phase==='formal'&&request.role==='B'&&api.endsWith('_old')){",
    "send({type:'result',session_id:'err',is_error:true,errors_info:[{status:429,code:6004,quota:{remaining:0},resetAt:1800000000}],errors:['denied '+api]});process.exitCode=1;return;}",
    "const reply=request"
  ].join('\n'));
  fs.writeFileSync(s.fixture,code);
  await run('trial','old');
  const prior=ws.snapshot(s.dir).approval;
  const recordDir=path.join(s.dir,'records'),base=path.join(recordDir,prior.scope);
  await assert.rejects(run('once','old'),e=>e.reason==='quotaExhausted'&&e.resetAt===new Date(1800000000000).toISOString()&&!e.message.includes('ck_private'));
  assert.equal(s.marks.length,0);
  const snap=ws.snapshot(s.dir);
  assert.ok(snap.pilot.current);assert.equal(snap.pendingCount,0);
  assert.equal(ws.snapshot(s.dir,'new-gateway').pilot.current,false);
  const {openEvalCache}=require('../../engine/eval-cache.cjs');
  const open=serviceRoute=>openEvalCache(recordDir,prior.scope,prior,'formal',()=>{},{cliId:'deepseek-v4.1-flash',serviceRoute});
  assert.ok(open('internal').roleCache.size);
  assert.equal(open('new-gateway').roleCache.size,0);
  await assert.rejects(run('once','new','new-gateway'),/完成试评/);
  assert.equal(s.marks.length,0);
  await run('once','new');
  const x=ws.snapshot(s.dir);
  assert.equal(x.approval.id,prior.id);assert.equal(x.checked,2);assert.ok(x.pilot.canResume);
  for(const r of x.rows){
    assert.equal(r.result.a.profileId,'old');assert.equal(r.result.b.profileId,'new');
    assert.equal(r.result.b.authMode,'api');assert.equal(r.result.b.switchedAt,100);
  }
  const models=fs.readFileSync(base+'-models.jsonl','utf8');
  assert.match(models,/"profileId":"new"/);assert.doesNotMatch(models,/ck_private/);
  assert.equal(s.usage.filter(x=>x.kind==='start').length,s.usage.filter(x=>x.kind==='finish').length);
  assert.ok(s.usage.some(x=>x.kind==='finish'&&x.reason==='quotaExhausted'&&x.usage.credits===.25));
  await run('once','third');
  assert.equal(ws.snapshot(s.dir).checked,4);
  assert.equal(s.events.filter(x=>x==='uploadManyResult').length,2);
});

if(process.env.GRADE_TEST_WITH_PAGE)test('WO-08 manual recovery, custom gateway and tray preference in the renderer',async()=>{
  await require(process.env.GRADE_TEST_WITH_PAGE)(require('./accounts-ui.cjs'));
});

test('WO-08 assistant, rubric creation and connection test meter only their own isolated CLI requests',async t=>{
  const s=await session(t);
  const root=path.dirname(s.dir),secret='private-example-fixture';
  const catalog=path.join(root,'model-catalog.json'),serviceRoute='test-site';
  const settings={...cfg,model:'视觉测试',effort:'xhigh'};
  require('../../orchestrator/model-catalog.cjs').writeCatalogCache(catalog,'codebuddy',
    [{name:settings.model,cliId:'vision-test',efforts:['xhigh']}],serviceRoute);
  ws.saveJob(s.dir,ws.metaFor(s.dir).job,settings,true);
  fs.writeFileSync(s.fixture,[
    "const key=process.env.CODEBUDDY_API_KEY;",
    "if(!key||process.env.CODEBUDDY_AUTH_TOKEN||process.env.CODEBUDDY_BASE_URL!=='https://example.org/chat'||process.argv.join(' ').includes(key))process.exit(1);",
    "if(!process.argv.includes('vision-test')&&!process.argv.includes('deepseek-v4.1-flash'))process.exit(1);",
    "const result={reply:'已查看 '+key,action:'none',question:'18',maxScore:10,prompt:'测试题干',answer:'参考答案',criteria:[{key:'过程',points:10,rule:'说明过程'}]};",
    "console.log(JSON.stringify({type:'result',session_id:'test',result:JSON.stringify(result),_meta:{'codebuddy.ai/sessionCost':{total:{modelCalls:1,credits:2,hasCredits:true}}}}));"
  ].join('\n'));
  const {fingerprint}=require('../rubric-agent.cjs');
  const input={mode:'draft',question:{text:'原题',images:[]},answer:{text:'参考答案',images:[]}};
  const cli={serviceRoute,authMode:'api',profileId:'test',env:{CODEBUDDY_API_KEY:secret,CODEBUDDY_BASE_URL:'https://example.org/chat',CODEBUDDY_CONFIG_DIR:root}};
  for(const [name,type,data] of [
    ['assistant','ask',{...settings,question:'如何评分？'}],
    ['rubric-agent','generate',{dir:s.dir,stamp:fingerprint(ws.metaFor(s.dir)),input}],
    ['worker','testProfile',{}]
  ]){
    const child=fork(path.join(__dirname,'..',name+'.cjs'),[],{cwd:root,execArgv:[],env:{...process.env,
      JW_CLI_ROOT:root,JW_MODEL_CATALOG:catalog,CODEBUDDY_AUTH_TOKEN:'dirty'},silent:true,timeout:10000});
    const messages=[];
    let log='';
    for(const stream of [child.stdout,child.stderr])stream.on('data',x=>{log+=x;});
    child.on('message',m=>messages.push(m));
    child.send({type,data,cli});
    const [code]=await require('node:events').once(child,'close');
    assert.equal(code,0,log);
    assert.doesNotMatch(log+JSON.stringify(messages),/private-example-fixture/);
    const result=messages.at(-1);
    assert.ok(result.value||result.data?.ok,JSON.stringify(result));
    const events=messages.filter(m=>m.type==='usage').map(m=>m.data);
    assert.equal(events.filter(m=>m.kind==='start').length,1);
    assert.equal(events.at(-1).kind,'finish');
    assert.equal(events.at(-1).usage.credits,2);
  }
});

test('WO-09 real main dispatcher throttles by job and block, excludes running tasks and persists only monitor fields',async t=>{
  const root=temp(t),s=require('./fixture.cjs').monitorSite();
  const preview=await s.call('preview'),dir=ws.init(root,'istudyway',preview),id=path.basename(dir);
  const original=ws.snapshot(dir);
  assert.equal(original.peerStats,undefined);
  assert.equal(ws.snapshot(ws.init(root,'local')).peerStats,undefined);
  let now=Date.now();
  const file=require.resolve('../main.cjs'),local=require('node:module').createRequire(file);
  const mock={
    electron:{app:{requestSingleInstanceLock:()=>false,quit(){}}},
    './cloud.cjs':{state:()=>({profileId:'default'}),remember(){},page:async(op,arg)=>{
      assert.equal(op,'peerStats');
      assert.equal(arg.scope,preview.scope);assert.equal(arg.binding,preview.binding);
      const result=structuredClone(await s.call(op,arg));
      if(result.blocks){
        result.phone='private';
        result.blocks[0].account='private';
        result.blocks[0].teachers[0].employeeNo='private';
        result.summaries[0].teacherName='private';
      }
      return result;
    }}
  };
  // Keep the Electron startup branch off. Exercise call(), actual disk I/O and the bound page adapter.
  const source=fs.readFileSync(file,'utf8')+'\nroot=testRoot;return {call,setBusy:v=>{active=v}};';
  const app=require('node:vm').compileFunction(source,['require','__dirname','testRoot','Date'],{filename:file})(
    name=>mock[name]||local(name),path.dirname(file),root,{now:()=>now});
  const refresh=(args={})=>app.call('peerStats',{id,...args});
  const other={blockAttrId:'other-attr',markingType:2};
  app.setBusy({mode:'full'});
  await assert.rejects(refresh(),/运行中|进行中/);
  app.setBusy(null);
  await assert.rejects(refresh(other),/刷新本题/);
  await assert.rejects(refresh({id:path.basename(ws.init(root,'local'))}),/在线题目/);
  assert.equal(s.calls.length,0);
  const first=refresh();
  assert.match((await refresh()).message,/5 秒/);
  const p=(await first).peerStats;
  assert.equal(p.currentIndex,2);
  assert.equal(p.fetchedAt,now);
  assert.equal(p.summaries[2].groupAvg,8);
  assert.equal(p.summaries[0].groupAvg,null);
  assert.equal((await refresh({blockAttrId:'attr',markingType:1})).cooldownUntil,now+5000);
  assert.equal(s.calls.length,2);
  app.setBusy({mode:'trial'});
  await assert.rejects(refresh(other),/进行中/);
  app.setBusy(null);
  now+=100;
  const changed=(await refresh(other)).peerStats;
  assert.equal(s.calls.length,3);
  assert.equal(changed.summaries[0].groupAvg,23/3);
  assert.equal(changed.summaries[0].fetchedAt,now);
  assert.equal(changed.fetchedAt,p.fetchedAt);
  assert.deepEqual(changed.blocks[2],p.blocks[2]);
  assert.deepEqual(changed.blocks[0].teachers.map(t=>t.avgScore),[5,9]);
  assert.deepEqual(ws.snapshot(dir).peerStats,changed);
  assert.deepEqual(ws.snapshot(dir).progress,original.progress);
  assert.equal(ws.metaFor(dir).lastRun,undefined);
  const persisted=fs.readFileSync(path.join(dir,'desktop.json'),'utf8');
  assert.doesNotMatch(persisted,/private|13900001111|employeeNo|markingTeacherId|phone|email/i);
  now+=4899;
  assert.match((await refresh()).message,/1 秒/);
  assert.match((await refresh(other)).message,/1 秒/);
  assert.equal(s.calls.length,3);
  now++;
  s.data.progress={success:0,message:'private'};
  const denied=await refresh();
  assert.match(denied.message,/暂无统计/);
  assert.equal(s.calls.length,4);
  assert.equal(fs.readFileSync(path.join(dir,'desktop.json'),'utf8'),persisted);
  const another=ws.init(root,'istudyway',preview);
  await refresh({id:path.basename(another)});
  assert.equal(s.calls.length,5);
  assert.equal(ws.metaFor(another).peerStats,undefined);
});

test('WO-09 assistant context, local comparison and prompts have only the current aggregate',async t=>{
  const s=require('./fixture.cjs').monitorSite(),dir=ws.init(temp(t),'istudyway',await s.call('preview'));
  const assistant=require('../assistant.cjs'),core=require('../ui/assistant-core.js');
  assert.equal(assistant.context(ws.snapshot(dir)).peerStats,undefined);
  const fetchedAt=Date.now(),p=ws.mergePeerStats(null,await s.call('peerStats'),undefined,fetchedAt);
  p.summaries[2].name='周老师';
  p.summaries[0].groupAvg=98765;
  ws.update(dir,{peerStats:p});
  const question='和其他老师均分相比我有没有偏松/偏严？';
  assert.equal(core.local(question).action,'peerStats');
  const x=ws.snapshot(dir);
  assistant.checkPeerText(x,{question});
  for(const input of [{question:'周老师呢？'},{history:[{text:'林老师'}]},{sources:[{text:'13900001111'}]},{question:'private@example.com'}])
    assert.throws(()=>assistant.checkPeerText(x,input),/教师姓名或联系方式/);
  for(const include of [false,true]){
    const context=assistant.context(ws.snapshot(dir),include);
    assert.deepEqual(context.peerStats,{completedCount:8,totalCount:40,percent:20,groupAvg:8,sampleCount:2,myAvg:5,delta:-3,fetchedAt});
    const prompt=assistant.instructions({question,context});
    assert.doesNotMatch(prompt,/周老师|林老师|陈老师|teacherName|13900001111|private|markingBlockAttrId|98765/);
    assert.match(prompt,/"groupAvg":8/);
  }
});

test('WO-11 legacy single settings are read-only, including audit rules',()=>{
  const old={...cfg,merge:'single'};
  assert.throws(()=>ws.validateOptions(old),/双评/);
  assert.throws(()=>ws.validateOptions({...cfg,auditRule:old}),/双评/);
  const plan=advice.plan({...cfg,batch:5,chunk:2,lanes:1});
  assert.deepEqual([plan.size,plan.groups,plan.sessions,plan.waiting],[2,1,2,1]);
});

test('WO-11 45 external + 30 local + 142 ungraded, direct correction, recovery and a larger audit',async t=>{
  const s=await scriptedRatings(t,[],{batch:10,chunk:2,lanes:10,quantity:75,auditAtLimit:true,rate:100},site=>{
    site.config.synthetic=true;
    site.state.blockList[0].totalCount=217;
    for(let i=1;i<=45;i++)site.marks.push({fkPaperStudentId:'s'+i,markingTaskDistributeId:'d'+i,score:6});
  });
  await s.run('full');
  const before=ws.snapshot(s.dir),base=path.join(s.dir,'records',before.scope);
  assert.deepEqual([before.checked,before.count,before.total-before.count],[30,75,142]);
  const {job,settings}=ws.metaFor(s.dir);
  const change=paperId=>s.run('teacher',undefined,{paperId,score:8,phrase:'核定 10 → 8'});
  await assert.rejects(change(before.external[0].id),/本机正式记录/);
  s.config.disconnectOnChange=true;
  await assert.rejects(change(before.rows[0].id));
  assert.ok(ws.snapshot(s.dir).teacherPending);
  s.config.offline=false;
  ws.update(s.dir,{validated:false,job:{...job,answer:''},settings:{...settings,merge:'single'}});
  s.marks[3].score=5;
  await assert.rejects(s.run('verify'),/禁止重交/);
  s.marks[3].score=6;
  await s.run('verify');
  assert.equal(s.events.filter(e=>e==='saveRepeatResult').length,1);
  assert.equal(ws.snapshot(s.dir).rows[0].score,8);
  await assert.rejects(s.run('trial'),/选择双评规则/);
  ws.saveJob(s.dir,job,{...settings,quantity:76},true);
  await s.run('full');
  const after=ws.snapshot(s.dir);
  assert.deepEqual([after.audit.total,after.count,after.rows[0].score,after.rows[0].review.score],[76,76,8,8]);
  assert.ok(after.rows[0].teacher&&!after.rows[0].teacher.pending);
  assert.equal(ws.json(base+'-audit-partial-75.json').totalPool,75);
  assert.ok(s.marks.slice(0,45).every(m=>m.score===6));
  assert.ok(s.marks.slice(46).every(m=>m.score===10));
  assert.ok(s.activity.some(a=>a.deadline>Date.now()+300000));
});

test('WO-11 revision binds external marks and preserves legacy single evidence',async t=>{
  const s=await scriptedRatings(t,[],{quantity:3,auditAtLimit:true},site=>{
    site.marks.push({fkPaperStudentId:'s1',markingTaskDistributeId:'d1',score:7});
  });
  await s.run('full');
  const {job,settings,scope}=ws.snapshot(s.dir);
  const base=path.join(s.dir,'records',scope),records=ws.json(base+'.json');
  const b=records.find(r=>r.state==='已核对');
  b.mergeMode='single';
  for(const p of b.plan)p.score=9;
  for(const r of b.result)Object.assign(r,{score:9,b:null,a:{...r.a,total:9,points:[5,4]}});
  s.marks.slice(1).forEach(m=>m.score=9);
  const save=require('../../engine/records.cjs').save;
  save(base+'.json',records);
  await assert.rejects(s.run('full'),/重评/);
  ws.saveJob(s.dir,{...job,answer:job.answer+'。重新核对。'},settings,true);
  await s.run('revision');
  const state=ws.json(base+'-revision.json');
  assert.deepEqual([state.count,state.total],[3,5]);
  s.marks[0].score=6;
  await assert.rejects(s.run('revision'),/外部手批/);
  assert.ok(!s.events.includes('saveRepeatResult'));
  s.marks[0].score=7;
  await s.run('revision',undefined,undefined,({prompt})=>prompt.match(/「(应用 [^」]+)」/)[1]);
  assert.ok(ws.snapshot(s.dir).rows.every(r=>r.score===10&&r.result.b&&r.revisions[0].score===9&&r.revisions[0].result.b===null));
  assert.equal(s.marks[0].score,7);
});

test('WO-11 serialized platform lease and correction guards fail before a write',async()=>{
  const {timing}=require('../../engine/timing.cjs');
  const s=site(),target={question:'18',block:'18',maxScore:10,step:1};
  const call=(op,args)=>s.call(op,{target,owner:'fixture',...args});
  const {checksum}=await call('info');
  assert.match((await call('read',{n:2,timing:timing(1),checksum})).error,/限时/);
  assert.match((await call('read',{n:1,timing:{...timing(1),scoring:360},checksum})).error,/限时/);
  for(const n of [1,2]){
    const rules=timing(n);
    const snap=await call('read',{n,checksum,timing:rules});
    assert.ok(snap.time<=rules.lease&&snap.time>rules.lease-5);
    const plan=snap.rows.map(({id,fingerprint})=>({id,fingerprint,score:9}));
    s.config.clockOffset=rules.submit*1000;
    assert.match((await call('submit',{start:0,n,plan,lease:snap.lease,deadline:snap.expiresAt})).error,/超时/);
    await call('discard',{lease:snap.lease});
    s.config.clockOffset=0;
  }
  assert.equal(s.marks.length,0);
  s.marks.push({fkPaperStudentId:'s1',markingTaskDistributeId:'d1',score:8});
  const h=await call('history');
  const sha=require('../../engine/policy.cjs').hash(fs.readFileSync(path.join(__dirname,'../sample/P01.png')));
  const args={id:h.marks[0].id,count:1,total:5,checksum:h.checksum,old:8,score:7,confirmed:true,sha,shas:[sha]};
  assert.equal((await call('inspect',args)).score,8);
  for(const patch of [{count:2},{total:6},{checksum:'stale'},{old:4},{sha:'bad'},{shas:[sha,sha]}])
    assert.ok((await call('correct',{...args,...patch})).notSent);
  const request=s.http.request;
  s.http.request=async req=>({...await request(req),markingImageUrl:'annotation'});
  assert.match((await call('correct',args)).error,/批注/);
  assert.ok(!s.events.includes('saveRepeatResult'));
});

test('WO-14 verified direct correction survives 25% to 100% without regrading, submitting or claiming',async t=>{
  const s=await scriptedRatings(t,[],{limit:'all',rate:25});
  await s.run('full');
  const {scope,settings,job}=ws.snapshot(s.dir);
  const base=path.join(s.dir,'records',scope);
  const before=ws.json(base+'-audit.json');
  assert.equal(before.rows.length,2);
  const old=before.rows[0];
  await s.run('teacher',undefined,{paperId:old.id,score:2,phrase:'核定 10 → 2'});
  const formal=fs.readFileSync(base+'.json','utf8');
  const change=patch=>ws.saveJob(s.dir,job,{...settings,...patch},true);
  s.events.length=0;
  change({rate:10});
  await s.run('audit');
  assert.equal(ws.json(base+'-audit.json').reused,2);
  change({rate:100});
  await s.run('audit');
  const after=ws.json(base+'-audit.json'),row=after.rows.find(x=>x.id===old.id);
  assert.equal(after.reused,2);
  assert.equal(after.rows.length,5);
  assert.equal(after.batches.reduce((a,b)=>a+b.count,0),3);
  assert.equal(row.teacher.score,2);
  assert.equal(row.score,10);
  assert.deepEqual(row.graded,old.graded);
  assert.equal(ws.snapshot(s.dir).rows.find(x=>x.id===old.id).score,2);
  await s.run('audit');
  assert.deepEqual(ws.json(base+'-audit.json'),after);
  assert.equal(fs.readFileSync(base+'.json','utf8'),formal);
  assert.ok(!s.events.some(e=>['singleGet','singleSend','getManyContent','uploadManyResult','saveRepeatResult'].includes(e)));
});

test('WO-14 live effort validation follows the active route through worker, proposal and pilot resume',async t=>{
  const catalog=require('../../orchestrator/model-catalog.cjs');
  const file=path.join(temp(t),'model-catalog.json');
  const old=process.env.JW_MODEL_CATALOG;
  process.env.JW_MODEL_CATALOG=file;
  t.after(()=>{if(old===undefined)delete process.env.JW_MODEL_CATALOG;else process.env.JW_MODEL_CATALOG=old;});
  const model='新视觉模型',engine='codebuddy',effort='xhigh';
  catalog.writeCatalogCache(file,engine,[{name:model,cliId:'new-vision',efforts:['low','max',effort]}],'global');
  assert.throws(()=>ws.validateOptions({...cfg,model,effort}));
  const {models,modelCatalog}=ws.catalogPayload(file,'global');
  assert.deepEqual(advice.selection({},'engine',engine,models,modelCatalog),{engine,model,effort});
  assert.deepEqual(advice.efforts(engine,model,modelCatalog),['xhigh','max']);
  const proposal=require('../ui/assistant-core.js').proposal;
  assert.equal(proposal(cfg,{model,effort},models,false,modelCatalog).next.model,model);
  assert.throws(()=>proposal(cfg,{model,effort:'high'},models,false,modelCatalog));
  const s=await session(t),cli={profileId:'test',authMode:'qr',serviceRoute:'global'};
  const settings={...cfg,model,effort,limit:'until',quantity:2};
  ws.saveJob(s.dir,ws.metaFor(s.dir).job,settings,true);
  for(const mode of ['trial','full'])await s.run(mode,undefined,undefined,undefined,cli);
  const report=ws.snapshot(s.dir,'global').pilot;
  assert.equal(report.config.cliId,'new-vision');
  assert.equal(report.canResume,true);
  assert.equal(ws.snapshot(s.dir,'internal').pilot.canResume,false);
});

test('WO-14 catalog worker isolates API credentials, makes no prompt and emits no usage',async t=>{
  const s=await session(t),root=path.dirname(s.dir);
  fs.writeFileSync(s.fixture,`
    const assert=require('node:assert/strict');
    assert.equal(process.env.CODEBUDDY_API_KEY,'fixture-private');
    assert.equal(process.env.CODEBUDDY_BASE_URL,'https://gateway.test');
    assert.equal(process.env.CODEBUDDY_AUTH_TOKEN,undefined);
    assert.ok(!process.argv.includes('-p'));
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method}=JSON.parse(line);
      assert.equal(method,['initialize','session/new'][id-1]);
      const result=id===1?{}:{models:{availableModels:[{modelId:'hy4free',name:'Hy4',_meta:{credits:0}}]}};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });
  `);
  const proc=fork(path.join(__dirname,'../worker.cjs'),[],{cwd:root,execArgv:[],silent:true,timeout:10000,
    env:{...process.env,JW_CLI_ROOT:root,CODEBUDDY_AUTH_TOKEN:'ambient'}});
  const messages=[];
  proc.on('message',msg=>messages.push(msg));
  proc.send({type:'listModels',engine:'codebuddy',cli:{authMode:'api',profileId:'fixture',serviceRoute:'test-site',
    env:{CODEBUDDY_API_KEY:'fixture-private',CODEBUDDY_BASE_URL:'https://gateway.test'}}});
  const [code]=await require('node:events').once(proc,'close');
  assert.equal(code,0);
  assert.deepEqual(messages,[{type:'result',data:{ok:true,models:[{name:'Hy4 (免费)',cliId:'hy4free',efforts:['high'],credits:0}]}}]);
});

test('WO-15 independent audit, fresh pilot, mixed batches and a portable teacher ruling',async t=>{
  const s=await scriptedRatings(t,[],{quantity:2,auditAtLimit:true,rate:100});
  await s.run('full');
  const {rows,approval,scope,settings,job}=ws.snapshot(s.dir);
  const dir=path.join(s.dir,'records'),base=path.join(dir,scope);
  const old=ws.json(base+'.json').find(b=>b.state==='已核对');
  const next={...settings,engine:'doubao',model:'DeepSeek V4 Pro',effort:'max',limit:'all'};
  const updated={...job,answer:job.answer+' 允许另一种解法。'};
  ws.saveJob(s.dir,updated,next,false);
  const decision={paperId:rows[0].id,score:4,phrase:'核定 10 → 4'};
  await s.run('teacher',undefined,decision);
  ws.saveJob(s.dir,updated,next,true);
  const writes=s.events.filter(e=>e==='saveRepeatResult').length;
  await s.run('audit');
  const cross=ws.snapshot(s.dir);
  assert.deepEqual(cross.approval,approval);
  assert.equal(cross.lastService.engine,old.engine);
  const raw=ws.json(base+'-audit.json');
  assert.equal(cross.audit.model,next.model);
  assert.equal(cross.audit.engine,next.engine);
  assert.equal(raw.batches[0].count,1);
  assert.equal(cross.rows[0].review.status,'老师已定分');
  assert.ok(!cross.rows[0].review.graded);
  assert.equal(cross.rows[1].review.review.total,10);
  assert.deepEqual(cross.rows[1].review.origPoints,[5,5]);
  assert.ok(raw.cliId);
  assert.ok(fs.existsSync(path.join(dir,raw.policy+'-confirmed.json')));
  assert.equal(s.marks.length,2);
  await assert.rejects(s.run('full'),/完成试评/);
  await s.run('trial');
  await s.run('once');
  ws.saveJob(s.dir,updated,{...next,batch:1},true);
  assert.ok(ws.snapshot(s.dir).pilot.canResume);
  await s.run('full');
  const mixed=ws.snapshot(s.dir);
  assert.equal(mixed.count,5);
  assert.equal(mixed.rows[0].score,4);
  assert.deepEqual(mixed.rows.map(r=>r.model),[cfg.model,cfg.model,next.model,next.model,next.model]);
  assert.notEqual(mixed.rows[1].jobHash,mixed.rows[2].jobHash);
  assert.equal(mixed.rows[1].policy,old.policy);
  assert.equal(ws.json(base+'-audit-partial-2.json').policy,raw.policy);
  assert.equal(mixed.rows[0].review.teacher.score,4);
  assert.equal(s.events.filter(e=>e==='saveRepeatResult').length,writes);
  const csv=ws.csv(s.dir);
  for(const value of [cfg.model,next.model,'已核定'])assert.ok(csv.includes(value));
  const {exportJob,importJob}=require('../archive.cjs');
  const dest=path.join(temp(t),'mixed.autograde.zip');
  exportJob(s.dir,dest);
  const copy=importJob(dest,temp(t)).dir;
  assert.equal(ws.csv(copy),csv);
  assert.deepEqual(ws.snapshot(copy).audit,mixed.audit);
  assert.equal(ws.snapshot(copy).needsVerification,true);
  assert.throws(()=>ws.checkTask(copy,'full'),/核对提交/);
  const out=await s.run('revision');
  assert.match(out,/跳过 1 份/);
  assert.match(out,/独立回评 1 \/ 1/);
  const revised=ws.snapshot(s.dir);
  assert.equal(revised.audit,null);
  assert.deepEqual(revised.rows[0].teacher,cross.rows[0].teacher);
  assert.equal(revised.rows[0].model,cfg.model);
  assert.equal(revised.rows[1].model,next.model);
  assert.equal(revised.rows[1].revisions[0].model,cfg.model);
  assert.equal(s.events.filter(e=>e==='saveRepeatResult').length,writes);
});

test('WO-15 only teacher decisions left, pending records, interrupted changes and read-only copies',async t=>{
  const s=await scriptedRatings(t,[],{quantity:1,rate:100,auditAtLimit:true});
  await s.run('full');
  const {scope,rows,settings,job}=ws.snapshot(s.dir);
  const base=path.join(s.dir,'records',scope);
  const change={paperId:rows[0].id,score:6,phrase:'核定 10 → 6'};
  await s.run('teacher',undefined,change);
  ws.saveJob(s.dir,{...job,notes:'修改细则说明'},{...settings,effort:'max'},true);
  const ledger=ws.json(base+'.json');
  s.events.length=0;
  assert.match(await s.run('revision'),/无需重评/);
  assert.match(await s.run('recalculate',undefined,{merge:'low'},assert.fail),/无需重评/);
  assert.deepEqual(ws.json(base+'.json'),ledger);
  for(const key of ['question','block','maxScore'])
    assert.throws(()=>ws.saveJob(s.dir,{...job,[key]:key==='maxScore'?11:'19'},settings,true),/不能改变/);
  const save=require('../../engine/records.cjs').save;
  const blocked=async pattern=>{
    for(const mode of ['trial','once','full','audit','revision','recalculate','teacher'])
      await assert.rejects(s.run(mode,undefined,mode==='recalculate'?{merge:'low'}:mode==='teacher'?change:undefined),pattern);
  };
  save(base+'.json',[...ledger,{state:'已发起待核',start:1,plan:[{id:'pending',score:8}]}]);
  await blocked(/待核对/);
  const receipt=structuredClone(ledger);
  receipt.find(b=>b.state==='已核对').plan[0].teacher.pending=true;
  save(base+'.json',receipt);
  for(const mode of ['trial','once','full','audit','revision','recalculate'])
    await assert.rejects(s.run(mode),/待核对/);
  save(base+'.json',ledger);
  save(base+'-revision.json',{items:[],policy:'not-current'});
  await blocked(/重评/);
  fs.unlinkSync(base+'-revision.json');
  ws.update(s.dir,{readOnly:true});
  await blocked(/只读/);
  assert.ok(!s.events.some(e=>['singleGet','singleSend','getManyContent','uploadManyResult','saveRepeatResult'].includes(e)));
});
