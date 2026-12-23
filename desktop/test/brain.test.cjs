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
        return send({id,result:{protocolVersion:1,agentCapabilities:{mcpCapabilities:cb?{http:true}:{},promptCapabilities:cb?{image:true}:{}}}});
      }
      if(method==='session/new'){
        if(!params.mcpServers?.length){
          const model=process.env.CODEBUDDY_API_KEY?{modelId:'deepseek-v4.1-flash',efforts:['high','max']}:{modelId:'offline',name:'离线模型'};
          return send({id,result:{models:{availableModels:[model]}}});
        }
        assert.ok(process.argv.includes('--model')&&process.argv.includes('--effort'));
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
        assert.equal(tools.length,29);
        assert.equal(new Set(tools.map(t=>t.name)).size,29);
        return send({id,result:{sessionId:'abc'}});
      }
      if(method!=='session/prompt')return;
      assert.equal(params.sessionId,'abc');
      const text=params.prompt[0].text;
      fs.writeFileSync('../last-prompt.txt',text);
      assert.equal(text.includes('阅卷总指挥'),++count===1);
      if(text.includes('看附件')){
        assert.equal(params.prompt.some(x=>x.type==='image'),cb);
        if(!cb)assert.match(text,/先用.*读图工具/);
        assert.ok(text.includes('答案正文')&&text.includes('第 2 页'));
        assert.ok(fs.existsSync(text.match(/作答.png：([^\n]+)/)[1]));
      }
      const permissions=[['mcp__autograding__list_jobs','selected'],['Read','selected'],['ViewImage','selected'],['Shell','cancelled']];
      if(text.includes('测试授权'))for(const t of (await rpc('tools/list')).tools)permissions.push(['autograding.'+t.name,'selected']);
      for(const [title,expected] of permissions){
        const wait=new Promise(resolve=>{allowed=resolve;});
        send({id:100,method:'session/request_permission',params:{toolCall:{title},options:[{optionId:'yes',kind:'allow_once'}]}});
        assert.equal((await wait).outcome,expected);
      }
      update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'核对'}});
      if(text.endsWith('等待取消'))return;
      if(text.endsWith('异常退出')){
        for(let i=0;i<13;i++)console.error('日志行 '+i);
        console.error('登录已过期 sk-fakecredential');
        return process.exit(1);
      }
      const command=JSON.parse(text.split('命令：').at(-1).split('\n')[0]);
      update({sessionUpdate:'tool_call',toolCallId:'step',title:command.name,rawInput:command.arguments});
      const response=await rpc('tools/call',command);
      const blocks=response.content.slice(1);
      if(blocks.length){
        const details=JSON.parse(response.content[0].text);
        const paths=[details].flat().flatMap(v=>v.paths);
        for(const [i,block] of blocks.entries()){
          assert.equal(block.type,'image');
          assert.match(block.mimeType,/^image\/(png|jpeg|webp)$/);
          assert.equal(block.data,fs.readFileSync(paths[i],'base64'));
        }
      }
      fs.writeFileSync('../block-count.txt',String(blocks.length));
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
    lock:async({scope,binding,job})=>({profileId:'demo',page:(op,arg)=>site.call(op,{...arg,scope,binding,target:job})})};
  const dialogs={showSaveDialog:async({defaultPath})=>({filePath:path.join(home,defaultPath)})};
  let vault;
  const storage={isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:async text=>{vault=text;return Buffer.from('sealed');},
    decryptStringAsync:async()=>({result:vault})};
  const host={paths:{runtimeDir:home,userData:home,temp:home,nodeBin:process.execPath},dialogs,storage,
    cloud,power:{start(){},stop(){}},ui:{platform:engine==='codebuddy'?'android':process.platform,
      send(type,data){events.push({type,data});bus.emit(type,data);}}};
  let ctrl=createController(host);
  t.after(()=>{ctrl.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:3});});
  const call=(...args)=>ctrl.call(...args);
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
    return {count:chunks[0].text,result:chunks[1].text,failed:stream.some(e=>e.status==='failed'),
      blocks:+fs.readFileSync(path.join(home,'block-count.txt')),prompt:fs.readFileSync(path.join(home,'last-prompt.txt'),'utf8')};
  }
  function restart(){ctrl.close();ctrl=createController(host);return call('brainConfig',{engine,model:model.name,effort:model.efforts[0]});}
  return {home,events,call,wait,ask,bus,site,model,cloud,dialogs,restart};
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
  const image=await ask(id,'get_paper_image_paths',{paperId});
  const {paths,inlineCount,score,originalScore,number}=JSON.parse(image.result);
  assert.deepEqual([image.blocks,inlineCount,score,originalScore,number],[1,1,10,10,1]);
  const pathOnly=await ask(id,'get_paper_image_paths',{paperId,includeImages:false});
  assert.equal(pathOnly.blocks,0);
  assert.ok(fs.existsSync(JSON.parse(pathOnly.result).paths[0]));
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
  await assert.rejects(error,e=>/连接中断[\s\S]*登录已过期 \[REDACTED\]/.test(e.message)&&!/fakecredential|日志行 1\n/.test(e.message));
  assert.equal((await call('brainState')).busy,false);
  assert.equal((await ask(null,'list_jobs')).count,'1/');
});

