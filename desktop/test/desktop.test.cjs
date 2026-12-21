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
  const run=(mode,ack,proposal,answer)=>new Promise((resolve,reject)=>{
    activity.length=0;
    const child=fork(path.join(__dirname,'../worker.cjs'),[],{cwd:dir,execArgv,env:{...process.env,JW_CLI_ROOT:root},silent:true,timeout:18000});
    let out='',result;
    child.on('error',reject);
    for(const stream of [child.stdout,child.stderr])stream.on('data',buf=>{out+=buf;});
    child.on('message',async msg=>{
      if(msg.type==='activity')activity.push(msg.data);
      if(msg.type==='result')result=msg.data;
      if(msg.type==='question')child.send({type:'reply',id:msg.data.id,value:answer?.(msg.data)||''});
      if(msg.type==='page'){
        const {id,op,arg}=msg.data;
        const value=await s.call(op,arg);
        if(child.connected)child.send({type:'reply',id,value});
      }
    });
    child.on('close',()=>result?.ok?resolve(out):reject(Error((result?.error||'worker stopped')+'\n'+out.slice(-950))));
    const m=ws.metaFor(dir);
    child.send({type:'start',data:{dir,mode,proposal,ack:ack??identity({job:m.job,cfg:m.settings,mode,proposal})}});
  });
  return {...s,preview,dir,run,activity,fixture};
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
  assert.equal(ws.snapshot(s.dir).checked,3);
  assert.equal(ws.snapshot(s.dir).count,3);
  s.marks[0].score=8;
  await assert.rejects(s.run('once'),/已有成绩变动/);
  assert.equal(s.marks.length,3);
});


test('A lane expiring before the batch deadline retries the original stop point without duplicate submission', async t=>{
  const preload=path.join(temp(t),'slow-lane.cjs');
  fs.writeFileSync(preload,`
    const cli=require(${JSON.stringify(require.resolve('../../orchestrator/cli-runner.cjs'))});
    const real=cli.runCliLane;
    let remaining=4;
    cli.runCliLane=async(...args)=>{
      const req=require('node:fs').readFileSync(args[1]+'/request.json','utf8');
      if(!JSON.parse(req).trial && JSON.parse(req).role==='A' && args[3].length && remaining-- > 0){
        return {rc:-1,timedOut:true,errors:['timeout after 85s']};
      }
      return real(...args);
    };
  `);
  const s=await session(t,['--require',preload]);
  ws.saveJob(s.dir,ws.metaFor(s.dir).job,{...cfg,limit:'until',quantity:2,auditAtLimit:true},true);
  // A failure during formal marking can retry the identical batch once.
  // Keep the same fixture, with the latency injection off for the trial.
  await s.run('trial');
  const output=await s.run('full');
  assert.match(output,/核对进度并重试（1\/1）/);
  assert.equal(s.events.filter(x=>x==='getManyContent').length,3);
  assert.equal(s.events.filter(x=>x==='uploadManyResult').length,1);
  assert.equal(ws.snapshot(s.dir).checked,2);
  assert.equal(s.marks.length,2);
  assert.ok(ws.snapshot(s.dir).audit.rows.length>0);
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
  for(const [engine,list] of Object.entries(ws.models)){
    const next=advice.selection({},'engine',engine,ws.models);
    assert.equal(next.effort,'high');
    assert.equal(next.model,advice.recommended);
    for(const model of list){
      assert.ok(advice.modelNotes[model]&&pages.includes(model));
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
test('Only confirmed scores can be recalculated, not changed models, unverified batches, teacher decisions or external edits',async t=>{
  const s=await session(t);
  disagree(s);
  const job=ws.metaFor(s.dir).job;
  ws.saveJob(s.dir,job,{...cfg,limit:'until',quantity:2,auditAtLimit:true},true);
  await s.run('trial');
  await s.run('full');
  const revise=()=>s.run('recalculate',undefined,{merge:'low'},approveChange);
  const info=ws.snapshot(s.dir);
  ws.saveJob(s.dir,job,{...cfg,effort:'max'},true);
  await assert.rejects(revise(),/只能调整给分规则/);
  ws.saveJob(s.dir,job,cfg,true);
  s.marks[0].score=8;
  await assert.rejects(revise(),/平台分数/);
  s.marks[0].score=10;
  const f=path.join(s.dir,'records',info.scope+'-audit.json');
  const audit=ws.json(f);
  audit.rows[0].teacher={score:10};fs.writeFileSync(f,JSON.stringify(audit));
  await assert.rejects(revise(),/老师定分/);
  assert.ok(!s.events.includes('saveRepeatResult'));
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
  ws.saveJob(s.dir,job,{...different,rate:1},true);
  await s.run('audit');
  assert.equal(read().rows.length,1);assert.equal(read().reused,1);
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
test('Audit rate uses whole percentages, and must-check papers still count',()=>{
  for(const rate of [0,25.5,101])assert.throws(()=>ws.validateOptions({...cfg,rate}),/抽查比例/);
  assert.throws(()=>ws.validateOptions({...cfg,auditRule:{merge:'low'}}),/抽查给分/);
  const {choose}=require('../../engine/audit.cjs');
  const pool=Array.from({length:100},(_,i)=>({id:String(i),score:7}));
  assert.equal(choose(pool,'test',10,.07).sample.length,7);
  pool[0].thirdRated=true;pool[1].sentinelFlag=true;pool[2].score=0;
  assert.equal(choose(pool,'test',10,.01).sample.length,3);
});
