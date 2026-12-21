'use strict';
// Offline site and CLI fixtures. No requests, user profile or student data.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const {identity}=require('../../engine/policy.cjs');
const {onPaper,allowed}=require('../../engine/platform.cjs');
const {rubric}=require('../demo.cjs');
const ws=require('../workspace.cjs');

function site(){
  const location=new URL('https://www.istudyway.com.cn/zhihuiyun/readoverhomework/index.html#/');
  const marks=[],events=[];
  const question={name:'18',score:10,paperTestId:'q'};
  const owner={fkMarkingBlockId:'block',fkPaperId:'paper',fkMarkingTeacherId:'teacher',fkMarkingBlockAttrId:'attr',fkSchoolId:'school',type:1};
  const state={examName:'测试学期',blockListAct:0,questionVos:[question],markingMode:1,
    blockList:[{blockName:'18',totalCount:5,markingBlockId:'block',fkPaperId:'paper'}],upMarkingResultJson:owner};
  const prefix='/testpaper-customer-3.0/';
  const rdurl={
    hasReadList:prefix+'tpMarking/findCompletedTaskList',
    singleGet:prefix+'tpMarking/getMarkingContent',
    singleSend:prefix+'tpMarking/uploadMarkingResult',
    getManyContent:prefix+'tpBatchMarking/getBatchMarkingContent',
    uploadManyResult:prefix+'tpBatchMarking/uploadMarkingResult',
    removeMarkingTask:prefix+'tpBatchMarking/removeMarkingTask'
  };
  const methods={
    getMarkingCont(){},
    getManyContent(){return this.http.request({url:rdurl.getManyContent,data:{...owner,batchMarkinNumber:this.multiPersonNum}})},
    uploadMarkingResult(data){return this.http.request({url:rdurl.uploadManyResult,data})},
    suresubmitResult(){
      this.uploadMarkingResult(this.multiPersonList.map(({content,score})=>({...owner,...content,blockScore:score,
        markingPaperRecordVoList:[{score,fkPaperStudentAnswerId:content.answerList[0].paperStudentAnswerId}]})));
    }
  };
  const config={loseReceipt:false};
  const answer=n=>({content:{markingTaskDistributeId:'d'+n,fkPaperStudentId:'s'+n,answerList:[{paperStudentAnswerId:'a'+n,paperTestId:'q'}],
    answerFiles:['https://www.istudyway.com.cn/P0'+n+'.png']}});
  const http={request:async({url,data})=>{
    const op=Object.keys(rdurl).find(k=>rdurl[k]===url);
    events.push(op);
    if(op==='hasReadList')return {list:structuredClone(marks)};
    if(op==='removeMarkingTask')return {success:1};
    if(op==='singleGet')return {success:1,data:answer(marks.length+1)};
    if(op==='getManyContent')return {success:1,data:Array.from({length:data.batchMarkinNumber},(_,i)=>answer(marks.length+i+1))};
    if(op==='singleSend'||op==='uploadManyResult'){
      const payload=Array.isArray(data)?data:[data];
      for(const row of payload)marks.push({fkPaperStudentId:row.fkPaperStudentId,score:row.blockScore});
      if(config.loseReceipt)throw Error('synthetic connection loss');
      return {success:1,completedCount:marks.length};
    }
    throw Error('unhandled operation');
  }};
  const v={$options:{methods},$data:state,http,ajaxUrl:{rdurl}};
  class Image{naturalWidth=1150;naturalHeight=670;async decode(){}}
  const document={
    hasFocus:()=>true,visibilityState:'visible',querySelectorAll:()=>[{__vue__:v}],
    createElement:()=>{
      let png;
      return {getContext:()=>({drawImage:im=>{
        const name=path.basename(new URL(im.src).pathname);
        if(!/^P0[1-5]\.png$/.test(name))throw Error('fixture image missing');
        png=fs.readFileSync(path.join(__dirname,'../sample',name)).toString('base64');
      }}),toDataURL:()=>'data:image/png;base64,'+png};
    }
  };
  const call=vm.runInNewContext('('+onPaper.toString()+')',{crypto:require('node:crypto').webcrypto,URL,TextEncoder,document,Image,location});
  return {call,marks,events,owner,state,config,location};
}
function temp(t){
  const root=path.join(__dirname,'../build/.qa');fs.mkdirSync(root,{recursive:true});
  const dir=fs.mkdtempSync(path.join(root,'spec-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const cfg={...ws.defaults,batch:2,chunk:2,engine:'codebuddy',model:'DeepSeek V4.1 Flash',effort:'high',lanes:2};
async function session(t){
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
  const run=(mode,ack)=>new Promise((resolve,reject)=>{
    const child=fork(path.join(__dirname,'../worker.cjs'),[],{cwd:dir,execArgv:[],env:{...process.env,JW_CLI_ROOT:root},silent:true,timeout:18000});
    let out='',result;
    child.on('error',reject);
    for(const stream of [child.stdout,child.stderr])stream.on('data',buf=>{out+=buf;});
    child.on('message',async msg=>{
      if(msg.type==='result')result=msg.data;
      if(msg.type==='page'){
        const {id,op,arg}=msg.data;
        const value=await s.call(op,arg);
        if(child.connected)child.send({type:'reply',id,value});
      }
    });
    child.on('close',()=>result?.ok?resolve(out):reject(Error((result?.error||'worker stopped')+'\n'+out.slice(-950))));
    const m=ws.metaFor(dir);
    child.send({type:'start',data:{dir,mode,ack:ack??identity({job:m.job,cfg:m.settings,mode})}});
  });
  return {...s,preview,dir,run};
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
  assert.equal(s.marks.length,0);
  assert.ok(!s.events.includes('uploadManyResult'));
  assert.equal(ws.snapshot(s.dir).trials.length,2);
  s.config.loseReceipt=true;
  await s.run('once');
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
  await s.run('once');
  assert.equal(s.events.filter(e=>e==='singleSend').length,1);
  assert.equal(ws.snapshot(s.dir).checked,3);
  assert.equal(ws.snapshot(s.dir).count,3);
  s.marks[0].score=8;
  await assert.rejects(s.run('once'),/已有成绩变动/);
  assert.equal(s.marks.length,3);
});


test('Continuous marking honors the stop point, then handles a one-paper tail and performs the audit', async t=>{
  const s=await session(t);
  const job=ws.metaFor(s.dir).job;
  ws.saveJob(s.dir,job,{...cfg,limit:'leave',quantity:1},true);
  await s.run('full');
  assert.equal(s.marks.length,4);
  assert.equal(ws.snapshot(s.dir).checked,4);
  assert.equal(ws.snapshot(s.dir).audit,null);
  ws.saveJob(s.dir,job,cfg,true);
  await s.run('full');
  assert.equal(s.marks.length,5);
  assert.equal(ws.snapshot(s.dir).checked,5);
  assert.equal(new Set(s.marks.map(x=>x.fkPaperStudentId)).size,5);
  assert.ok(ws.snapshot(s.dir).audit.rows.length>0);
  assert.equal(s.events.filter(e=>e==='singleSend').length,1);
  assert.equal(s.events.filter(e=>e==='uploadManyResult').length,2);
  assert.equal(ws.snapshot(s.dir).issueCount,0);
});