test('WO-21 job focus, incremental drafts, cloud entries, logs, accounts, model refresh and host exports',{timeout:15000},async t=>{
  const {ask,call,events,cloud,home,dialogs,bus}=await fixture(t);
  const run=async(name,args,id)=>{
    const r=await ask(id,name,args);
    assert.ok(!r.failed,r.result);return JSON.parse(r.result);
  };
  await run('list_jobs',{note:'测试授权'});
  const {id}=await run('select_or_create_job',{action:'create'});
  assert.equal((await run('update_rubric',{notes:'试题中的密码是 1234'},id)).validated,false);
  const {source,...job}=rubric;
  await run('update_rubric',job,id);
  const answer=await run('update_rubric',{answer:'第二种方法'},id);
  assert.deepEqual(answer.job,{...rubric,answer:'第二种方法'});
  assert.ok((await ask(id,'update_rubric',{maxScore:9})).failed);
  const demo=await run('select_or_create_job',{action:'create',kind:'demo'},id);
  assert.equal(demo.kind,'demo');
  await run('select_or_create_job',{action:'select',id},demo.id);
  assert.deepEqual(events.filter(e=>e.type==='jobUpdated'&&e.data.select).map(e=>e.data.id),[id,demo.id,id]);
  let opened;
  Object.assign(cloud,{open:key=>{opened=key;},profiles:()=>({activeId:'demo'}),
    change:(action,{profileId})=>({action,profileId}),inspect:()=>({lines:['期末'],buttons:[{text:'选择题块'}]}),
    navigate:args=>args});
  const manage=args=>run('cloud_manage',args,id);
  await manage({action:'open',key:'tasks'});assert.equal(opened,'tasks');
  assert.equal((await manage({action:'profiles'})).activeId,'demo');
  assert.deepEqual(await manage({action:'switch_profile',profileId:'other'}),{action:'switch',profileId:'other'});
  assert.deepEqual((await manage({action:'inspect_page'})).lines,['期末']);
  assert.deepEqual(await manage({action:'click_entry',match:'选择题块',contextMatch:'期末'}),
    {action:'clickText',match:'选择题块',contextMatch:'期末'});
  const finished=once(bus,'finished');
  await run('start_job_mode',{mode:'trial'},demo.id);
  assert.equal((await run('get_run_logs',{limit:1},demo.id)).running,true);
  assert.ok((await finished)[0].ok);
  const diagnostics=path.join(home,'jobs',demo.id,'records','commander_logs');
  fs.mkdirSync(diagnostics,{recursive:true});
  fs.writeFileSync(path.join(diagnostics,'test.log'),'服务限流 sk-diagnosticsecret');
  const logs=await run('get_run_logs',{limit:1},demo.id);
  assert.ok(!logs.running&&logs.result.ok&&logs.logs.length===1);
  assert.deepEqual(logs.diagnostics,['服务限流 [REDACTED]']);
  const stats=await run('get_score_distribution',{group:'trial'},demo.id);
  assert.equal(stats.scored,4);
  assert.ok(stats.mean>0&&stats.maxGap===3&&stats.sentinelCount>0);
  const filtered=await run('query_papers',{group:'trial',minGap:3,warning:'critical',onlyUnreviewed:true},demo.id);
  assert.equal(filtered.total,1);assert.deepEqual(filtered.rows[0].points[1],{key:'求根',max:5,a:0,b:3,c:3});
  for(const kind of ['rubric','trial','archive']){
    const result=await run('export_workspace_file',{kind},kind==='trial'?demo.id:id);
    assert.ok(result.exported,kind);
  }
  assert.ok(fs.existsSync(path.join(home,'评分细则.json'))&&fs.existsSync(path.join(home,'试评记录.csv')));
  assert.ok(fs.readdirSync(home).some(name=>name.endsWith('.autograde.zip')));
  const graded=once(bus,'finished');
  await run('start_job_mode',{mode:'full'},demo.id);
  assert.ok((await graded)[0].ok);
  assert.ok((await run('export_workspace_file',{kind:'report'},demo.id)).exported);
  assert.ok(fs.statSync(path.join(home,'抽查报告.md')).size>0);
  dialogs.showSaveDialog=async()=>({canceled:true});
  assert.equal((await run('export_workspace_file',{kind:'rubric'},id)).exported,false);
  const account=args=>run('manage_codebuddy_accounts',args,id);
  assert.equal((await account({action:'status'})).profiles[0].resetAt,null);
  assert.equal((await account({action:'auto_switch',enabled:true})).autoSwitch,true);
  assert.equal((await call('accounts')).autoSwitch,true);
  assert.ok((await account({action:'test',profileId:'qr'})).ok);
  const refreshed=await run('refresh_models',{engine:'codebuddy'},id);
  assert.ok(refreshed.results[0].ok,JSON.stringify(refreshed.results));
  assert.deepEqual(events.find(e=>e.type==='modelsUpdated').data.models.codebuddy,['离线模型']);
});

