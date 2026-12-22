'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {once,EventEmitter}=require('node:events');
const childProcess=require('node:child_process');
const {createController}=require('../controller.cjs');
const {rubric}=require('../demo.cjs');
const {samplePdf}=require('./pdf-fixture.cjs');
const {zipSync,strToU8}=require('fflate');

// Under the macOS test sandbox, carry the same HTTP stream over a child pipe.
let pipe=false;
test.before(async()=>{
  const probe=http.createServer();
  try{probe.listen(0,'127.0.0.1');await once(probe,'listening');probe.close();}
  catch(e){
    if(e.code!=='EPERM')throw e;
    pipe=true;
    let server;
    test.mock.method(http.Server.prototype,'listen',function(port,host){
      assert.equal(host,'127.0.0.1');assert.equal(port,0);
      server=this;this.address=()=>({port:32007});
      process.nextTick(()=>this.emit('listening'));return this;
    });
    const spawn=childProcess.spawn;
    test.mock.method(childProcess,'spawn',(exe,args,opts)=>{
      if(!args.includes('--acp'))return spawn(exe,args,opts);
      const proc=spawn(exe,args,{...opts,stdio:['pipe','pipe','pipe','pipe']});
      server.emit('connection',proc.stdio[3]);
      return proc;
    });
  }
});
const pipeFetch=`
const http=require('node:http');
const agent=new http.Agent({keepAlive:true,maxSockets:1});
agent.createConnection=()=>new (require('node:net').Socket)({fd:3,readable:true,writable:true});
global.fetch=(url,{headers,body})=>new Promise((resolve,reject)=>{
  http.request(url,{method:'POST',agent,headers},res=>{
    let data='';
    res.setEncoding('utf8').on('data',part=>data+=part).on('end',()=>resolve({
      status:res.statusCode,ok:res.statusCode<300,text:async()=>data
    }));
  }).on('error',reject).end(body);
});`;
function mockCli(){
  const assert=require('node:assert/strict'),fs=require('node:fs');
  if(!process.argv.includes('--acp')){
    if(process.argv.includes('--version'))return console.log('offline');
    const request=fs.existsSync('request.json')?JSON.parse(fs.readFileSync('request.json')):null;
    const send=data=>console.log(JSON.stringify(data));
    const items=fs.readdirSync('.').filter(f=>/^0[1-4]\.png$/.test(f)).map((file,i)=>({file,digits:['739','482','615','904'][i]}));
    for(const image of request?.images||items){
      for(const file of image.files||[image.file]){
        fs.readFileSync(file);
        send({type:'assistant',message:{content:[{type:'tool_use',id:file,name:'ViewImage',input:{image_path:file}}]}});
        send({type:'user',message:{content:[{type:'tool_result',tool_use_id:file,is_error:false}]}});
      }
    }
    const result=!request?{digits:'739',items}:request.operation==='probe'?{vision:true}:
      {papers:request.images.map(({id})=>({id,total:10,points:[5,5],note:'离线评分',status:'OK'}))};
    return send({type:'result',session_id:require('node:crypto').randomUUID(),result:JSON.stringify(result)});
  }
  const lines=input=>require('node:readline').createInterface({input});
  const cb=process.argv.includes('--strict-mcp-config');
  const send=data=>console.log(JSON.stringify({jsonrpc:'2.0',...data}));
  const update=update=>send({method:'session/update',params:{sessionId:'abc',update}});
  let mcp,count=0,bridge,allowed,seq=0;
  const pending=new Map();
  async function rpc(method,params){
    const id=++seq,body=JSON.stringify({jsonrpc:'2.0',id,method,params});
    if(!cb)return new Promise(resolve=>{pending.set(id,resolve);bridge.stdin.write(body+'\n');});
    const headers=Object.fromEntries(mcp.headers.map(h=>[h.name,h.value]));
    const r=await fetch(mcp.url,{method:'POST',headers,body});
    assert.equal(r.status,200);return JSON.parse(await r.text()).result;
  }
  lines(process.stdin).on('line',async line=>{
    const {method,id,params,result}=JSON.parse(line);
    try{
      if(!method){allowed(result.outcome);return;}
      if(method==='initialize'){
        assert.equal(params.protocolVersion,1);
        assert.equal(params.clientInfo.name,'grade-exams');assert.ok(params.clientInfo.version);
        assert.ok(process.argv.includes('--model')&&process.argv.includes('--effort'));
        return send({id,result:{protocolVersion:1,agentCapabilities:{mcpCapabilities:cb?{http:true}:{},promptCapabilities:cb?{image:true}:{}}}});
      }
      if(method==='session/new'){
        [mcp]=params.mcpServers;
        assert.equal(mcp.name,'autograding');
        assert.equal(fs.realpathSync(params.cwd),process.cwd());
        if(cb){
          assert.ok(process.argv.includes('ViewImage,Read'));
          assert.equal(mcp.type,'http');assert.match(mcp.url,/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
          assert.equal((await fetch(mcp.url,{method:'POST',body:'{}'})).status,401);
        }else{
          assert.ok(process.argv.includes('bypass_permissions'));
          assert.ok(mcp.args[0].endsWith('mcp-stdio-bridge.cjs'));
          const env=Object.fromEntries(mcp.env.map(x=>[x.name,x.value]));
          const shim=process.env.PIPE_SHIM;
          bridge=require('node:child_process').spawn(mcp.command,[...shim?['--require',shim]:[],...mcp.args],
            {env:{...process.env,...env},stdio:['pipe','pipe','inherit',...shim?[3]:[]]});
          lines(bridge.stdout).on('line',line=>{const r=JSON.parse(line);pending.get(r.id)(r.result);pending.delete(r.id);});
        }
        assert.ok((await rpc('initialize',{protocolVersion:'2025-03-26'})).capabilities.tools);
        const {tools}=await rpc('tools/list');
        assert.equal(tools.length,18);
        return send({id,result:{sessionId:'abc'}});
      }
      if(method!=='session/prompt')return;
      assert.equal(params.sessionId,'abc');
      const text=params.prompt[0].text;
      assert.equal(text.includes('阅卷总指挥'),++count===1);
      if(text.includes('看附件')){
        assert.equal(params.prompt.some(x=>x.type==='image'),cb);
        assert.ok(text.includes('答案正文')&&text.includes('第 2 页'));
        assert.ok(fs.existsSync(text.match(/作答.png：([^\n]+)/)[1]));
      }
      for(const [title,expected] of [['mcp__autograding__list_jobs','selected'],['Read','selected'],['Shell','cancelled']]){
        const wait=new Promise(resolve=>{allowed=resolve;});
        send({id:100,method:'session/request_permission',params:{toolCall:{title},options:[{optionId:'yes',kind:'allow_once'}]}});
        assert.equal((await wait).outcome,expected);
      }
      update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'核对'}});
      if(text.includes('等待取消'))return;
      if(text.includes('异常退出'))return process.exit(1);
      const command=JSON.parse(text.split('命令：').at(-1).split('\n')[0]);
      update({sessionUpdate:'tool_call',toolCallId:'step',title:command.name,rawInput:command.arguments});
      const response=await rpc('tools/call',command);
      update({sessionUpdate:'tool_call_update',toolCallId:'step',status:response.isError?'failed':'completed'});
      for(const text of [count+'/',response.content[0].text])update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
      send({id,result:{stopReason:'end_turn',usage:{inputTokens:3,outputTokens:4}}});
    }catch(e){send({id,error:{message:e.message}});}
  });
}
async function fixture(t,engine='codebuddy'){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'wo18-'));
  if(pipe)t.diagnostic('TCP listen denied. Using HTTP over child process pipes.');
  const winDoubao=engine==='doubao'&&process.platform==='win32';
  const bin=path.join(home,engine==='codebuddy'?'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy':winDoubao?'doubao/doubao.cjs':'doubao/doubao');
  fs.mkdirSync(path.dirname(bin),{recursive:true});
  const shim=path.join(home,'fetch.cjs');fs.writeFileSync(shim,pipeFetch);
  fs.writeFileSync(bin,(winDoubao?'':'#!/usr/bin/env node\n')+(pipe?'process.env.PIPE_SHIM='+JSON.stringify(shim)+';require(process.env.PIPE_SHIM);':'')+
    '('+mockCli.toString()+')();',{mode:0o700});
  if(winDoubao)fs.writeFileSync(path.join(home,'doubao/doubao.cmd'),`@"${process.execPath}" "${bin}" %*\r\n`);
  const bus=new EventEmitter(),events=[];
  const site=require('./fixture.cjs').monitorSite();
  const cloud={state:()=>({connected:true,profileId:'demo'}),page:site.call,updateProgress(){},remember(){},hide(){},
    lock:async()=>({profileId:'demo',page:site.call})};
  const ctrl=createController({paths:{runtimeDir:home,userData:home,temp:home,nodeBin:process.execPath},
    cloud,power:{start(){},stop(){}},ui:{platform:engine==='codebuddy'?'android':process.platform,
      send(type,data){events.push({type,data});bus.emit(type,data);}}});
  t.after(()=>{ctrl.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:3});});
  const {call}=ctrl;
  const model=(await call('init')).modelCatalog[engine].models[0];
  await call('brainConfig',{engine,model:model.name,effort:model.efforts[0]});
  const wait=type=>new Promise((resolve,reject)=>{
    function on(e){
      if(e.type!==type&&e.type!=='error')return;
      bus.off('brain',on);
      if(e.type==='error')reject(Error(e.message));else resolve(e);
    }
    bus.on('brain',on);
  });
  async function ask(id,name,args={},extra={}){
    const start=events.length,done=wait('done');
    await call('brainSend',{id,message:'命令：'+JSON.stringify({name,arguments:args}),...extra});
    await done;
    const stream=events.slice(start).filter(e=>e.type==='brain').map(e=>e.data);
    const chunks=stream.filter(e=>e.type==='chunk');
    assert.equal(stream.at(-1).type,'done');
    assert.equal(stream.find(e=>e.type==='tool').name,name);
    return {count:chunks[0].text,result:chunks[1].text,failed:stream.some(e=>e.status==='failed')};
  }
  return {home,events,call,wait,ask,bus,site,model};
}

