'use strict';
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {acquireLock,runCalibrate}=require('../grade.cjs');
const {load,identity,draft,confirm,approved}=require('../engine/policy.cjs');
const {detect,connect}=require('../engine/bridge.cjs');
const {modelAgent}=require('../engine/grading.cjs');
const {run}=require('../engine/runner.cjs');
const {revise,teacher}=require('../engine/post-actions.cjs');
const {voidBatch}=require('../engine/records.cjs');
const localSource=require('../engine/local-source.cjs');
const {handleExchangePacket}=require('../orchestrator/session.cjs');
const {configureConcurrency}=require('../orchestrator/cli-runner.cjs');
const {resolveModelCliId}=require('../orchestrator/config.cjs');
const {cmdCheckEnv,cmdProbeConcurrency}=require('../orchestrator/diagnostics.cjs');
const ws=require('./workspace.cjs'),demo=require('./demo.cjs');

const operations=['trial','once','full','audit','verify','revision','teacher','void','recalculate','calibrate','check','probe'];
const rating=['trial','once','full','audit','revision','recalculate'];
async function execute({dir:home,mode,ack,proposal},rpc,stop,notify=()=>{}) {
  ws.ensure(operations.includes(mode),'操作无效。');
  const dir=path.join(home,'records');
  const data=ws.metaFor(home);
  const {settings:original,kind}=data;
  const cfg=mode==='recalculate'&&proposal?{...original,...require('../engine/scoring.js').normalize(proposal)}:original;
  const {engine,model,effort,sentinel:sentinelMode,batch:n,chunk:chunkSize,lanes}=cfg;
  const mergeMode=require('../engine/scoring.js').mode(cfg);
  const sample=kind==='demo', online=kind==='istudyway', diagnostic=['check','probe'].includes(mode);
  ws.ensure(!sample||!['probe','check','revision','recalculate','calibrate'].includes(mode),'体验作业不支持这项操作。');
  if(rating.includes(mode)||diagnostic) {
    ws.validateOptions(cfg,!sample);
    ws.ensure(ack===identity({job:data.job,cfg:original,mode,proposal}),'请核对本次细则与操作范围。');
  }
  if(sample) ws.ensure(identity(data.job)===identity(demo.rubric),'样卷细则已改变。');
  acquireLock(dir);
  const cliId=mode!=='recalculate'&&!sample&&(diagnostic||rating.includes(mode))?resolveModelCliId(engine,model):null;
  if(cliId) configureConcurrency(lanes);
  if(mode==='check') return cmdCheckEnv(engine,model,cliId,effort,path.resolve(__dirname,'../grade.cjs'));
  if(mode==='probe') return cmdProbeConcurrency(engine,model,cliId,effort,[...new Set([Math.min(4,lanes),lanes])],chunkSize,path.join(dir,'concurrency-probe.json'),{cooldownSec:20,laneTimeout:110,p95Limit:95,hedgeAfter:60});
  const request=async(op,arg={})=>{
    if (op!=='discard' && op!=='history') stop.throwIfAborted();
    const result=await rpc('page',{op,arg:{...arg,scope:data.scope,binding:data.binding}});
    if(result?.error)throw Object.assign(Error(result.error),{notSent:!!result.notSent});
    if(op==='read') for(const row of result.rows) row.png??=row.pngs?.[0];
    return result;
  };
  if(mode==='calibrate'){
    ws.ensure(online && data.binding,'请在平台中进入题目，并先读取题目。');
    return runCalibrate({page:request},{calibrateCount:6},home);
  }
  const file=path.join(home,'job.json'), job=load(file), jobHash=identity(job);
  ws.ensure(data.validated && jobHash===identity(ws.checkJob(home,data.job)),'作业已更改，请重新核对细则。');
  ws.ensure(online=== (job.source==='istudyway') && (!online || data.binding),'请关联正确的在线题目。');
  const source=online?{page:request}:localSource(dir,job);
  const {question,block,maxScore,step}=job;
  const target={question,block,maxScore,step},owner=crypto.randomUUID();
  const auditOptions=require('../engine/scoring.js').auditOptions(cfg);
  const {auditRate}=auditOptions;
  // Existing policy IDs include the original sampling rate. Preserve that
  // input for the ID only. Every audit uses the newly confirmed settings.
  const scope=ws.currentScope(home,data);
  ws.ensure(/^[a-f0-9]{64}$/.test(scope),'请先核对当前题目。');
  const prior=ws.json(path.join(dir,scope+'-approval.json'));
  // Early receipts kept the percentage only in the human-readable rule.
  const legacyRate=prior?.rules?.match(/抽查比例\s*(\d+)%/)?.[1];
  const formalRate=prior?.formalRate??prior?.auditRate??(legacyRate?Number(legacyRate)/100:auditRate);
  const call=async(op,arg={})=>{
    if(!['history','discard'].includes(op)){
      stop.throwIfAborted();
      ws.ensure(identity(load(file))===jobHash,'执行期间细则已变。');
    }
    const value=await source.page(op,{...arg,target,owner});
    if((op==='info'||op==='history')&&value.scope){
      ws.ensure(value.scope===ws.currentScope(home,data) && (!online || value.binding===data.binding),'题目或教师已变。');
      const progress={count:value.count,total:value.total};
      ws.update(home,{progress});notify('progress',progress);
    }
    return {...value,demo:sample,jobHash,step,maxScore,scoring:{engine,model,effort},mergeMode,sentinelMode,auditRate,formalRate,auditOptions};
  };
  const meta=await call('info');
  const page=(op,arg)=>call(op,{...arg,scope:meta.scope,binding:meta.binding});
  const input={question:async (prompt,extra)=>{
    stop.throwIfAborted();
    const answer=await rpc('question',{prompt,...extra});
    stop.throwIfAborted();
    return String(answer||'');
  }};
  const activity=require('./task-progress.cjs').taskProgress(mode,notify);
  const common={dir,page,input,stop,keepTrialImages:online&&mode==='trial',n,chunkSize,mergeMode,sentinelMode,auditRate,auditOptions,activity};
  if(mode==='verify') return run({...common,limit:-1});
  if(mode==='void') return voidBatch(common);
  if(mode==='teacher') return teacher(common);
  const pol=draft(dir,meta);
  const base=path.join(dir,meta.scope);
  const audit=ws.json(base+'-audit.json');
  if(audit && mode!=='recalculate' && audit.policy!==pol.id) throw Error('已进入抽查，请恢复开评时的模型、细则和批阅给分规则。');
  const checked=ws.json(base+'.json',[]).filter(x=>x.state==='已核对');
  if(!['revision','recalculate'].includes(mode)) ws.ensure(!checked.some(b=>b.policy!==pol.id),'评分设置或细则已变，请恢复原设置，或先进行变更回评。');
  if(mode==='revision')ws.ensure(!audit,'已开始抽查，不能变更细则回评。');
  const previous=ws.json(base+'-revision.json');
  if(previous)ws.ensure(mode===(previous.recalculate?'recalculate':'revision')&&pol.id===previous.policy,
    previous.recalculate?'请恢复原设置并点「继续重算」。':'请恢复原设置并点「按新标准重评」。');
  if(!online && !data.sealed) ws.update(home,{sealed:true});
  // The application supplied a job-, settings- and operation-bound acknowledgement above.
  const receipt={question:async()=> '确认 '+pol.id.slice(0,8)};
  if(mode==='recalculate')return revise({...common,recalculate:true,approveRules:async()=>{await confirm(dir,meta,receipt);ws.update(home,{settings:cfg});}});
  await confirm(dir,meta,receipt);
  approved(dir,meta);
  let prepare,score;
  if(sample){
    console.log('体验模式 · 仅重放固定样卷评分，未连接云服务。');
    score=demo.scorer(home);
  }else{
    const channel=detect({model,effort});
    const logs=path.join(dir,'commander_logs'); ws.mkdir(logs);
    channel.dispatch=(req,signal)=>handleExchangePacket(req,job,engine,model,cliId,effort,logs,60,signal);
    let ready;
    prepare=()=>ready??=connect(channel,dir,stop);
    score=async(role,rows,signal,policy,opts)=>{
      await prepare();signal.throwIfAborted();
      return modelAgent(channel,signal,policy,base+'-models.jsonl')(role,rows,opts);
    };
  }
  if(mode==='revision') return revise({...common,score,prepare});
  const limits=cfg.limit==='all'?{}:{[cfg.limit]:cfg.quantity};
  // Do not claim a second wave of papers while the platform clock is running.
  const cap=online&&['trial','once','full'].includes(mode)?require('./ui/advice.js').batchSize(cfg):n;
  if(cap<n)console.log('为避免排队超时，本次每批最多领 '+cap+' 份。');
  const pilot=sample?null:require('../engine/pilot.cjs').config({...cfg,cliId});
  const sessionState={n:cap,consecutiveTimeouts:0,trialImages:new Set()};
  for(let attempt=0;;attempt++){
    try{
      await run({...common,score,prepare,pilot,...limits,auditAtLimit:mode==='full'&&cfg.limit!=='all'&&cfg.auditAtLimit===true,n:sessionState.n,sessionState,limit:{trial:0,once:1,full:Infinity,audit:-2}[mode]});
      return;
    } catch(e){
      if(mode!=='full'||e.code!=='RATING_TIMEOUT'||stop.aborted||attempt>=1)throw e;
      console.log('本批评分超时，未提交。3 秒后核对进度并重试（'+(attempt+1)+'/1）。');
      await require('node:timers/promises').setTimeout(3000,null,{signal:stop});
    }
  }
}
if(require.main===module){
  const controller=new AbortController();
  const queue=new Map();
  const send=(type,data)=>{if(process.connected)process.send({type,data});};
  const rpc=(type,body)=>new Promise((resolve,reject)=>{
    const id=crypto.randomUUID();
    const timer=type==='page'?setTimeout(()=>{queue.delete(id);reject(Error('阅卷专窗响应超时，请查回后再继续。'));},120000):null;
    queue.set(id,{resolve,reject,timer});
    send(type,{id,...body});
  });
  function abort(){
    controller.abort();
    for(const [id,x] of queue) {clearTimeout(x.timer); x.reject(Error('已停止。'));queue.delete(id);}
  }
  process.on('disconnect',()=>{abort();setTimeout(()=>process.exit(1),700).unref();});
  process.on('message',async msg=>{
    if(msg.type==='stop') return abort();
    if(msg.type==='reply'){
      const p=queue.get(msg.id);if(!p)return;
      clearTimeout(p.timer);queue.delete(msg.id);
      return msg.error?p.reject(Error(msg.error)):p.resolve(msg.value);
    }
    if(msg.type!=='start')return;
    let result;
    try{
      const report=await execute(msg.data,rpc,controller.signal,send);
      result=msg.data.mode==='probe'?{ok:true,probe:report}:{ok:true,cancelled:report?.cancelled===true};
    }
    catch(e){result={ok:false,error:e.message};}
    if(controller.signal.aborted)result={ok:false,stopped:true,error:'已停止。已发出的提交请查回核对。'};
    if(process.connected)process.send({type:'result',data:result},()=>process.exit(result.ok?0:1));
    else process.exit(1);
  });
}
module.exports={execute,operations,rating};