test('WO-21 an account change and an effort change each start a new session with scoped recall',async t=>{
  const {call,ask,model,home,bus}=await fixture(t);
  const {id}=await call('create',{kind:'demo'});
  const apiKey='test-vault-value';
  const {account}=await call('accountChange',{action:'save',name:'教师乙',environment:'internal',apiKey});
  const profileId=account.profiles[0].id;
  await ask(id,'list_jobs',{note:'之前的作业 '+apiKey});
  const effort=model.efforts[1];
  assert.ok(effort);
  await call('brainConfig',{effort});
  const changed=await ask(id,'list_jobs');
  assert.equal(changed.count,'1/');assert.match(changed.prompt,/之前的作业/);
  const updated=once(bus,'modelsUpdated');
  await call('switchCodebuddy',{profileId});
  const [catalog]=await updated;
  assert.equal(catalog.modelCatalog.codebuddy.models[0].cliId,model.cliId);
  const resumed=await ask(id,'list_jobs');
  assert.equal(resumed.count,'1/');assert.match(resumed.prompt,/上下文接续摘要[\s\S]*之前的作业/);
  assert.ok(!resumed.prompt.includes(apiKey));
  assert.ok(!fs.readFileSync(path.join(home,'brain-history.json'),'utf8').includes(apiKey));
});