test('WO-18 CodeBuddy HTTP MCP discovers tools, validates rubrics and persists settings and events',{timeout:15000},async t=>{
  const {ask,call,events}=await fixture(t);
  const {id}=await call('create',{kind:'local'});
  const {source,...job}=rubric;
  const invalid=await ask(id,'update_rubric',{...job,maxScore:12});
  assert.ok(invalid.failed);assert.match(invalid.result,/满分/);
  const saved=await ask(id,'update_rubric',job);
  assert.equal(JSON.parse(saved.result).validated,true);
  const updated=await ask(id,'update_settings',{engine:'codebuddy',batch:3,lanes:6,auditRate:12,auditRule:{merge:'low'},auditAtLimit:true});
  const {settings}=JSON.parse(updated.result);
  assert.ok(settings.model&&settings.effort);
  assert.equal(settings.auditRule.merge,'low');
  const detail=await ask(id,'get_job_detail');
  assert.equal(detail.count,'4/');
  assert.deepEqual(JSON.parse(detail.result).job,rubric);
  assert.equal((await call('get',{id})).settings.rate,12);
  assert.equal(events.filter(e=>e.type==='jobUpdated').length,2);
  assert.equal(events.filter(e=>e.data?.type==='confirm').length,0);
  assert.equal((await call('accounts',{id})).usage.codebuddy.qr.job.tokens,28);
});
test('WO-18 confirmation rejection, approval, automatic teacher score, paper query and original images',{timeout:40000},async t=>{
  const {call,ask,events,bus,wait,site,model}=await fixture(t);
  const {id}=JSON.parse((await ask(null,'capture_cloud_paper')).result);
  const peer=await ask(id,'get_peer_stats');
  assert.ok(JSON.parse(peer.result).summary.groupAvg);
  assert.doesNotMatch(peer.result,/老师|teacherName|13900001111/);
  const {prompt,answer,criteria}=rubric;
  assert.ok(!(await ask(id,'update_rubric',{prompt,answer,criteria})).failed);
  const config={batch:2,chunk:2,engine:'codebuddy',model:model.cliId,effort:model.efforts[0],rounding:'down'};
  assert.ok(!(await ask(id,'update_settings',config)).failed);
  const check=JSON.parse((await ask(id,'run_probe_concurrency',{mode:'check'})).result);
  assert.ok(check.ok&&check.check.elapsed>=0,JSON.stringify(check));
  const {probe}=JSON.parse((await ask(id,'run_probe_concurrency',{mode:'probe'})).result);
  assert.equal(probe.max_safe_concurrency,2);assert.equal(probe.recommended_batch_size,2);
  const trial=once(bus,'finished');
  assert.ok(!(await ask(id,'start_job_mode',{mode:'trial'})).failed);
  const [report]=await trial;assert.ok(report.ok,JSON.stringify(report));
  assert.equal(site.marks.length,0);
  assert.equal(events.filter(e=>e.data?.type==='confirm').length,0);
  for(const approved of [false,true]){
    const pending=wait('confirm'),finished=approved&&once(bus,'finished');
    const result=ask(id,'start_job_mode',{mode:'once'});
    const card=await pending;
    assert.equal((await call('brainState')).confirmations.length,1);
    assert.ok(!events.some(e=>e.type==='started'&&e.data.mode==='once'));
    await call('brainConfirm',{confirmId:card.confirmId,approved});
    assert.equal((await result).failed,!approved);
    if(approved)assert.ok((await finished)[0].ok);
  }
  const {rows}=JSON.parse((await ask(id,'query_papers',{group:'formal',minScore:5})).result);
  assert.ok(rows[0].result.a.note&&rows[0].pages===1);
  const paperId=rows[0].paperId;
  const {paths}=JSON.parse((await ask(id,'get_paper_image_paths',{paperId})).result);
  assert.ok(path.isAbsolute(paths[0])&&fs.existsSync(paths[0]));
  const confirm=wait('confirm');
  const denied=ask(id,'set_teacher_score',{paperId,score:9});
  const card=await confirm;
  assert.match(card.detail,/10 → 9/);
  await call('brainConfirm',{confirmId:card.confirmId,approved:false});
  assert.ok((await denied).failed);assert.equal(site.marks[0].score,10);
  await call('brainConfig',{autoApprove:true});
  const done=once(bus,'finished');
  assert.equal((await ask(id,'set_teacher_score',{paperId,score:9})).failed,false);
  assert.ok((await done)[0].ok);
  assert.equal((await call('get',{id})).rows[0].score,9);
  assert.equal(site.marks[0].score,9);
  const recalc=once(bus,'finished');
  assert.ok(!(await ask(id,'start_job_mode',{mode:'recalculate',proposal:{merge:'high'}})).failed);
  const [summary]=await recalc;
  assert.ok(summary.ok,JSON.stringify(summary));
  const saved=await call('get',{id});
  assert.equal(saved.settings.merge,'high');
  assert.equal(saved.settings.rounding,'down');
  assert.equal(saved.rows[0].score,9);
  assert.equal(events.filter(e=>e.data?.type==='confirm').length,3);
  await call('brainReset');assert.ok(!fs.existsSync(paths[0]));
});
test('WO-18 cancelling while awaiting cloud approval invalidates the card without starting a worker',{timeout:10000},async t=>{
  const {ask,call,wait,events,site}=await fixture(t);
  const {id}=JSON.parse((await ask(null,'capture_cloud_paper')).result);
  const pending=wait('confirm');
  await call('brainSend',{id,message:'命令：'+JSON.stringify({name:'start_job_mode',arguments:{mode:'full'}})});
  const {confirmId}=await pending;
  await call('brainCancel');
  assert.deepEqual((await call('brainState')).confirmations,[]);
  await assert.rejects(call('brainConfirm',{confirmId,approved:true}),/已结束/);
  assert.equal(events.some(e=>e.type==='started'),false);
  assert.equal(site.marks.length,0);
});
for(const engine of ['codebuddy','doubao'])test('WO-18 '+engine+' ACP attachments, persistent session, tool stream, cancellation and cleanup',{timeout:15000},async t=>{
  const {ask,call,home,events,wait}=await fixture(t,engine);
  const doc=zipSync({'word/document.xml':strToU8('<w:document xmlns:w="urn:w"><w:t>答案正文</w:t></w:document>')});
  const attachments=[];
  for(const [name,base64] of [['作答.png',fs.readFileSync(path.join(__dirname,'../sample/P01.png'),'base64')],
    ['试题.pdf',samplePdf()],['答案.docx',Buffer.from(doc).toString('base64')]]){
    attachments.push((await call('brainUpload',{name,base64})).fileId);
  }
  const first=await ask(null,'list_jobs',{note:'看附件'},{attachments});
  assert.equal(first.result,'[]');
  assert.equal((await ask(null,'get_app_state')).count,'2/');
  assert.equal(events.filter(e=>e.data?.status==='completed').length,2);
  const thought=wait('thought');
  await call('brainSend',{message:'等待取消'});await thought;
  await call('brainCancel');
  assert.equal(events.at(-1).data.cancelled,true);
  assert.equal((await call('brainState')).connected,false);
  await call('brainReset');
  assert.ok(!fs.readdirSync(home).some(n=>n.startsWith('grade-brain-')));
});

test('WO-18 ACP exit releases the session and the next prompt can restart',{timeout:10000},async t=>{
  const {call,ask,wait}=await fixture(t);
  const error=wait('error');
  await call('brainSend',{message:'异常退出'});
  await assert.rejects(error,/连接中断/);
  assert.equal((await call('brainState')).busy,false);
  assert.equal((await ask(null,'list_jobs')).count,'1/');
});
