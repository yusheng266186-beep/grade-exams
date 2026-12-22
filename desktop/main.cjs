'use strict';
const {app,BrowserWindow,Menu,dialog,shell,ipcMain,powerSaveBlocker,safeStorage,Tray,nativeImage}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const {fork}=require('node:child_process');
const ws=require('./workspace.cjs'), cloud=require('./cloud.cjs'),demo=require('./demo.cjs');
const {operations,rating}=require('./worker.cjs');
const {identity,load}=require('../engine/policy.cjs');
const {save}=require('../engine/records.cjs');
const {fingerprint}=require('./rubric-agent.cjs');
const {version}=require('./package.json');
const archive=require('./archive.cjs');
const isMac=process.platform==='darwin';
const rt=app.isPackaged?path.join(process.resourcesPath,'runtime'):process.env.JW_CLI_ROOT||path.resolve(__dirname,'build/.cache/darwin-arm64');
const node=path.join(rt,isMac?'bin/node':'node.exe');
const catalogFile=()=>app.getPath?path.join(app.getPath('userData'),'model-catalog.json'):undefined;
function env(){
  const e={...require('../orchestrator/cli-context.cjs').cleanEnv(process.env),JW_CLI_ROOT:rt,DISABLE_AUTOUPDATER:'1',CODEBUDDY_DISABLE_AUTOUPDATE:'1'};
  if(app.getPath)e.JW_MODEL_CATALOG=catalogFile();
  for(const k of Object.keys(e)) if(/^(path|node_options|node_path|electron_run_as_node|node_channel_fd)$/i.test(k))delete e[k];
  return {...e,PATH:path.dirname(node)+path.delimiter+(process.env.PATH||process.env.Path||'')};
}
let main,root,active,login,lastFinished=null,inDialog=false,quitting=false,changing=false;
let accounts,usage,tray,resident=false,resume;
const {sanitize,redact}=require('../orchestrator/diagnostic-logs.cjs');
const safe=value=>sanitize(value,accounts.mask);
const snapshot=dir=>ws.snapshot(dir,accounts.view().serviceRoute,catalogFile());
function panel(jobId){
  const account=accounts.view();
  return {account,autoSwitch:ws.autoSwitchPreference(app.getPath('userData')),usage:usage.view(jobId,account.profiles),resident};
}
function approval(meta,mode,proposal){
  const a=accounts.view();
  const service=meta.settings.engine==='codebuddy'?[a.active,a.switchedAt,a.serviceRoute]:undefined;
  return identity({id:meta.id,mode,stamp:fingerprint(meta),proposal,service});
}
function watchUsage(proc,engine,cli,jobId){
  if(!cli)return;
  const tracker=usage.track(engine,cli,jobId);
  proc.on('message',msg=>{if(msg.type==='usage')tracker.receive(msg.data);});
  proc.once('close',()=>{tracker.close();send('usageChanged');});
}
function activeStatus(){
  if(!active)return null;
  const {id,mode,logs,activity=null,question=null}=active;
  return {id,mode,logs,activity,question};
}
function send(type,data){
  if(main&&!main.isDestroyed())main.webContents.send('desk-event',{type,data:safe(data)});
}
function toFront(){
  if(main.isMinimized())main.restore();
  main.show();main.focus();
}
function resolveDir(id) {
  ws.ensure(typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id),'请先选择作业。');
  const p=path.join(root,id);
  ws.ensure(fs.lstatSync(p).isDirectory()&&ws.metaFor(p).id===id,'找不到该作业。');
  return p;
}
function list(){
  return fs.readdirSync(root).flatMap(id=>{
    try{return [ws.summary(resolveDir(id))];}catch{return [];}
  }).sort((a,b)=>b.updated-a.updated);
}
function launch(script,args,cwd){
  ws.ensure(fs.existsSync(node),'未找到内置 Node，请重新安装。');
  return fork(path.join(__dirname,script),args,{execPath:node,execArgv:[],cwd,env:env(),silent:true,windowsHide:true,serialization:'json'});
}
let chat=null;
function cancelChat(){
  if(!chat)return;
  chat.cancelled=true;
  if(chat.proc.connected)chat.proc.send({type:'cancel'},()=>{});
}
async function chatRequest(dir,b){
  ws.ensure(!chat&&!login&&!preparation&&!changing,'请等上次操作结束。');
  ws.ensure(!active,'阅卷中请用本机指令查询进度，结束后再问模型。');
  const x=dir?snapshot(dir):null;
  if(b.sources?.length){
    ws.ensure(b.authorizePages===true,'请先确认所选原图和接收服务。');
    if(b.sources.some(r=>!['question','answer','upload'].includes(r.kind)))ws.ensure(x&&x.kind!=='demo'&&['engine','model','effort'].every(k=>b[k]===x.settings[k]),'题目或评分服务已变化，请重新选择原卷。');
  }
  const assistant=require('./assistant.cjs');
  const data={question:b.question,history:b.history,sources:b.sources,authorizePages:b.authorizePages,context:assistant.context(x,b.include===true),
    engine:b.engine,model:b.model,effort:b.effort,catalogRoute:accounts.view().serviceRoute};
  assistant.checkPeerText(x,data);
  const cli=accounts.context(data.engine);
  const proc=launch('assistant.cjs',[],app.getPath('temp'));
  watchUsage(proc,data.engine,cli,x?.id);
  const task=chat={proc};
  proc.stderr.resume();proc.stdout.resume();
  const timer=setTimeout(()=>{if(chat===task)cancelChat();},b.sources?.length?250000:100000);
  const limit=setTimeout(()=>proc.kill(),b.sources?.length?255000:105000);
  try{
    return await new Promise((resolve,reject)=>{
      let result;
      proc.on('message',r=>{if(r.type!=='usage')result=safe(r);});
      proc.once('error',()=>{result={error:'无法启动阅卷助手。'};});
      proc.once('close',()=>{
        if(task.cancelled)return reject(Error('已取消提问。'));
        if(result?.value)return resolve(result.value);
        reject(Error(result?.error||'服务没有返回结果，请重试。'));
      });
      proc.send({type:'ask',data,cli});
    });
  }finally{clearTimeout(timer);clearTimeout(limit);chat=null;}
}
let preparation=null;
let readingPeers=false;
const businessBusy=()=>!!active||!!preparation||!!login||!!chat||readingPeers;
const busy=()=>businessBusy()||changing;
async function prepareMaterials(type,data){
  ws.ensure(!preparation&&!login&&!active,'请先结束当前任务或服务登录。');
  const meta=type==='generate'?ws.metaFor(data.dir):null;
  const engine=meta?.settings.engine;
  const cli=engine?accounts.context(engine):undefined;
  const proc=launch('rubric-agent.cjs',[],app.getPath('temp'));
  watchUsage(proc,engine,cli,meta?.id);
  const task=preparation={proc,type};
  const blocker=powerSaveBlocker.start('prevent-app-suspension');
  const timer=setTimeout(()=>{task.timeout=true;proc.kill();},type==='parse'?60000:265000);
  proc.stderr.resume();proc.stdout.resume();
  try{
    return await new Promise((resolve,reject)=>{
      let reply;
      proc.on('message',message=>{if(message.type!=='usage')reply=safe(message);});
      proc.on('error',()=>{reply={error:'无法运行材料处理程序，请检查安装包。'};});
      proc.once('close',()=>{
        if(task.cancelled)return reject(Error('已取消，原细则保留。'));
        if(task.timeout)return reject(Error('处理超时，请减少选中页数后再试。'));
        if(reply?.value)return resolve(reply.value);
        reject(Error(reply?.error||'处理未完成，请检查文件格式或服务登录状态。'));
      });
      proc.send({type,data,cli});
    });
  }finally{
    clearTimeout(timer);
    if(powerSaveBlocker.isStarted(blocker))powerSaveBlocker.stop(blocker);
    preparation=null;
    if(quitting)app.quit();
  }
}
function cancelMaterials(){
  if(!preparation)return;
  preparation.cancelled=true;
  if(preparation.type==='parse')preparation.proc.kill();
  else if(preparation.proc.connected)preparation.proc.send({type:'stop'});
}
function endLogin(){
  const proc=login;login=null;
  proc?.cleanup?.();
  if(proc?.connected){
    proc.send({type:'stop'});
    setTimeout(()=>{if(proc.exitCode==null)proc.kill();},1800).unref();
  }
}
function auth(engine,terminal=false,switching=false){
  ws.ensure(['doubao','codebuddy'].includes(engine),'请选择服务。');
  ws.ensure(!login&&!active,'请先结束当前任务。');
  const cwd=path.join(app.getPath('userData'),'account');ws.mkdir(cwd);
  const cb=engine==='codebuddy';
  const proc=launch('auth.cjs',[engine,cb?(switching?'switch':'image'):terminal?'terminal':'image'],cwd);login=proc;
  const failed=()=>{if(proc===login){endLogin();send('authEnd',1);}};
  let stopQr,timeout=cb&&setTimeout(failed,45000);
  proc.cleanup=()=>{clearTimeout(timeout);stopQr?.();};
  proc.on('message',text=>{
    if(proc!==login)return;
    if(cb){
      if(!text?.authorize||stopQr)return;
      try{
        stopQr=require('./codebuddy-login.cjs').officialQr(text.authorize,qr=>{
          if(proc!==login)return;
          clearTimeout(timeout);timeout=setTimeout(failed,120000);
          send('loginQr',qr);
        },failed);
      }catch{failed();}
    }else if(typeof text==='string')send('terminal',text);
    else if(text?.qr)send('loginQr',text.qr);
  });
  proc.on('error',e=>send('notice',e.message));
  proc.stderr.on('data',()=>{});
  proc.on('close',code=>{proc.cleanup();if(proc===login){login=null;send('authEnd',code);if(code===0)backgroundRefresh(engine);}});
}
const catalogPayload=()=>ws.catalogPayload(catalogFile(),accounts.view().serviceRoute);
const refreshing=new Map();
function queryModels(engine,cli){
  // In particular, do not attach watchUsage to this read-only worker.
  const proc=launch('worker.cjs',[],app.getPath('temp'));
  proc.stdout.resume();proc.stderr.resume();
  return new Promise((resolve,reject)=>{
    let result;
    proc.on('message',msg=>{if(msg.type==='result')result=msg.data;});
    proc.once('error',()=>reject(Error('无法启动模型查询。')));
    proc.once('close',()=>result?.ok?resolve(safe(result.models)):reject(Error(result?.error||'模型查询未完成，请重试。')));
    proc.send({type:'listModels',engine,cli});
  });
}
async function refreshEngine(engine){
  const cli=accounts.context(engine);
  const key=JSON.stringify([engine,cli.profileId,cli.serviceRoute,cli.switchedAt]);
  if(refreshing.has(key))return refreshing.get(key);
  const task=queryModels(engine,cli).then(models=>{
    if(engine==='codebuddy'){
      const current=accounts.view();
      ws.ensure(current.active?.profileId===cli.profileId&&current.switchedAt===cli.switchedAt&&current.serviceRoute===cli.serviceRoute,
        '账号已切换，请刷新当前账号的模型。');
    }
    const entry=require('../orchestrator/model-catalog.cjs').writeCatalogCache(catalogFile(),engine,models,cli.serviceRoute);
    return {engine,ok:true,count:entry.models.length,updatedAt:entry.updatedAt};
  }).finally(()=>refreshing.delete(key));
  refreshing.set(key,task);
  return task;
}
async function refreshModels(args){
  ws.ensure(args&&typeof args==='object'&&!Array.isArray(args)&&
    Object.keys(args).every(k=>k==='engine'&&['doubao','codebuddy'].includes(args.engine)),'模型刷新参数无效。');
  const results=await Promise.all((args.engine?[args.engine]:['doubao','codebuddy']).map(async engine=>{
    try{return await refreshEngine(engine);}
    catch(e){return {engine,ok:false,error:e.message};}
  }));
  const payload=catalogPayload();
  if(results.some(r=>r.ok))send('modelsUpdated',payload);
  return {...payload,results};
}
function backgroundRefresh(engine){
  refreshModels({engine}).catch(()=>{});
}
async function changeAccount(action,data,validate){
  const before=accounts.view();
  const after=await accounts.change(action,data,validate);
  if(action==='switch'||before.switchedAt!==after.switchedAt||before.serviceRoute!==after.serviceRoute){
    if(before.serviceRoute!==after.serviceRoute)send('modelsUpdated',catalogPayload());
    backgroundRefresh('codebuddy');
  }
}
async function testProfile(profileId,jobId){
  const cli=accounts.context('codebuddy',profileId);
  const proc=launch('worker.cjs',[],app.getPath('temp'));
  watchUsage(proc,'codebuddy',cli,jobId);
  proc.stdout.resume();proc.stderr.resume();
  return new Promise((resolve,reject)=>{
    let result;
    proc.on('message',m=>{if(m.type==='result')result=m.data;});
    proc.once('error',()=>reject(Error('无法启动连接测试。')));
    proc.once('close',()=>result?resolve(safe(result)):reject(Error('测试未完成。')));
    proc.send({type:'testProfile',cli});
  });
}
function progressStamp(meta,{scope,binding,count,total,checksum}){
  return identity([fingerprint(meta),meta.progress,scope,binding,count,total,checksum]);
}
function matchLegacy(profileId,paper){
  for(const job of list()){
    if(!job.readOnly&&job.kind==='istudyway'&&!job.cloudProfileId&&job.binding===paper.binding){
      ws.matchProfile(resolveDir(job.id),paper,profileId);
      send('cloudLinked',{id:job.id,profileId});
    }
  }
}
async function lockPaper(dir,meta){
  const paper=await cloud.lock(meta);
  ws.matchProfile(dir,meta,paper.profileId);
  if(!meta.cloudProfileId)send('cloudLinked',{id:meta.id,profileId:paper.profileId});
  return paper;
}
async function resumeWith(dir,stop,profileId,tried,task){
  const meta=ws.metaFor(dir);
  const target=accounts.context('codebuddy',profileId);
  ws.ensure(stop.engine==='codebuddy'&&target.profileId!==stop.profileId&&target.serviceRoute===stop.route,'服务站点已变化，请先切换并重新确认。');
  const paper=task?.paper||(meta.kind==='istudyway'?await lockPaper(dir,meta):null);
  const history=paper
    ?await paper.page('history')
    :await require('../engine/local-source.cjs')(path.join(dir,'records'),meta.job).page('history');
  const {scope,binding,count,total,checksum}=history;
  const checkpoint={scope,binding,count,total,checksum};
  function validate(){
    const x=snapshot(dir);
    ws.ensure(!quitting&&!task?.stopped&&!x.pendingCount&&!x.teacherPending&&
      count===x.count&&total===x.total&&scope===x.scope&&(!meta.binding||binding===meta.binding)&&
      checksum===require('../engine/records.cjs').keyOf(history.marks)&&
      progressStamp(ws.metaFor(dir),checkpoint)===stop.stamp,'进度或设置已变，请先核对再继续。');
  }
  validate();
  await changeAccount('switch',{profileId},validate);
  if(paper)await paper.verify();
  validate();
  if(task)active=null;
  run(dir,stop.mode,true,approval(meta,stop.mode),undefined,paper,tried,checkpoint);
  send('usageChanged');
}
function run(dir,mode,ok,review,proposal,paper,tried=new Set(),expectedProgress){
  ws.ensure(!active&&!login&&!preparation&&!chat&&operations.includes(mode),'请先结束进行中的任务。');
  const data=ws.metaFor(dir);
  if(data.needsVerification!==undefined)ws.checkTask(dir,mode);
  else ws.writable(data);
  if(rating.includes(mode)||['check','probe'].includes(mode)){
    ws.ensure(ok===true&&review===approval(data,mode,proposal),'当前任务或细则已变，请重新核对后确认。');
    ws.validateOptions(data.settings,data.kind!=='demo'&&mode!=='recalculate',accounts.view().serviceRoute,catalogFile());
  }
  const engine=data.settings.engine;
  const cli=data.kind!=='demo'&&['trial','full','once','revision','audit','check','probe'].includes(mode)?accounts.context(engine):undefined;
  if(paper)cloud.hide();
  const proc=launch('worker.cjs',[],dir);
  resume=null;
  if(cli)tried.add(cli.profileId);
  watchUsage(proc,engine,cli,data.id);
  const blocker=powerSaveBlocker.start('prevent-app-suspension');
  const task=active={proc,id:data.id,mode,logs:[],paper};
  send('started',{id:data.id,mode});
  const log=line=>{
    const text=redact(accounts.mask(line)).replace(/\bsid=\S+/g,'').replaceAll(dir,'作业目录').trim().slice(0,800);
    if(!text)return;
    task.logs.push(text);if(task.logs.length>160)task.logs.shift();
    send('line',text);
  };
  for(const stream of [proc.stdout,proc.stderr]){
    const lines=require('node:readline').createInterface({input:stream});
    lines.on('line',line=>log(line));
  }
  let result;
  proc.on('message',async ({type,data})=>{
    if(active!==task)return;
    if(type==='usage')return;
    if(type==='checkpoint'){task.checkpoint=data;return;}
    if(type==='result'){result=safe(data);return;}
    if(type==='page'){
      try{
        ws.ensure(data.op!=='peerStats','任务进行中不能读取同组监控。');
        const write=data.op==='submit'||data.op==='correct';
        ws.ensure(!write||data.op==='submit'&&['once','full'].includes(mode)||data.op==='correct'&&['teacher','revision','recalculate'].includes(mode),'当前操作范围不允许写入。');
        ws.ensure(paper,'当前任务未关联在线阅卷页。');
        const value=await paper.page(data.op,data.arg);
        if(proc.connected)proc.send({type:'reply',id:data.id,value});
      }catch(e){
        if(proc.connected)proc.send({type:'reply',id:data.id,value:{error:e.message,notSent:e.notSent===true}});
      }
    }else{
      if(type==='question')task.question=safe(data);
      if(type==='activity')task.activity=safe(data);
      if(type==='progress'&&task.binding)cloud.updateProgress(task.binding,data);
      send(type,data);
    }
  });
  proc.once('error',e=>{result={ok:false,error:e.message}});
  proc.once('close',async()=>{
    if(powerSaveBlocker.isStarted(blocker))powerSaveBlocker.stop(blocker);
    result??={ok:false,error:'进程提前结束，请先核对本批记录。'};
    result=safe(result);
    if(!result.ok&&!task.stopped&&!quitting&&cli&&['authFailed','quotaExhausted','rateLimited'].includes(result.reason))try{
      const x=snapshot(dir);
      const nextMode=task.activity?.phase==='audit'?'audit':mode;
      result.interruption={engine,profileId:cli.profileId,serviceRoute:cli.serviceRoute,checked:x.checked,
        pending:x.pendingCount,nextMode,progress:x.count,total:x.total};
      const checkpoint=task.checkpoint,meta=ws.metaFor(dir);
      if(engine==='codebuddy'&&checkpoint&&!x.pendingCount&&!x.teacherPending&&fingerprint(data)===fingerprint(meta)&&
        ['trial','once','full','audit','revision'].includes(nextMode)){
        resume={id:data.id,stamp:progressStamp(meta,checkpoint),mode:nextMode,engine,route:cli.serviceRoute,profileId:cli.profileId};
        const next=ws.autoSwitchPreference(app.getPath('userData'))&&accounts.nextProfile(cli.serviceRoute,tried);
        if(next){
          await resumeWith(dir,resume,next,tried,task);
          return;
        }
      }
    }catch{resume=null;result.error='未能安全续批，请核对当前进度、成绩和账号。';}
    if(active===task)active=null;
    try{ws.update(dir,{lastRun:{mode,at:Date.now(),...result,logs:task.logs.slice(-100)}});}catch{}
    lastFinished={...result,mode,id:data.id};
    if(resume)lastFinished.resumeToken=resume.token=require('node:crypto').randomUUID();
    send('finished',lastFinished);
    if(quitting)app.quit();
  });
  const ack=identity({job:data.job,cfg:data.settings,mode,proposal});
  task.binding=data.binding;
  proc.send({type:'start',cli,data:{dir,mode,ack,proposal,expectedProgress}});
}
function stop(){
  if(active)active.stopped=true;
  if(!active?.proc.connected)return;
  const proc=active.proc;
  proc.send({type:'stop'});
  active.question=null;
  if(['check','probe'].includes(active.mode))setTimeout(()=>{if(proc.connected)proc.kill()},3000).unref();
}
async function capture(dir){
  const profileId=cloud.state().profileId;
  const preview=await cloud.page('preview',{},dir?ws.metaFor(dir).cloudProfileId:profileId);
  if(!dir){
    const same=list().filter(v=>v.kind==='istudyway'&&v.binding===preview.binding&&ws.metaFor(resolveDir(v.id)).scope===preview.scope);
    const old=same.find(v=>!v.readOnly&&(!v.cloudProfileId||v.cloudProfileId===profileId));
    ws.ensure(old||!same.length,'本题已有作业。请切回原教师档案，或在作业夹选择可写主本。');
    dir=old?resolveDir(old.id):ws.init(root,'istudyway');
  }
  ws.ensure(!list().some(x=>x.id!==path.basename(dir)&&!x.readOnly&&x.binding===preview.binding&&ws.metaFor(resolveDir(x.id)).scope===preview.scope),'本题已有可写主本，请从作业夹继续。');
  ws.bindOnline(dir,preview,profileId);
  cloud.updateProgress(preview.binding,{count:preview.count,total:preview.total});
  return snapshot(dir);
}
async function cloudHistory(dir){
  const info=ws.metaFor(dir);
  ws.ensure(info.binding,'请先关联在线题目。');
  const paper=await lockPaper(dir,info);
  const history=await paper.page('history');
  ws.ensure(history.binding===info.binding&&history.scope===info.scope,'平台题目已变化。');
  const progress={count:history.count,total:history.total};
  ws.update(dir,{progress});
  cloud.updateProgress(info.binding,progress);
  const local=new Map(snapshot(dir).rows.map(r=>[r.id,r.score]));
  const rows=history.marks.map((x,i)=>({id:x.id,number:i+1,score:x.score,local:local.get(x.id)??null}));
  const found=new Set(rows.map(x=>x.id));
  for(const [id,score] of local)if(!found.has(id))rows.push({id,number:null,score:null,local:score});
  return {rows,progress};
}
const peerCooldowns=new Map();
async function peerStats(dir,{blockAttrId,markingType}){
  ws.ensure(dir,'请先选择在线作业。');
  ws.ensure(!busy()||readingPeers,'当前任务进行中，请结束后再刷新同组进度。');
  const {kind,scope,binding,job,cloudProfileId,peerStats:previous}=ws.metaFor(dir);
  ws.ensure(kind==='istudyway'&&binding&&scope,'请先进入本题阅卷页并关联在线题目。');
  const profileId=cloud.state().profileId;
  ws.ensure(!cloudProfileId||cloudProfileId===profileId,'请切回本题所属的教师档案。');
  const single=blockAttrId!==undefined||markingType!==undefined;
  const index=single?previous?.blocks.findIndex(b=>String(b.markingBlockAttrId)===String(blockAttrId)&&String(b.type)===String(markingType)):previous?.currentIndex;
  const block=previous?.blocks[index];
  ws.ensure(!single||block,'请先刷新本题同组进度，再选择同场考试的题块。');
  const keyFor=id=>JSON.stringify([dir,String(id??'')]);
  const key=keyFor(block?.markingBlockAttrId),now=Date.now();
  for(const [k,until] of peerCooldowns)if(until<=now)peerCooldowns.delete(k);
  const until=peerCooldowns.get(key);
  if(until)return {peerStats:previous,cooldownUntil:until,message:'请在 '+Math.ceil((until-now)/1000)+' 秒后再刷新该题块。'};
  ws.ensure(!readingPeers,'正在读取同组进度，请稍候。');
  const {question,block:name,maxScore,step}=job;
  const arg={scope,binding,target:{question,block:name,maxScore,step}};
  if(single)Object.assign(arg,{blockAttrId:block.markingBlockAttrId,markingType:block.type});
  readingPeers=true;
  peerCooldowns.set(key,now+5000);
  try{
    const result=await cloud.page('peerStats',arg,profileId);
    const fetchedAt=Date.now(),cooldownUntil=fetchedAt+5000;
    peerCooldowns.set(key,cooldownUntil);
    if(result.unavailable)return {message:result.message,cooldownUntil};
    const peerStats=ws.mergePeerStats(previous,result,single?index:undefined,fetchedAt);
    const info=ws.metaFor(dir);
    ws.ensure(info.binding===binding&&info.scope===scope,'关联题目已变化，请重新读取。');
    peerCooldowns.set(keyFor(peerStats.blocks[single?index:peerStats.currentIndex].markingBlockAttrId),cooldownUntil);
    ws.update(dir,{peerStats,cloudProfileId:profileId});
    if(!cloudProfileId)send('cloudLinked',{id:info.id,profileId});
    if(!single)cloud.remember(profileId,peerStats.blocks[peerStats.currentIndex].teachers);
    return {peerStats,cooldownUntil,message:result.message};
  }finally{readingPeers=false;}
}
async function saveAs(name,content){
  const res=await dialog.showSaveDialog(main,{defaultPath:name,showOverwriteConfirmation:true});
  if(res.canceled)return false;
  fs.writeFileSync(res.filePath,content,{mode:0o600});return true;
}
async function call(op,b){
  const dir=b.id?resolveDir(b.id):null;
  if(dir&&['peerStats','capture','history','fetchImage','generateRubric','start','resumeAccount','review'].includes(op))ws.writable(ws.metaFor(dir));
  switch(op){
    case 'resident':return setResident(b.enabled);
    case 'codebuddyStatus':return accounts.status(usage);
    case 'accounts':return panel(b.id);
    case 'official':return shell.openExternal(b.engine==='codebuddy'?'https://www.codebuddy.cn/docs/ide/Account/usage':'https://www.doubao.com/');
    case 'refreshModels':return refreshModels(b);
    case 'init':return {version,...panel(),fullscreen:main.isFullScreen(),...catalogPayload(),list:list(),platform:process.platform,
      active:activeStatus(),
      components:{node:fs.existsSync(node),codebuddy:fs.existsSync(path.join(rt,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy')),doubao:fs.existsSync(path.join(rt,'doubao',isMac?'doubao':'doubao.exe'))}};
    case 'list':return list();
    case 'assist':return chatRequest(dir,b);
    case 'cancelAssist':cancelChat();return;
    case 'get':return snapshot(dir);
    case 'peerStats':return peerStats(dir,b);
    case 'image':return ws.imageData(dir,b.row);
    case 'folder':{
      const folder=dir?path.join(dir,({records:'records',papers:'papers',calibration:'calibration'})[b.what]||''):root;
      const err=await shell.openPath(folder);if(err)throw Error(err);
      return;
    }
    case 'export':{
      const m=ws.metaFor(dir);
      if(b.kind==='rubric')return saveAs('评分细则.json',JSON.stringify(m.job,null,2));
      if(b.kind==='report'){
        const scope=ws.currentScope(dir,m);ws.ensure(/^[a-f0-9]{64}$/.test(scope),'题目无效。');
        const audit=ws.json(path.join(dir,'records',scope+'-audit.json'));
        ws.ensure(audit,'还没有抽查记录。');
        return saveAs('抽查报告.md',require('../engine/audit.cjs').report(audit,ws.json(path.join(dir,'records',scope+'.json'),[])));
      }
      if(b.kind==='filtered'){
        ws.ensure(Array.isArray(b.selection),'请先筛选答卷。');
        return saveAs('筛选答卷.csv',ws.csv(dir,b.trial===true,b.selection));
      }
      return saveAs(b.kind==='trial'?'试评记录.csv':'阅卷成绩.csv',ws.csv(dir,b.kind==='trial'));
    }
    case 'cloudProfiles':return cloud.profiles();
    case 'openCloud':
      ws.ensure(!changing&&(!b.profileId||b.profileId===cloud.state().profileId),'当前教师或页面已变化，请重新打开。');
      cloud.open(b.key);return;
    case 'online':return cloud.state();
    case 'pickTask':
      ws.ensure(!changing&&(!b.profileId||b.profileId===cloud.state().profileId),'教师档案已切换，请重新选择考试。');
      return cloud.pick(b.index,b.calm);
    case 'cbTerms':return shell.openExternal(b.privacy===true?
      'https://privacy.qq.com/document/preview/284d799a07164d09bfc7cedd0ec3e089':
      'https://cloud.tencent.com/document/product/301/106125');
    case 'authKey':if(login?.connected&&typeof b.key==='string'&&b.key.length<8192)login.send({type:'key',data:b.key});return;
    case 'authClose':endLogin();return;
    case 'cancelCloudSave':cloud.cancelSave(b.profileId);return;
    case 'answer':if(active?.question?.id===b.token&&active.proc.connected){active.question=null;active.proc.send({type:'reply',id:b.token,value:String(b.value||'')});}return;
    case 'stop':stop();return;
    case 'cancelMaterials':cancelMaterials();return;
    case 'review':{
      const meta=ws.metaFor(dir);
      ws.ensure(identity({job:['probe','check','calibrate'].includes(b.mode)?meta.job:b.job,settings:b.settings})===identity({job:meta.job,settings:{...require('../engine/scoring.js').defaults,trialCount:10,...meta.settings}}),'当前设置与已保存的细则不一致，请重新核对。');
      return approval(meta,b.mode,b.proposal);
    }
  }
  ws.ensure(!active&&!changing,'当前任务进行中，请稍候。');
  ws.ensure(!readingPeers||op==='save','正在读取同组进度，请稍候。');
  changing=true;
  try{
    switch(op){
      case 'exportJob':case 'importJob':case 'promoteJob':{
        ws.ensure(!businessBusy(),'请先结束当前任务，再迁移作业。');
        const filters=[{name:'作业备份包 (.autograde.zip)',extensions:['zip']}];
        if(op==='exportJob'){
          const {exam,question}=ws.metaFor(dir).job;
          const name=(exam+'-'+question).replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').slice(0,120);
          const res=await dialog.showSaveDialog(main,{title:'导出备份包',defaultPath:name+'.autograde.zip',filters,showOverwriteConfirmation:true});
          if(res.canceled)return;
          ws.ensure(/\.zip$/i.test(res.filePath),'请使用 .autograde.zip 扩展名。');
          archive.exportJob(dir,res.filePath);
          return res.filePath;
        }
        if(op==='promoteJob'){
          const {exam,question}=ws.summary(dir);
          const res=await dialog.showMessageBox(main,{type:'warning',message:'设为唯一可写主本？',
            detail:exam+' · '+question+' 题。原主本将变为只读。两份记录不会合并，在线作业需要重新核对提交。',
            buttons:['取消','设为主本'],cancelId:0,defaultId:0});
          if(res.response!==1)return;
          archive.promoteJob(dir);
          return snapshot(dir);
        }
        const res=await dialog.showOpenDialog(main,{title:'导入作业包',properties:['openFile'],filters});
        if(res.canceled)return;
        const file=res.filePaths[0],preview=archive.inspectArchive(file,root);
        const {exam,question,checked,progress,conflict,pendingCount,teacherPending}=preview;
        ws.ensure(conflict!=='identical','已有相同作业，无需重复导入。');
        const detail=[exam+' · 第 '+question+' 题','本机已核对 '+checked+' 份'+(progress?'，已阅 '+progress.count+' / '+progress.total+' 份':''),
          conflict?'同题作业的进度或内容不同，将导入为只读复查副本。':'将新建独立作业，保留原有记录。',
          pendingCount||teacherPending?'仍有待核提交或改分。请先核对，不能领新卷。':'',
          '仅导入可信来源的作业包。'].filter(Boolean).join('\n');
        const answer=await dialog.showMessageBox(main,{message:'确认导入作业包？',detail,buttons:['取消',conflict?'导入只读副本':'导入作业'],cancelId:0,defaultId:0});
        if(answer.response!==1)return;
        return snapshot(archive.importJob(file,root,{preview}).dir);
      }
      case 'autoSwitch':return ws.autoSwitchPreference(app.getPath('userData'),b.enabled);
      case 'switchCodebuddy':
        ws.ensure(!businessBusy()&&Object.keys(b).length===1&&typeof b.profileId==='string','请结束当前操作后选择已保存的账号。');
        await changeAccount('switch',{profileId:b.profileId});
        send('usageChanged');
        return accounts.status(usage);
      case 'accountChange':case 'resumeAccount':case 'testProfile':{
        ws.ensure(!login&&!chat&&!preparation,'请等当前登录或模型请求结束。');
        if(op==='testProfile')return await testProfile(b.profileId,b.id);
        if(op==='accountChange'){
          await changeAccount(b.action,b);
          return panel(b.id);
        }
        ws.ensure(resume&&resume.id===b.id&&resume.token===b.token,'请重新确认续批范围。');
        await resumeWith(dir,resume,b.profileId,new Set());
        return panel(b.id);
      }
      case 'reviewed':return ws.markReviewed(dir,b.paperId,b.value);
      case 'cleanLogs':return ws.cleanLogs(list().map(job=>resolveDir(job.id)));
      case 'parseReference':return await prepareMaterials('parse',b);
      case 'generateRubric':{
        const data=ws.metaFor(dir);
        ws.ensure(data.kind==='istudyway'&&data.binding&&data.binding===b.binding&&b.allowed===true,'请关联本题并确认使用所选材料。');
        const current=snapshot(dir);
        ws.ensure(!current.rows.length&&!current.pendingCount&&!current.audit&&!current.revision,'已有批阅记录，请直接在「评分细则」中编辑。改动不会自动修改已交成绩。');
        const stamp=fingerprint(data);
        const result=await prepareMaterials('generate',{dir,stamp,input:b.input});
        ws.ensure(fingerprint(ws.metaFor(dir))===stamp,'作业已更改，请重新生成。');
        return result;
      }
      case 'create':{
        ws.ensure(['local','istudyway','demo'].includes(b.kind),'未知作业类型。');
        const d=b.kind==='demo'?demo.create(root):ws.init(root,b.kind);
        return snapshot(d);
      }
      case 'save':{
        const proposed=[b.job,b.settings];
        ws.ensure(JSON.stringify(proposed)===JSON.stringify(safe(proposed)),'作业中含有疑似密钥，请移除后再保存。');
        ws.saveJob(dir,b.job,b.settings,b.final);return snapshot(dir);
      }
      case 'importRubric':{
        const res=await dialog.showOpenDialog(main,{properties:['openFile'],filters:[{name:'评分细则',extensions:['json']}]});
        if(res.canceled)return null;
        ws.ensure(fs.statSync(res.filePaths[0]).size<1500000,'评分细则文件过大。');
        const from=load(res.filePaths[0]);delete from.model;delete from.effort;
        return from;
      }
      case 'select':case 'drop':case 'directory':{
        let paths=b.paths;
        if(op!=='drop'){
          const res=await dialog.showOpenDialog(main,{title:'选择答卷图片',properties:op==='directory'?['openDirectory']:['openFile','multiSelections'],filters:[{name:'答卷图片',extensions:['png','jpg','jpeg']}]});
          if(res.canceled)return null;
          paths=res.filePaths;
          if(op==='directory')paths=fs.readdirSync(paths[0]).filter(f=>!f.startsWith('.')&&/\.(jpe?g|png)$/i.test(f)).map(f=>path.join(res.filePaths[0],f));
        }
        ws.ensure(paths?.length,'请先选择 PNG 或 JPG 答卷图片。');
        const d=dir||ws.init(root,'local');
        await ws.addPapers(d,paths);return snapshot(d);
      }
      case 'remove':ws.removePaper(dir,b.file);return snapshot(dir);
      case 'trash':{
        const m=ws.summary(dir);
        const res=await dialog.showMessageBox(main,{type:'warning',message:'移至废纸篓或回收站？',detail:m.exam+' 的作业副本、细则和本地记录都会移走，原始文件与平台成绩保持不变。',buttons:['取消','移走作业'],cancelId:0,defaultId:0});
        if(res.response===1){await shell.trashItem(dir);return true;}return false;
      }
      case 'auth':auth(b.engine,b.terminal===true,b.switching===true);return;
      case 'switchCloudProfile':
        ws.ensure(Object.keys(b).length===1&&typeof b.profileId==='string','请选择已保存的教师档案。');
        return await cloud.change('switch',b);
      case 'createCloudProfile':return await cloud.change('create',b);
      case 'renameCloudProfile':return await cloud.change('rename',b);
      case 'removeCloudProfile':return await cloud.change('remove',b);
      case 'saveCloudAccount':await cloud.saveAccount(b);return;
      case 'forgetCloudAccount':cloud.forgetAccount(b.profileId);return;
      case 'clearCloud':return await cloud.change('clear',b);
      case 'cloudList':return await cloud.readList();
      case 'capture':
        ws.ensure(!b.profileId||b.profileId===cloud.state().profileId,'教师档案已切换，请重新关联题目。');
        return await capture(dir);
      case 'history':return await cloudHistory(dir);
      case 'fetchImage':{
        const meta=ws.metaFor(dir);
        ws.ensure(meta.binding&&/^[0-9a-f]{64}$/.test(b.paper),'请选择一份已阅答卷。');
        const paper=await lockPaper(dir,meta);
        const resp=await paper.page('fetchImage',{id:b.paper});
        return resp.pngs;
      }
      case 'start':{
        const proposal=b.mode==='teacher'&&b.paperId!==undefined?{paperId:b.paperId,score:b.score,phrase:b.phrase}:b.proposal;
        if(b.mode==='teacher'&&proposal){
          const s=snapshot(dir);
          ws.ensure(!preparation&&!chat&&s.count>0&&s.count<=s.total&&!s.pendingCount&&!s.revision&&!s.teacherPending,'请等任务结束并核对提交后再改分。');
          const r=s.rows.find(r=>r.id===proposal.paperId);
          ws.ensure(r,'缺少本机正式记录，请前往平台人工处理。');
          ws.ensure(proposal.phrase===require('../engine/review.js').phrase(r.score,proposal.score),'原分或新分已变化，请重新确认。');
        }
        const meta=ws.metaFor(dir);
        const paper=meta.kind==='istudyway'&&!['check','probe','calibrate'].includes(b.mode)?await lockPaper(dir,meta):null;
        run(dir,b.mode,b.ok,b.review,proposal,paper);return;
      }
      default:throw Error('不支持的操作。');
    }
  }finally{changing=false;}
}
function setResident(enabled,persist=true){
  const created=enabled&&!tray;
  if(created){
    const icon=nativeImage.createFromPath(path.join(__dirname,'ui/assets/school-crest.png'));
    if(icon.isEmpty())throw Error('无法加载托盘图标。');
    tray=new Tray(icon.resize({width:isMac?18:24}));
    tray.setToolTip('自动阅卷');
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'显示主窗口',click:toFront},
      {label:'查看阅卷进度',click:()=>{cloud.hide();toFront();send('showProgress');}},
      {type:'separator'},{label:'彻底退出',click:()=>app.quit()}
    ]));
    tray.on('click',toFront);
  }
  try{
    if(persist)ws.residentPreference(app.getPath('userData'),enabled);
    resident=enabled;
  }finally{
    if(!resident){tray?.destroy();tray=null;}
  }
  return resident;
}
async function start(){
  const home=app.getPath('userData');
  root=path.join(home,'jobs');ws.mkdir(root);
  accounts=require('./codebuddy-accounts.cjs').accountStore(home,safeStorage);
  await accounts.load().catch(()=>{}); // Locked vault is visible and blocks CodeBuddy launches only.
  usage=require('../orchestrator/usage-ledger.cjs').ledger(home,()=>send('notice','用量账本读写失败，统计可能不完整。'));
  if(!isMac)app.setAppUserModelId('cn.yusheng.autograding');
  main=new BrowserWindow({width:1360,height:910,minWidth:960,minHeight:675,title:'自动阅卷',icon:cloud.windowIcon,show:false,backgroundColor:'#eaf1f6',autoHideMenuBar:true,
    titleBarStyle:isMac?'hiddenInset':'default',trafficLightPosition:isMac?{x:24,y:40}:undefined,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,preload:path.join(__dirname,'preload.cjs'),webviewTag:false}});
  main.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  main.webContents.on('will-navigate',e=>e.preventDefault());
  main.webContents.session.setPermissionRequestHandler((w,p,cb)=>cb(false));
  ipcMain.handle('desk',async(e,op,b={})=>{
    if(e.sender!==main.webContents||e.senderFrame!==main.webContents.mainFrame)throw Error('无权访问。');
    try{return {value:safe(await call(op,b))}} catch(err){return {error:redact(accounts.mask(err.message))};}
  });
  cloud.register(send,captureNow=>{toFront();if(captureNow)send('capture',cloud.state().profileId)},businessBusy,main,matchLegacy);
  let bridge;
  try{
    bridge=await require('./agent-bridge.cjs').start({version,cloud,call:async(...args)=>safe(await call(...args)),status:()=>({active:activeStatus(),lastFinished})});
  }catch{
    main.once('ready-to-show',()=>send('notice','本机控台未开启，请检查路径及权限。'));
  }
  app.once('will-quit',()=>bridge?.close());
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(isMac?[{role:'appMenu'}]:[]),
    {label:'文件',submenu:[{label:'返回刚才的页面',accelerator:'CmdOrCtrl+1',click:()=>{if(main.isFullScreen())main.setFullScreen(false);cloud.hide();toFront();}},{label:'智慧教育云',accelerator:'CmdOrCtrl+2',click:()=>{if(!login&&!preparation)send('showCloud');}},{type:'separator'},{role:'close',label:'关闭窗口'}]},
    {label:'编辑',submenu:['undo','redo','cut','copy','paste','selectAll'].map(role=>({role}))},
    {label:'视图',submenu:[...['resetZoom','zoomIn','zoomOut'].map(role=>({role})),{type:'separator'},
      {label:'切换全屏',accelerator:isMac?'Control+Command+F':'F11',click:()=>main.setFullScreen(!main.isFullScreen())},
      {label:'退出全屏',click:()=>{if(main.isFullScreen())main.setFullScreen(false);}}]},{role:'windowMenu'}]));
  main.on('app-command',(_,key)=>{if(key==='browser-backward'||key==='browser-forward')send('navigateHistory',key==='browser-forward'?'forward':'back');});
  main.on('swipe',(_,dir)=>{if(dir==='left'||dir==='right')send('navigateHistory',dir==='right'?'forward':'back');});
  main.once('ready-to-show',()=>{main.show();cloud.restore()});
  try{if(ws.residentPreference(home))setResident(true,false);}
  catch{main.once('ready-to-show',()=>send('notice','托盘未能启动，本次关闭窗口将退出。'));}
  app.on('activate',()=>{if(!main.isDestroyed())toFront();});
  app.on('before-quit',()=>{quitting=true;});
  app.once('will-quit',()=>{tray?.destroy();usage.flush();});
  let closing=false,flushed=false;
  main.on('close',async e=>{
    if(flushed)return;
    if(resident&&!quitting){e.preventDefault();main.hide();return;}
    if(closing){e.preventDefault();return;}
    if(active||preparation){
      e.preventDefault();if(inDialog)return;inDialog=true;
      const res=await dialog.showMessageBox(main,{message:'任务仍在进行',detail:preparation?'中止材料处理将丢弃本次生成结果。':'停止后请核对已经发出的提交。',buttons:['继续运行','停止并退出'],cancelId:0,defaultId:0});
      inDialog=false;if(res.response!==1)quitting=false;
      if(res.response===1){quitting=true;if(active)stop();else if(preparation)cancelMaterials();else app.quit();}
    }else{
      e.preventDefault();closing=true;bridge?.close();cancelChat();endLogin();cloud.cancelSave();
      usage.flush();await cloud.flush();
      cloud.close();flushed=true;if(!main.isDestroyed())main.close();
    }
  });
  main.on('closed',()=>app.quit());
  main.loadFile(path.join(__dirname,'ui','index.html'));
}
if(!app.requestSingleInstanceLock())app.quit();
else{app.on('second-instance',()=>{if(main)toFront()});app.whenReady().then(start);}