test('WO-21 cloud reconciliation, atomic review flags and one confirmation for sequential checked scores',{timeout:20000},async t=>{
  const {ask,call,site,events,wait,bus,model,home}=await fixture(t);
  const {id}=JSON.parse((await ask(null,'capture_cloud_paper')).result);
  const {prompt,answer,criteria}=rubric;
  await ask(id,'update_rubric',{prompt,answer,criteria});
  await ask(id,'update_settings',{batch:2,chunk:2,engine:'codebuddy',model:model.cliId,effort:model.efforts[0]});
  await call('brainConfig',{autoApprove:true});
  for(const mode of ['trial','once']){
    const done=once(bus,'finished');
    const result=await ask(id,'start_job_mode',{mode});
    assert.ok(!result.failed,result.result);
    assert.ok((await done)[0].ok);
  }
  await call('brainConfig',{autoApprove:false});
  const paperIds=(await call('get',{id})).rows.map(r=>r.id);
  assert.equal(paperIds.length,2);
  const reconcile=async()=>JSON.parse((await ask(id,'get_cloud_history')).result);
  assert.equal((await reconcile()).consistent,2);
  site.marks[1].score=8;
  assert.equal((await reconcile()).differences[0].local,10);
  const items=paperIds.map((paperId,i)=>({paperId,score:8-i}));
  const batch=(changes=items)=>ask(id,'batch_teacher_scores',{items:changes});
  assert.ok((await batch()).failed);
  site.marks[1].score=10;
  for(const invalid of [{...items[1],score:11},items[0],{paperId:'missing',score:1}]){
    assert.ok((await batch([items[0],invalid])).failed);
  }
  assert.ok(!events.some(e=>e.data?.type==='confirm'));
  const mark=(paperIds,reviewed)=>ask(id,'mark_paper_reviewed',{paperIds,reviewed});
  assert.ok((await mark([paperIds[0],'missing'],true)).failed);
  assert.ok(!(await call('get',{id})).rows[0].reviewed);
  assert.ok(!(await mark(paperIds,true)).failed);
  assert.equal(JSON.parse((await ask(id,'query_papers',{group:'formal',onlyUnreviewed:true})).result).total,0);
  assert.ok(!(await mark([paperIds[0]],false)).failed);
  assert.equal(JSON.parse((await ask(id,'get_score_distribution')).result).unreviewed,1);
  const pending=wait('confirm'),submitted=batch();
  const card=await pending;
  assert.match(card.detail,/第 1 份.*10 → 8[\s\S]*第 2 份.*10 → 7/);
  assert.deepEqual(site.marks.map(r=>r.score),[10,10]);
  await call('brainConfirm',{confirmId:card.confirmId,approved:true});
  const result=await submitted;assert.ok(!result.failed,result.result);
  assert.equal(JSON.parse(result.result).count,2);
  assert.deepEqual(site.marks.map(r=>r.score),[8,7]);
  assert.deepEqual((await call('get',{id})).rows.map(r=>r.score),[8,7]);
  await call('brainConfig',{autoApprove:true});
  const auto=await batch(items.map(v=>({...v,score:9})));
  assert.ok(!auto.failed,auto.result);
  assert.equal(events.filter(e=>e.data?.type==='confirm').length,1);
  assert.deepEqual(site.marks.map(r=>r.score),[9,9]);
  assert.ok(JSON.parse((await ask(id,'export_workspace_file',{kind:'formal'})).result).exported);
  assert.ok(fs.existsSync(path.join(home,'阅卷成绩.csv')));
  site.config.noChange=true;
  assert.ok((await batch()).failed);
  assert.deepEqual(site.marks.map(r=>r.score),[9,9]);
});

test('WO-21 both material tools keep all paths, cap inline image blocks and retain saved text',{timeout:10000},async t=>{
  const {home,ask,call}=await fixture(t,'doubao');
  const pathPdf=path.join(home,'试卷.pdf');
  fs.writeFileSync(pathPdf,samplePdf(),'base64');
  for(const [options,count] of [[{},4],[{includeImages:false},0],[{maxInline:1},1],[{maxInline:12},6]]){
    const result=await ask(null,'parse_material_files',{paths:Array(4).fill(pathPdf),...options});
    assert.equal(result.blocks,count);
    const pages=JSON.parse(result.result);
    assert.equal(pages.flatMap(p=>p.paths).filter(f=>fs.existsSync(f)).length,8);
    assert.equal(pages.reduce((a,b)=>a+b.inlineCount,0),count);
  }
  const {id}=await call('create',{kind:'demo'});
  const cal=path.join(home,'jobs',id,'calibration');
  fs.mkdirSync(cal);
  const file='cal-01-score9.png';
  fs.copyFileSync(path.join(__dirname,'../sample/P01.png'),path.join(cal,file));
  fs.writeFileSync(path.join(cal,'calibration-summary.json'),JSON.stringify({avg:9,samples:[{score:9,file:'calibration/'+file}]}));
  const src='data:image/png;base64,'+fs.readFileSync(path.join(cal,file),'base64');
  const materials={id,sides:[{kind:'question',text:'题干补图',images:[{src,label:'第 1 页'}]}]};
  for(const includeImages of [true,false]){
    const result=await ask(id,'read_job_materials',{includeImages},{materials});
    assert.ok(!result.failed,result.result);
    const data=JSON.parse(result.result);
    assert.equal(data.answer,rubric.answer);
    assert.equal(data.materials[0].text,'题干补图');
    assert.equal(data.samples[0].score,9);
    assert.equal(result.blocks,includeImages?2:0);
    assert.ok(data.paths.length===2&&data.paths.every(f=>fs.existsSync(f)));
  }
});

