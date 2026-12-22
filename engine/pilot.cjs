'use strict';
const reviewRules=require('./review.js');
// A trial can only read images and check progress. It never receives a submit callback.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {identity,hash}=require('./policy.cjs');
const {save,done}=require('./records.cjs');
const {screenAndGrade}=require('./grading.cjs');
const {timing,timingVersion,downloadSeconds}=require('./timing.cjs');
const {mode,thresholds,isSingle}=require('./scoring.js');
const version=1, validity=24*3600000;
const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
const load=file=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
const config=({engine,serviceRoute,model,effort,batch,chunk,lanes,trialCount=10,sentinel,split=false,cliId=null,hedgeAfter=60,...rules})=>
  ({engine,...(engine==='codebuddy'?{serviceRoute:serviceRoute||'internal'}:{}),model,effort,batch,chunk,lanes,trialCount,sentinel,split,cliId,hedgeAfter,mergeMode:mode(rules.mergeMode??rules)});
const keys=c=>[c.engine,c.model,c.effort,c.batch,c.chunk,c.lanes,c.trialCount,c.sentinel,c.split,c.cliId,c.hedgeAfter??60,c.mergeMode,c.serviceRoute||'internal'];
function validate(c){
  mode(c.mergeMode);
  assert(Number.isInteger(c.trialCount)&&c.trialCount>=10&&c.trialCount<=20,'试评份数请填 10 到 20 之间的整数。');
  assert(Number.isInteger(c.lanes)&&c.lanes>=1&&c.lanes<=24,'并发数请填 1 到 24 之间的整数。');
}
const fmt=c=>c.model+' · '+c.effort+'，并发 '+c.lanes+'，每批 '+c.batch+' 份，每次看 '+c.chunk+' 份';
const reportPath=(dir,scope)=>path.join(dir,scope+'-pilot.json');
const sampleTag=i=>identity([i.scope,i.binding,i.count,i.total,i.checksum]);
const recent=(r,now=Date.now())=>r?.version===version&&now>=r.time&&now-r.time<=validity;
const fresh=(r,now)=>recent(r,now)&&r.timingVersion===timingVersion&&!isSingle(r.config?.mergeMode);
const read=(dir,scope)=>load(reportPath(dir,scope));
// Only compare complete trials with identical inputs. Consistency is a warning signal,
// not an estimate of accuracy. Reliability is a hard constraint, throughput a tiebreaker.
function measure(records,count,budget,maxScore=null,limits=null){
  const {thirdGap}=thresholds(maxScore);
  const times=records.map(b=>b.seconds).sort((a,b)=>a-b);
  const all=records.flatMap(b=>b.result);
  const held=all.filter(x=>x.hold||!Number.isFinite(x.score)).length;
  const pairs=all.filter(x=>Number.isFinite(x.a?.total)&&Number.isFinite(x.b?.total));
  const gaps=pairs.map(x=>Math.abs(x.a.total-x.b.total));
  const disputed=gaps.filter(x=>x>thirdGap).length;
  const warn=all.filter(x=>reviewRules.warning(x,null,maxScore,limits)).length;
  const batches=records.map(b=>({size:b.result.length,seconds:+b.seconds.toFixed(1),
    third:b.result.filter(r=>r.c).length,overBudget:b.seconds>=budget}));
  const thirds=pairs.length?all.filter(x=>x.c).length:0;
  const overBudget=times.filter(x=>x>=budget).length;
  const p95=times[Math.ceil(times.length*.95)-1]??0;
  const elapsed=times.reduce((s,x)=>s+x,0);
  const flags=all.filter(x=>x.sentinelFlag).length;
  return {overBudget,warn,thirdGap,timing:batches,count:all.length,requested:count,held,thirds,flags,disputed,batches:times.length,
    meanGap:gaps.length?+(gaps.reduce((a,b)=>a+b,0)/gaps.length).toFixed(2):null,
    budget:+budget.toFixed(1),p95:Math.ceil(p95),perMinute:elapsed?+(60*all.length/elapsed).toFixed(2):0};
}
function decision(metrics,c,problem=''){
  const {count,requested,held,p95,budget,disputed,thirds}=metrics;
  const slow=metrics.overBudget>0||p95>budget*.8||problem==='timeout',unstable=['error','limited'].includes(problem);
  const uncertain=disputed>count*.3||thirds>count*.5;
  const reasons=[];
  if(problem)reasons.push(({timeout:'有一批没能在限时内评完',limited:'请求过多，请稍后降低并发重试',error:'评分服务未完成本次试评',stopped:'试评已停止',offline:'仅用已保存的答卷复试，尚未在线核对进度',changed:'平台进度发生了变化'})[problem]||'试评未完成');
  if(count!==requested)reasons.push('只评了 '+count+' / '+requested+' 份');
  if(held)reasons.push(held+' 份无法定分，请先看原卷');
  if(metrics.overBudget)reasons.push(metrics.overBudget+' 批超过正式阅卷的时间限制');
  else if(slow)reasons.push('剩给重试的时间太少');
  if(uncertain)reasons.push('两次评分分歧较多，请核对分差大的答卷和细则');
  const candidate={...c};
  const models=require('../orchestrator/model-catalog.cjs').getCatalog(undefined,c.serviceRoute)[c.engine]?.models;
  const tryModel=name=>{
    const model=models?.find(m=>m.name===name);
    if(model){candidate.model=name;candidate.cliId=model.cliId;}
  };
  if(slow||unstable){
    candidate.chunk=1;
    candidate.batch=Math.max(1,Math.floor(c.batch/2));
    candidate.lanes=Math.max(2,Math.min(c.lanes,2*candidate.batch));
    if(!uncertain&&!held&&slow&&(c.batch===1||metrics.overBudget>=2)&&c.chunk===1&&c.lanes>=2&&c.effort!=='high'&&['doubao','codebuddy'].includes(c.engine))
      candidate.effort=c.effort==='max'&&c.engine==='doubao'?'xhigh':'high';
    else if(slow&&!uncertain&&!held&&c.batch===1&&c.lanes>=2&&c.effort==='high'&&c.model!=='DeepSeek V4.1 Flash')
      tryModel('DeepSeek V4.1 Flash');
  }else if(uncertain||held){
    candidate.chunk=1;
    if(c.effort==='max'||c.model==='Hy4')tryModel(c.engine==='doubao'?'DeepSeek V4 Pro':'GLM 5.4');
    if(candidate.model!=='Hy4'&&models)candidate.effort='max';
    candidate.batch=Math.min(2,c.batch);candidate.lanes=2*candidate.batch;
  }
  const efforts=models?.find(m=>m.name===candidate.model)?.efforts;
  if(efforts&&!efforts.includes(candidate.effort))candidate.effort=uncertain||held?efforts.at(-1):efforts[0];
  const ready=!reasons.length&&count>0&&Number.isFinite(p95)&&Number.isFinite(budget)&&budget>=45;
  const success='全部完成，耗时和分歧在建议范围内。';
  return {ready,candidate,reason:ready?success+'请抽看原卷后决定是否提交。':reasons.join('。')+'。'};
}
function best(list){
  const latest=new Map(list.map(r=>[identity(keys(r.config)),r]));
  return [...latest.values()].filter(x=>x.ready&&fresh(x)).sort((a,b)=>a.metrics.disputed-b.metrics.disputed||
    a.metrics.meanGap-b.metrics.meanGap||a.metrics.thirds-b.metrics.thirds||
    (a.metrics.warn||0)-(b.metrics.warn||0)||b.metrics.perMinute-a.metrics.perMinute||b.time-a.time)[0];
}
function explain(r,lastRun){
  if(r.problem!=='offline')return r.reason;
  const subsequent=lastRun?.mode==='verify'&&lastRun.ok===true&&!lastRun.cancelled&&lastRun.at>r.time;
  const rest=String(r.reason||'').replace(/^仅用已保存的答卷复试，尚未在线核对进度。?/,'');
  return (subsequent?'复试后已单独核对平台进度。仍需在线完成试评。':'本轮只用了已保存的答卷，复试结束时未在线核对进度。')+rest;
}
function describe(r){
  const m=r.metrics;
  return '试评 '+m.count+' / '+m.requested+' 份，未提交。'+'三评 '+m.thirds+' 份，'+'待核 '+m.held+' 份，批次用时 P95 为 '+m.p95+' 秒。'+explain(r)+
    (r.ready?' 本次验证通过。':' 需重新试评。')+' 建议 '+fmt(r.recommendation)+'。';
}
function recommend(home){
  const dir=path.join(home,'records');
  const job=identity(require('./policy.cjs').load(path.join(home,'job.json')));
  const reports=(fs.existsSync(dir)?fs.readdirSync(dir):[]).filter(name=>/^[0-9a-f]{64}-pilot\.json$/.test(name))
    .map(name=>load(path.join(dir,name))).filter(r=>r.job===job&&r.metrics)
    .sort((a,b)=>b.time-a.time);
  const r=reports[0];
  assert(r,'本题和当前细则没有试评报告。请先运行 trial。');
  const choice=best(r.history);
  return {status:r.used?'本轮已使用':!fresh(r)?'报告已过期':r.ready?'已通过试评，开评时再核对进度':'需要复试',
    reason:explain(r),measured:r.config,metrics:r.metrics,compared:r.history.length,
    comparison:r.history.map(({ready,config,metrics})=>({ready,config,metrics})),
    summary:describe(r),
    recommendation:choice?.config||(fresh(r)&&!isSingle(r.candidate?.mergeMode)?r.candidate:null),verified:!!choice&&fresh(r)&&!r.used,
    rules:'只比较同一组答卷。未评完、有待定分、超时或分歧过多都要复试。通过后，依次比较分歧、三评和速度。更换配置后必须重新验证。'};
}
function matches(r,c){
  return !!r&&identity(keys(r.config))===identity(keys(c));
}
function verifiedTrial(r,info,policy,c,records){
  if(r?.ready!==true||!fresh(r)||r.job!==info.jobHash||r.policy!==policy.id||r.tag!==sampleTag(info)||!matches(r,c))return false;
  if(!Number.isInteger(r.n)||r.n<1||r.n>c.batch||!(r.download>=0)||r.metrics.budget!==+(timing(r.n).scoring-r.download).toFixed(1))return false;
  const rows=records.filter(x=>x.pilotId===r.id&&x.state==='试评');
  const items=rows.flatMap(b=>b.plan);
  const count=Math.min(c.trialCount,info.total-info.count);
  return r.digest===identity(rows)&&items.length===count&&new Set(items.map(x=>x.imgKey)).size===count&&
    r.metrics.count===count&&decision(measure(rows,count,r.metrics.budget,policy.adaptive===false?null:policy.maxScore,policy.limits),c).ready&&
    rows.every(x=>x.policy===policy.id&&x.binding===info.binding&&x.result.length===x.plan.length&&x.result.every(y=>y.a&&y.b&&!y.hold&&Number.isFinite(y.score)));
}
function canResume(r,{info,policy,config:c,records}){
  if(r?.used!==true||!fresh(r)||!policy||!(info.count>r.count&&info.count<info.total)||
    !Number.isInteger(c.batch)||c.batch<1||!(c.batch<=r.config?.batch))return false;
  // Reconstruct the original sample from the first verified submission. Older
  // batches under the same policy cannot vouch for a newly consumed trial.
  const first=records.find(b=>done(b)&&b.policy===policy.id&&b.binding===info.binding&&b.start===r.count);
  if(!first)return false;
  const original={...info,count:r.count,total:r.total,checksum:first.before};
  return verifiedTrial(r,original,policy,{...c,batch:r.config.batch},records);
}
function guard({dir,info,policy,config:c,records,log=console.log}){
  validate(c);
  const r=read(dir,info.scope);
  if(canResume(r,{info,policy,config:c,records})){
    log('沿用本轮已验证试评配置继续批阅剩余答卷。');
    return;
  }
  assert(!r?.used&&verifiedTrial(r,info,policy,c,records),
    '正式阅卷前，请按当前题目、细则和设置完成试评。未领新卷，未提交。');
  const initialLength=records.length;
  save(reportPath(dir,info.scope),{...r,used:true});
  // Only a classified service interruption before the first submission
  // releases this receipt. guard() rechecks the entire sample on next use.
  return () => {
    const current=read(dir,info.scope);
    if(current?.id===r.id && initialLength===records.length)
      save(reportPath(dir,info.scope),{...current,used:false});
  };
}
function saveImage(cache,row){
  const pngs=row.pngs?.length?row.pngs:[row.png];
  const pages=pngs.map(x=>{
    const bytes=Buffer.from(x.split(',')[1],'base64');
    const sha=hash(bytes),ext=bytes[0]===0x89?'.png':'.jpg';
    fs.writeFileSync(path.join(cache,sha+ext),bytes,{mode:0o600});
    return {sha,ext};
  });
  return {id:row.id,fingerprint:row.fingerprint,imgKey:hash(pngs.map(x=>x.split(',')[1]).join('|')),...pages[0],pages};
}
async function trial({dir,info,policy,config:c,n,call,judge,check,prepare,activity,stop,log,journal,images,used,readCachedPages}){
  validate(c);
  const tag=sampleTag(info),count=Math.min(c.trialCount,info.total-info.count);
  assert(n<=count||info.total-info.count===count,'请把每批份数调到试评总数以内，再开始试评。');
  const file=reportPath(dir,info.scope),previous=read(dir,info.scope);
  // Old reports cannot grant permission. An explicit new trial may replay
  // the unchanged measured batches and recheck progress under today's limits.
  const replay=previous?.metrics&&!previous.used&&!previous.problem&&previous.timingVersion!==timingVersion&&
    previous.digest===identity(journal.records.filter(b=>b.pilotId===previous.id));
  const resumable=previous&&recent(previous)&&(replay||!previous.metrics||['stopped','limited'].includes(previous.problem))&&
    previous.tag===tag&&previous.job===info.jobHash&&previous.policy===policy.id&&matches(previous,c);
  const id=resumable?previous.id:randomUUID();
  const cache=path.join(dir,info.scope+'-originals');
  const sampleFile=path.join(dir,info.scope+'-sample.json');
  const entry={version,timingVersion,id,tag,job:info.jobHash,policy:policy.id,config:c,count:info.count,total:info.total,time:resumable?previous.time:Date.now()};
  const pending={...entry,ready:false,reason:'试评尚未完成。保持设置不变，再点试评可从已保存的批次继续。'};
  // Images can be reused for an independent trial, timing recommendations cannot cross engines.
  const priorTrials=(previous?.history||[]).filter(x=>x.config?.engine===c.engine&&(x.config.serviceRoute||'internal')===(c.serviceRoute||'internal')&&fresh(x)).slice(-19);
  save(file,{...pending,pool:previous?.pool,history:priorTrials});
  activity?.begin('grading',count,false);
  stop.throwIfAborted();
  const old=load(sampleFile);
  if(prepare)await prepare();
  stop.throwIfAborted();
  let sample=old&&recent(old)&&old.tag===tag&&old.rows.length>=count?old:null;
  if(!sample){
    assert(!resumable||!journal.records.some(b=>b.pilotId===id),'试评样卷缺失或已过期，请检查本机作业。');
    assert(call,'没有可用的本机样卷，请在工作台重新试评。');
    log('读取 '+count+' 份试评样卷。成绩只保存在本机。');
    const snap=await call('read',{n:count,timing:timing(count),first:true,checksum:info.checksum});
    try{
      stop.throwIfAborted();
      assert(snap.count===info.count&&snap.rows.length===count,'平台返回的样卷不足，请刷新进度后重新试评。');
      fs.mkdirSync(cache,{recursive:true,mode:0o700});
      sample={version,tag,time:Date.now(),download:downloadSeconds(snap,count),
        rows:snap.rows.map(r=>saveImage(cache,r))};
    }finally{await call('discard',{lease:snap.lease});}
  }else log('使用相同的本机样卷重新独立评分，不重复领卷。');
  // Legacy samples recorded the remaining 180s lease less the 15s margin.
  const download=sample.download??(timing(2).scoring-sample.budget);
  const budget=timing(n).scoring-download;
  assert(download>=0&&Number.isFinite(budget)&&budget>=45,'领卷用时太长，请稍后重新试评。');
  const rows=sample.rows.slice(0,count);
  for(const r of rows){
    assert(r.id&&!used.has(r.id)&&!images.has(r.imgKey),'试评样卷重复或已评，请核对进度。');
    used.add(r.id);images.add(r.imgKey);
  }
  if(sample!==old)save(sampleFile,sample);
  const pool=identity([tag,info.jobHash,c.sentinel,c.mergeMode,rows.map(x=>[x.id,x.imgKey])]);
  const trials=previous?.pool===pool?priorTrials:[];
  const batches=resumable?journal.records.filter(b=>b.pilotId===id):[];
  let skip=0;
  for(const b of batches){
    assert(b.state==='试评'&&b.policy===policy.id&&b.binding===info.binding&&b.before===info.checksum&&
      b.result.every(y=>y.hold||y.a&&y.b)&&b.start===info.count+skip&&b.plan.length===Math.min(n,count-skip)&&b.result.length===b.plan.length&&
      b.plan.every((x,i)=>x.imgKey===rows[skip+i]?.imgKey&&x.id===rows[skip+i]?.id)&&Number.isFinite(b.seconds),
      '已保存的试评与本次答卷不一致，请核对记录。');
    skip+=b.plan.length;
  }
  save(file,{...pending,pool,history:trials});
  if(skip)log('已保存 '+skip+' 份试评。'+(skip<count?'从第 '+(skip+1)+' 份继续。':'正在核对进度。'));
  let problem='',failure;
  try{
    for(let offset=skip;offset<count;offset+=n){
      stop.throwIfAborted();
      check();
      const group=rows.slice(offset,offset+n);
      const inputs=group.map((r,i)=>{
        const pngs=readCachedPages(cache,r);
        assert(pngs&&hash(pngs.map(x=>x.split(',')[1]).join('|'))===r.imgKey,'试评图片缺失或已更改，请检查本机作业。');
        return {id:String(i+1).padStart(2,'0'),png:pngs[0],pngs,imgKey:r.imgKey};
      });
      const batch=activity?.batch(offset,group.length);
      const start=Date.now(),deadline=start+Math.floor(budget*1000);
      batch?.received(group.length,false,policy.source==='istudyway'?deadline:null);
      // The sample is already on disk. Allow a slow paper to finish for teacher review,
      // but measure against the *original* submission budget, including the third read.
      const limit=start+480000;
      const signal=AbortSignal.any([stop,AbortSignal.timeout(limit-start)]);
      const result=await screenAndGrade(inputs,(role,part)=>judge(role,part,signal,{phase:'trial',deadlineMs:limit,trial:true}),log,
        policy.limits,policy.step,c.split,{chunkSize:c.chunk,batchCap:n,adaptive:policy.adaptive,mergeMode:c.mergeMode,sentinelMode:c.sentinel,
          toleratePaperError:true,onRating:batch?.rating});
      stop.throwIfAborted();check();
      const seconds=(Date.now()-start)/1000;
      const record={pilotId:id,jobHash:info.jobHash,binding:info.binding,policy:policy.id,engine:c.engine,model:policy.model,effort:policy.effort,
        mergeMode:c.mergeMode,sentinelMode:c.sentinel,before:info.checksum,time:new Date().toISOString(),state:'试评',
        start:info.count+offset,plan:group.map((r,i)=>({...r,score:result[i].score})),result,seconds};
      journal.records.push(record);journal.save();batches.push(record);
      batch?.saved();
      log('试评完成 '+(offset+group.length)+' / '+count+' 份，本批 '+Math.ceil(seconds)+' 秒。');
      if(seconds>=budget)log('本批已超过正式阅卷限时。试评分仍会保存，不会提交。');
    }
    stop.throwIfAborted();check();
    if(!call)problem='offline';
    else if(sampleTag(await call('history'))!==tag)problem='changed';
    stop.throwIfAborted();check();
  }catch(e){
    failure=e;
    problem=stop.aborted?'stopped':e.reason||e.rateLimited||/429|限流|请求过多/i.test(e.message)?'limited':e.timedOut||/超时|aborted|timeout|限时/i.test(e.message+' '+e.name)?'timeout':'error';
  }
  const metrics=measure(batches,count,budget,policy.adaptive===false?null:policy.maxScore,policy.limits);
  const result=decision(metrics,c,problem);
  if(journal.records.some(done)){
    // A throughput recommendation must preserve the selected channel and rubric.
    const {engine,model,effort,cliId}=c;
    Object.assign(result.candidate,{engine,model,effort,cliId});
    if(!result.ready)result.reason+='已有正式成绩，保留原来的模型和思考强度。';
  }
  const history=[...trials,{time:entry.time,version,timingVersion,config:c,metrics,ready:result.ready}];
  const recommendation=best(history)?.config||result.candidate;
  const report={...entry,n,download,...result,problem,metrics,pool,history,recommendation,digest:identity(batches)};
  save(file,report);
  log(describe(report));
  if(failure)throw failure;
  return report;
}
module.exports={explain,recommend,config,validate,read,trial,guard,canResume,measure,decision,best,describe,fmt,reportPath,fresh,matches,saveImage};