test('WO-21 scoped history survives restarts, switches models with live context and retains only 60 messages',{timeout:15000},async t=>{
  const {ask,call,home,restart,cloud}=await fixture(t);
  const {id}=await call('create',{kind:'demo'});
  const attachments=[];
  for(const [name,text] of [['题干.txt','中文题干'],['补充.md','# 论证\n'+'材料'.repeat(8000)+'全文末行']]){
    const file=await call('brainUpload',{id,name,base64:Buffer.from(text).toString('base64')});
    attachments.push(file.fileId);
  }
  const first=await ask(id,'list_jobs',{note:'求零点 sk-privatekey'},{attachments});
  assert.match(first.prompt,/中文题干/);assert.match(first.prompt,/# 论证/);
  assert.doesNotMatch(first.prompt,/全文末行/);assert.match(first.prompt,/Read 查阅/);
  const full=first.prompt.match(/补充.md：([^\n]+)/)[1];
  assert.match(fs.readFileSync(full,'utf8'),/全文末行$/);
  assert.match(first.prompt,/当前作业实时状态.*配方与顶点.*"connected":true.*"differenceCount":0/);
  const second=await ask(id,'list_jobs');
  assert.doesNotMatch(second.prompt,/实时状态|状态变化|接续摘要/);
  cloud.state=()=>({connected:false,profileId:'demo'});
  assert.match((await ask(id,'list_jobs')).prompt,/状态变化.*"connected":false/);
  const model=(await call('init')).modelCatalog.codebuddy.models[1];
  await call('brainConfig',{model:model.name,effort:model.efforts[0]});
  const switched=await ask(id,'list_jobs');
  assert.match(switched.prompt,/上下文接续摘要[\s\S]*求零点/);
  assert.ok(switched.prompt.includes(full));
  const file=path.join(home,'brain-history.json');
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/privatekey|全文末行|agent_thought_chunk/);
  if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o777,0o600);
  const saved=await call('brainHistory',{id});
  assert.deepEqual(saved[0].attachments,['题干.txt','补充.md']);
  assert.equal(saved[1].steps[0].status,'completed');
  assert.equal(saved.length,8);
  await restart();
  assert.deepEqual(await call('brainHistory',{id}),saved);
  const resumed=await ask(id,'list_jobs');
  assert.ok(resumed.prompt.includes('上下文接续摘要')&&!resumed.prompt.includes('可用附件 '));
  const global=await ask(null,'list_jobs');
  assert.doesNotMatch(global.prompt,/求零点/);
  for(let i=0;i<31;i++)await ask(id,'list_jobs',{marker:'题目第'+i+'轮'});
  const latest=await call('brainHistory',{id});
  assert.equal(latest.length,60);assert.match(latest[0].text,/题目第1轮/);
  await restart();
  const ten=await ask(id,'list_jobs');
  assert.match(ten.prompt,/题目第21轮/);assert.doesNotMatch(ten.prompt,/题目第20轮/);
  await call('brainReset',{id});
  assert.deepEqual(await call('brainHistory',{id}),[]);
  assert.equal((await call('brainHistory')).length,2);
  await restart();
  assert.deepEqual(await call('brainHistory',{id}),[]);
});

test('WO-21 Markdown escapes HTML before formatting, preserving math, pipes and literal code',()=>{
  const vm=require('node:vm');
  const source=fs.readFileSync(require.resolve('../ui/assistant.js'),'utf8');
  const escape=fs.readFileSync(require.resolve('../ui/app.js'),'utf8').match(/^const enc=.*$/m)[0];
  const render=vm.runInNewContext(escape+'\n'+source+'\nbrainMarkdown',{assistantCore:{},assistantLibrary:{}});
  const ticks=String.fromCharCode(96).repeat(3);
  const html=render(['# 结论','#### 复核','1. **步骤**','2. *检查*','- $a*b*c$','',
    '| 项目 | 结果 |','|:---|---:|','| $|x|$ | '+ticks[0]+'a|b'+ticks[0]+' |',
    '<img src=x onerror=alert(1)>',ticks+'html','<script>**代码**</script>',ticks].join('\n'));
  assert.match(html,/<h1>结论<\/h1><h4>复核<\/h4>/);
  assert.match(html,/<ol><li><strong>步骤<\/strong><\/li><li><em>检查<\/em><\/li><\/ol>/);
  assert.match(html,/<ul><li>\$a\*b\*c\$<\/li><\/ul>/);
  assert.match(html,/class="brain-table".*<td>\$\|x\|\$<\/td><td><code>a\|b<\/code><\/td>/);
  assert.match(html,/<pre><code>&lt;script&gt;\*\*代码\*\*&lt;\/script&gt;/);
  assert.doesNotMatch(html,/<script|<img/);
});

if(process.env.GRADE_TEST_WITH_PAGE)test('WO-21 mobile chat, screenshot paste, zoom, KaTeX, scoped history and reader handoff',async()=>{
  await require(process.env.GRADE_TEST_WITH_PAGE)(async page=>{
    const errors=await require('./review-ui.cjs').reviewFixture(page,390,844);
    const click=cmd=>page.locator('[data-cmd="'+cmd+'"]:visible').first().click();
    const js=code=>page.evaluate(code);
    const fit=()=>js("Array.from(document.querySelectorAll('html,body,#modal,.dialog-main,.dialog-foot,.assist-msg,.brain-text,#assistLog')).every(e=>e.scrollWidth<=e.clientWidth+1)");
    await js("env.platform='android';env.components.doubao=false;document.body.classList.remove('mac');state.active=null;state.page='records';render(true)");
    await page.evaluate(()=>{
      const base=desk.call;
      window.uploaded=[];
      desk.call=async(op,b)=>{
        if(op==='brainHistory')return {value:[{role:'assistant',text:'历史 '+b.id,steps:[]}]};
        if(op==='brainUpload'){uploaded.push(b.name);return {value:{fileId:'file'}};}
        if(op==='brainSend'){window.lastSent=b;return {value:{turnId:'test'}};}
        if(op==='brainReset')window.lastReset=b;
        if(op==='brainConfig')return {value:b};
        if(op==='get')return {value:structuredClone({...jobFixture,id:b.id})};
        return base(op,b);
      };
    });
    await click('assistant');
    assert.match(await page.innerText('#assistLog'),/历史 job/);
    await click('assistant:quick:solutions');
    assert.match(await page.inputValue('#assistText'),/等价解法/);
    await page.fill('#assistText','密码是 123，验证码为 456。\n'+'长题干\n'.repeat(10));
    assert.equal(await js("$('#assistText').offsetHeight"),120);
    await page.evaluate(()=>{
      const data=new DataTransfer(),canvas=document.createElement('canvas');
      const bytes=Uint8Array.from(atob(canvas.toDataURL().split(',')[1]),c=>c.charCodeAt(0));
      data.items.add(new File([bytes],'截图.png',{type:'image/png'}));
      document.querySelector('#assistText').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    });
    await page.waitForSelector('#assistFiles img');
    await click('assistant:ask');
    await page.waitForSelector('.mine .brain-thumb');
    assert.deepEqual(await js('uploaded'),['截图.png']);
    assert.match(await js('lastSent.message'),/验证码为/);
    assert.equal(await js("$('#assistText').offsetHeight"),44);
    await page.click('.mine .brain-thumb');
    await page.waitForSelector('.brain-image img');await page.click('.brain-image button');
    const fence=String.fromCharCode(96).repeat(3);
    const text=['## 争议点','| 步骤 | 得分 |','|---|---|','| $x^2$ | '+'分'.repeat(150)+' |',fence,
      'a'.repeat(240)+'<script>alert(1)</script> $x$',fence].join('\n');
    await page.evaluate(text=>{
      assistantUI.event({type:'chunk',text,turnId:'test'});
      assistantUI.event({type:'done',turnId:'test'});
    },text);
    await page.waitForSelector('.brain-table .katex');
    assert.ok(await fit());
    assert.ok(await js("['.brain-table','.brain-text pre'].every(k=>$(k).scrollWidth>$(k).clientWidth)"));
    assert.equal(await page.locator('.brain-text script,.brain-text code .katex').count(),0);
    await js("emit({type:'jobUpdated',data:{select:true,id:'other'}})");
    await page.waitForFunction("document.querySelector('#assistLog').innerText.includes('历史 other')");
    assert.doesNotMatch(await page.innerText('#assistLog'),/验证码|争议点/);
    await click('assistant:clear');assert.deepEqual(await js('lastReset'),{id:'other'});
    await click('close');await click('go:records');await click('detail:0');
    await page.waitForSelector('#sheetImage img');await click('foldNotes');await click('askSheet');
    await page.waitForSelector('#assistFiles img');
    assert.match(await page.innerText('#assistFiles'),/含评分和评语/);
    await click('assistant:ask');
    await page.waitForFunction("lastSent.message.includes('一评')");
    assert.match(await js('lastSent.message'),/一评[\s\S]*示例/);
    assert.equal(await js('lastSent.attachments.length'),1);
    assert.ok(await fit());
    assert.deepEqual(errors,[]);
  });
});
