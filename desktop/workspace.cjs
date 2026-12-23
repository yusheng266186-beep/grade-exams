'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { imagePath, save, pending, done, effectiveScore, effectiveTeacher, mergedAudit } = require('../engine/records.cjs');
const { hash, load, identity } = require('../engine/policy.cjs');
const {publicInfo}=require('../orchestrator/cli-context.cjs');
const {getCatalog,modelInfo,ALLOWED_EFFORTS}=require('../orchestrator/model-catalog.cjs');

function catalogPayload(cacheFile,serviceRoute,components={}){
  const modelCatalog=getCatalog(cacheFile,serviceRoute);
  for(const engine of Object.keys(modelCatalog))if(components[engine]===false)delete modelCatalog[engine];
  const models=Object.fromEntries(Object.entries(modelCatalog).map(([engine,entry])=>[engine,entry.models.map(m=>m.name)]));
  return {models,modelCatalog};
}
const advice=require('./ui/advice.js');
const [,batch,chunk,lanes]=advice.presets[0];
const scoring=require('../engine/scoring.js');
const reviewRules=require('../engine/review.js');
const defaults = {...scoring.defaults,trialCount:10,engine:'',model:'',effort:'',batch,chunk,lanes,merge:'balanced',sentinel:'third',rate:25,limit:'all',quantity:0};
const emptyJob = {source:'local',exam:'',question:'',block:'',maxScore:10,step:1,prompt:'',answer:'',criteria:[{key:'',points:10,rule:''}]};
const hex = x => /^[0-9a-f]{64}$/.test(x);
const ensure = (ok, msg) => { if (!ok) throw Error(msg); };
const json = (f, fallback) => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'')) : fallback;
const mkdir = f => fs.mkdirSync(f, {recursive:true,mode:0o700});
const papers = dir => fs.readdirSync(path.join(dir,'papers')).filter(x => /^[a-z\d][a-z\d_-]*\.(png|jpe?g)$/i.test(x)).sort();
function validateOptions(cfg, requireEngine = true, serviceRoute, cacheFile) {
  const issue=advice.error(cfg);
  ensure(!issue,issue);
  scoring.normalize(cfg);scoring.auditOptions(cfg);
  ensure(cfg.merge && ['third','flag'].includes(cfg.sentinel) && ['all','until','leave'].includes(cfg.limit),'请核对合分与停批设置。');
  if (!requireEngine) return;
  const model=modelInfo(cfg.engine,cfg.model,cacheFile,serviceRoute);
  ensure(model&&ALLOWED_EFFORTS.includes(cfg.effort),'请先选择评分服务、模型和思考强度。');
  ensure(model.efforts.includes(cfg.effort),'当前模型支持的思考强度为 '+model.efforts.join('、')+'。');
  return model.cliId;
}
function checkJob(dir, data) {
  const file = path.join(dir, 'job.json');
  save(file+'.test',data);
  try { return load(file+'.test'); } finally { fs.rmSync(file+'.test',{force:true}); }
}
function metaFor(dir) {
  const info=json(path.join(dir,'desktop.json'));
  ensure(info, '没有找到作业信息。');
  return info;
}
function writable(meta){
  ensure(!meta.readOnly,'这是只读复查副本。请先确认将其设为唯一可写主本。');
}
function checkTask(dir,mode){
  const m=metaFor(dir);
  writable(m);
  if(mode==='verify'||mode==='void')return;
  const s=snapshot(dir);
  if(mode==='teacher'&&s.teacherPending)return;
  ensure(!s.pendingCount&&!s.teacherPending,'还有待核对的提交或改分，请先核对提交。');
  ensure(!s.revision||mode===(s.recalculating?'recalculate':'revision'),s.recalculating?'请先继续重算。':'请先完成上次重评。');
  ensure(!m.needsVerification||s.revision&&['revision','recalculate'].includes(mode),'请先关联原题并核对提交，再继续批阅。');
}
function update(dir, patch) {
  const data={...metaFor(dir),...patch,updated:Date.now()};
  save(path.join(dir,'desktop.json'),data);
  return data;
}
// Rebuild the allowlist at the persistence boundary. Per-block timestamps keep
// an on-demand lookup from changing the apparent age of the current question.
function mergePeerStats(previous, result, targetIndex, fetchedAt) {
  const invalid='监控数据已变化，请重新刷新本题同组进度。';
  const numeric=v=>Number.isFinite(v)?v:null;
  const label=v=>typeof v==='string'&&!/[@＠<>]|账号|帐号|工号|手机|电话|邮箱|\d(?:\D*\d){6}/.test(v)?v.slice(0,80):'';
  const single=targetIndex!==undefined;
  const {blocks,currentIndex,summaries}=result;
  ensure(Array.isArray(blocks)&&Number.isInteger(currentIndex)&&blocks[currentIndex]&&
    Array.isArray(summaries)&&summaries.length===blocks.length&&(!single||blocks.length===1),invalid);
  const clean=blocks.map(b=>{
    const {markingBlockAttrId,type}=b;
    ensure((Number.isSafeInteger(markingBlockAttrId)||typeof markingBlockAttrId==='string'&&/^[\w-]{1,128}$/.test(markingBlockAttrId))&&
      [1,2,3,4,'1','2','3','4'].includes(type)&&Array.isArray(b.teachers),invalid);
    return {blockName:label(b.blockName),nickName:label(b.nickName),blockNum:numeric(b.blockNum)??label(b.blockNum),
      blockScore:numeric(b.blockScore),distributeWay:numeric(b.distributeWay),type,markingBlockAttrId,
      completedCount:numeric(b.completedCount),totalCount:numeric(b.totalCount),
      teachers:b.teachers.map(t=>({teacherName:label(t.teacherName)&&/^[\p{L}\p{M} ·•.'-]{1,32}$/u.test(t.teacherName)?t.teacherName:'未署名',
        completedCount:numeric(t.completedCount),totalCount:numeric(t.totalCount),avgScore:numeric(t.avgScore),isMe:t.isMe===true}))};
  });
  const stats=summaries.map((s,i)=>({
    completedCount:clean[i].completedCount,totalCount:clean[i].totalCount,percent:numeric(s.percent),
    groupAvg:numeric(s.groupAvg),myAvg:numeric(s.myAvg),delta:numeric(s.delta),sampleCount:numeric(s.sampleCount),
    fetchedAt:i===currentIndex&&!result.message?fetchedAt:null
  }));
  if(!single)return {blocks:clean,currentIndex,summaries:stats,fetchedAt};
  const old=previous.blocks[targetIndex],next=clean[0];
  ensure(old&&old.markingBlockAttrId===next.markingBlockAttrId&&old.type===next.type&&
    old.completedCount===next.completedCount&&old.totalCount===next.totalCount&&old.teachers.length===next.teachers.length&&
    old.teachers.every((t,i)=>['teacherName','isMe','completedCount','totalCount'].every(k=>t[k]===next.teachers[i][k])),invalid);
  const merged=structuredClone(previous);
  merged.blocks[targetIndex]=next;
  merged.summaries[targetIndex]=stats[0];
  return merged;
}
function init(root, kind, preview) {
  const id=crypto.randomUUID();
  const dir=path.join(root,id);
  mkdir(path.join(dir,'papers')); mkdir(path.join(dir,'records'));
  const job=structuredClone(emptyJob);
  if (kind==='istudyway') job.source=kind;
  const data={id,kind,updated:Date.now(),settings:defaults,progress:null,job};
  save(path.join(dir,'desktop.json'),data);
  if (preview) bindOnline(dir,preview);
  return dir;
}
function matchProfile(dir,{scope,binding},cloudProfileId){
  const meta=metaFor(dir);
  writable(meta);
  ensure(meta.kind==='istudyway'&&binding&&meta.binding===binding&&meta.scope===scope,'教师或题目已切换，请回到原题。');
  ensure(!meta.cloudProfileId||meta.cloudProfileId===cloudProfileId,'请切回本题所属的教师档案。');
  if(!meta.cloudProfileId)update(dir,{cloudProfileId});
}
function bindOnline(dir,pv,cloudProfileId) {
  ensure(hex(pv.scope)&&hex(pv.binding)&&Number.isInteger(pv.total)&&pv.total>0&&Number.isInteger(pv.count)&&pv.count>=0&&pv.count<=pv.total
    &&Number.isFinite(pv.maxScore)&&pv.maxScore>0&&typeof pv.question==='string'&&pv.question.trim()&&typeof pv.block==='string'&&pv.block.trim(),'在线题目信息不完整。');
  const meta=metaFor(dir);
  writable(meta);
  ensure(meta.kind==='istudyway','只有在线作业可以关联平台。');
  ensure(!meta.cloudProfileId||meta.cloudProfileId===cloudProfileId,'请切回本题所属的教师档案。');
  ensure(!meta.binding || (meta.binding===pv.binding && meta.scope===pv.scope),'已切换教师、考试或题块，请回到原题，或新建作业。');
  const job=meta.job;
  if (!meta.binding) {
    Object.assign(job,{question:pv.question,block:pv.block,maxScore:pv.maxScore,step:pv.hasHalfScores||pv.maxScore%1 ? 0.5:job.step});
    if (job.criteria.length===1 && !job.criteria[0].rule) job.criteria[0].points=pv.maxScore;
  } else ensure(job.question===pv.question && job.maxScore===pv.maxScore && job.block===pv.block,'题号、题块或满分不匹配。');
  if(!meta.validated&&!job.exam.trim()&&typeof pv.exam==='string')job.exam=pv.exam.trim().slice(0,120);
  update(dir,{job,cloudProfileId,scope:pv.scope,binding:pv.binding,examKey:hex(pv.examKey)?pv.examKey:undefined,progress:{count:pv.count,total:pv.total}});
}
function saveJob(dir, job, settings, final=false) {
  const prev=metaFor(dir);
  writable(prev);
  ensure(prev.kind!=='demo','体验作业采用固定样卷和细则。');
  ensure(job.source===prev.job.source && typeof job.exam==='string' && typeof job.question==='string' && Array.isArray(job.criteria),'作业信息不完整。');
  if(!job.notes?.trim()) delete job.notes;
  if(!job.block?.trim()) job.block=job.question;
  if (prev.binding || prev.sealed) {
    const fixed=prev.kind==='istudyway'?['question','block','maxScore']:['exam','question','block','maxScore','step'];
    ensure(fixed.every(k=>job[k]===prev.job[k]),'已有记录的题目信息不能改变。请新建作业。');
  }
  validateOptions(settings,false);
  if(final) {
    checkJob(dir,job);
    save(path.join(dir,'job.json'),job);
  }
  return update(dir,{job,settings,validated:final});
}
async function addPapers(dir, paths) {
  const m=metaFor(dir);
  writable(m);
  ensure(m.kind==='local' && !m.sealed,'已开始阅卷，不能变更答卷清单。');
  const list=papers(dir);
  const hashes=new Set(list.map(f=>hash(fs.readFileSync(path.join(dir,'papers',f)))));
  const dest=path.join(dir,'papers');
  const files=[], labels={...m.labels};
  let seq=list.length;
  try {
    for (const p of [...new Set(paths)].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}))) {
      const name=path.basename(p);
      const st=await fs.promises.lstat(p);
      ensure(st.isFile() && st.size<=5900000 && st.size>250 && /\.(png|jpe?g)$/i.test(name),name+' 需要是 5.9 MB 以内的 PNG 或 JPEG 图片。');
      const buf=await fs.promises.readFile(p);
      const ext=buf.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':buf.readUInt16BE(0)===0xffd8?'jpg':null;
      ensure(ext,name+' 的文件格式无效。');
      const key=hash(buf);
      ensure(!hashes.has(key),name+' 与其他答卷重复，本次未导入。');
      hashes.add(key);
      let id;
      do { id='P'+String(++seq).padStart(5,'0')+'.'+ext; } while (fs.existsSync(path.join(dest,id)));
      const out=path.join(dest,id);
      await fs.promises.writeFile(out,buf,{mode:0o600,flag:'wx'});
      files.push(out); labels[id]=name;
    }
    update(dir,{labels});
    return files.length;
  } catch(e) {
    for(const f of files) fs.rmSync(f,{force:true});
    throw e;
  }
}
function removePaper(dir,file) {
  const meta=metaFor(dir);
  writable(meta);
  ensure(meta.kind==='local'&&!meta.sealed&&papers(dir).includes(file),'无法移除已绑定的答卷。');
  fs.unlinkSync(path.join(dir,'papers',file));
  delete meta.labels[file];
  update(dir,{labels:meta.labels});
}
function currentScope(dir,m) {
  return m.scope || hash(JSON.stringify(['local',m.job.exam,m.job.block,m.job.question]));
}
function summary(dir) {
  const m=metaFor(dir);
  const {id,job,kind,progress,updated}=m;
  const total=kind==='istudyway'?progress?.total:papers(dir).length;
  const count=progress?.count||0;
  return {id,kind,readOnly:!!m.readOnly,cloudProfileId:m.cloudProfileId,binding:m.binding,exam:job.exam||'未命名作业',question:job.question,count,total,updated};
}
function snapshot(dir,serviceRoute=publicInfo().serviceRoute||'internal',cacheFile) {
  const m=metaFor(dir), scope=currentScope(dir,m);
  ensure(hex(scope),'无法识别题目。');
  const base=path.join(dir,'records',scope);
  const batches=json(base+'.json',[]);
  const rawAudit=json(base+'-audit.json',null);
  const audit=mergedAudit(rawAudit,batches);
  const revision=json(base+'-revision.json',null);
  const approval=json(base+'-approval.json',null);
  const files=papers(dir);
  const driver=require('../engine/pilot.cjs');
  const report=driver.read(path.join(dir,'records'),scope);
  const settings={...scoring.defaults,trialCount:10,...m.settings};
  const file=path.join(dir,'job.json');
  const jobHash=fs.existsSync(file)&&identity(json(file))===identity(m.job)?identity(load(file)):null;
  const model=modelInfo(settings.engine,settings.model,cacheFile,serviceRoute);
  const cliId=model?.efforts.includes(settings.effort)&&model.cliId;
  const batch=batches.findLast(done);
  const last=batch?.revisions?.find(v=>v.engine)??batch;
  const lastService=last?.engine ? {engine:last.engine,model:last.model,effort:last.effort} : null;
  let pilot=null;
  if(report){
    const unchanged=jobHash===report.job;
    const count=m.progress?.count||0,total=m.kind==='istudyway'?m.progress?.total:files.length;
    const canResume=!m.readOnly&&!scoring.isSingle(settings)&&unchanged&&!!cliId&&!revision&&!batches.some(pending)&&driver.canResume(report,{
      info:{scope,binding:m.binding??approval?.binding,jobHash:report.job,count,total},
      policy:approval,config:driver.config({...settings,cliId,serviceRoute}),records:batches
    });
    const current=canResume||(unchanged&&report.config?.engine===settings.engine&&(settings.engine!=='codebuddy'||(report.config.serviceRoute||'internal')===serviceRoute)&&driver.fresh(report)&&
      report.config.cliId===cliId&&!report.used&&report.count===count&&report.total===total);
    const {config,metrics,history,id,time,used}=report;
    const recommendation=driver.fresh(report)&&!scoring.isSingle(report.recommendation?.mergeMode)?report.recommendation:null;
    const reason=driver.explain(report,m.lastRun);
    pilot={current,canResume,passed:report.ready,config,metrics,reason,recommendation,id,time,used,
      compared:history?.length||0,verified:current&&!!history&&!!driver.best(history),
      comparison:(history||[]).filter(x=>driver.fresh(x)).map(({config,ready,metrics})=>({
        model:config.model,engine:config.engine,effort:config.effort,lanes:config.lanes,batch:config.batch,
        chunk:config.chunk,ready,count:metrics.count,thirds:metrics.thirds,p95:metrics.p95,gap:metrics.meanGap
      }))};
  }
  const rows=[], trials=[], waiting=[];
  const reviews=new Map((audit?.rows||[]).map(x=>[x.id,x]));
  const present=new Set();
  batches.forEach((b,batch)=>{
    const group=done(b)?rows:pending(b)?waiting:b.state==='试评'?trials:null;
    if(!group||group===trials&&pilot&&b.pilotId!==pilot.id)return;
    b.plan.forEach((p,index)=>{
      const review=done(b)?reviews.get(p.id):null;
      const file=files[b.start+index];
      const rating=b.revisions?.find(v=>v.plan[index]?.id===p.id&&v.plan[index].skipped)??b;
      if(done(b))present.add(p.id);
      group.push({batch:batch+1,index:index+1,number:b.start+index+1,id:p.id,file,label:m.labels?.[file]||file||'第 '+(b.start+index+1)+' 份',
        pages:p.pages?.length||review?.savedImages?.length||1,score:effectiveScore(p,review),originalScore:p.score,hasFingerprint:hex(p.sha),teacher:effectiveTeacher(p,review),
        revisions:(b.revisions||[]).map(v=>{
          const i=v.plan.findIndex(old=>old.id===p.id);
          return i<0||v.plan[i].skipped?null:{at:v.at,engine:v.engine,model:v.model,effort:v.effort,mergeMode:v.mergeMode,score:v.plan[i].score,result:v.result?.[i]};
        }).filter(Boolean),
        state:b.state,mergeMode:rating.mergeMode||'balanced', result:b.result?.[index],review,time:b.time,
        engine:rating.engine,model:rating.model,effort:rating.effort,policy:rating.policy,jobHash:rating.jobHash,cliId:rating.cliId,serviceRoute:rating.serviceRoute});
    });
  });
  const external=[...reviews.values()].filter(x=>!present.has(x.id)).map(r=>({id:r.id,review:r,label:r.label,pages:r.savedImages?.length||1,score:effectiveScore(r,r),teacher:effectiveTeacher(null,r),external:true}));
  const reviewed=new Set(m.reviewedIds||[]);
  const maxScore=require('../engine/policy.cjs').resolveRuleScale(path.dirname(base),{scope,binding:m.binding??batches.find(done)?.binding},m.job?.maxScore),limits=m.job?.criteria?.map(c=>c.points);
  for(const r of [...rows,...external,...trials,...waiting]){
    r.warning=reviewRules.warning(r.result,r.review,maxScore,limits);
    r.reviewed=(r.external||done(r)) && reviewed.has(r.id);
  }
  const all=[...rows,...external];
  const cal=json(path.join(dir,'calibration','calibration-summary.json'),null);
  const receipt=audit&&!audit.jobHash&&hex(audit.policy)?json(path.join(path.dirname(base),audit.policy+'-confirmed.json')):null;
  const source=receipt||audit;
  return {...m,legacySingle:rows.some(r=>!r.teacher&&scoring.historical(r.mergeMode,r.result)),legacyScale:maxScore===null,settings,pilot,...summary(dir),scope,rows,waiting,trials,external,
    jobHash,lastService,cliId,audit:audit&&{counts:audit.counts,total:audit.totalPool,rows:audit.rows,auditRate:audit.auditRate,mergeMode:audit.mergeMode,sentinelMode:audit.sentinelMode,
      policy:audit.policy,jobHash:source.jobHash??batches.find(b=>b.policy===audit.policy)?.jobHash,
      engine:source.engine,model:source.model,effort:source.effort,serviceRoute:source.serviceRoute,cliId:source.cliId},
    checked:rows.length,approval,files:files.map(file=>({file,label:m.labels?.[file]||file})),
    calibration:cal&&{avg:cal.avg,count:cal.samples.length},
    recalculating:!!revision?.recalculate,proposedMode:revision?.mergeMode,
    revision:revision?.items.map(({old,now,changed,posted})=>({old,now,changed,posted})),
    pendingCount:waiting.length,teacherPending:all.some(r=>r.teacher?.pending)||!!rawAudit?.rows.some(r=>r.teacher?.pending),hasTeacher:all.some(r=>r.teacher),
    issueCount:all.filter(reviewRules.unresolved).length};
}
function markReviewed(dir,id,value){
  const s=snapshot(dir);
  writable(s);
  const selected=Array.isArray(id)?id:[id],formal=new Set([...s.rows,...s.external].map(r=>r.id));
  ensure(typeof value==='boolean' && selected.length&&selected.every(k=>formal.has(k)),'请先选择正式答卷。');
  const ids=new Set(s.reviewedIds);
  for(const k of selected)if(value)ids.add(k);else ids.delete(k);
  return update(dir,{reviewedIds:[...ids]}).reviewedIds;
}
function cleanLogs(dirs){
  const {cleanupDiagnosticLogs}=require('../orchestrator/diagnostic-logs.cjs');
  let cleaned=0;
  for(const dir of dirs){
    const records=path.join(dir,'records');
    if(!fs.lstatSync(records,{throwIfNoEntry:false})?.isDirectory())continue;
    const result=cleanupDiagnosticLogs(path.join(records,'commander_logs'));
    cleaned+=result?.removed||0;
  }
  return cleaned;
}
function imageData(dir,{file,batch,index,id,calibrationIndex}) {
  const m=metaFor(dir), scope=currentScope(dir,m);
  ensure(hex(scope),'无法识别题目。');
  const base=path.join(dir,'records',scope);
  const read=(f,sha)=>{
    for(let folder=path.dirname(path.resolve(f));folder!==path.resolve(dir);folder=path.dirname(folder)){
      ensure(folder!==path.dirname(folder)&&fs.lstatSync(folder).isDirectory(),'原图目录无效。');
    }
    const st=fs.lstatSync(f);
    ensure(st.isFile()&&st.size<8500000&&fs.realpathSync(f).startsWith(fs.realpathSync(dir)+path.sep),'原图路径无效。');
    const buf=fs.readFileSync(f);
    ensure(!sha||hash(buf)===sha,'原图已变更。');
    return 'data:image/'+(buf[0]===137?'png':'jpeg')+';base64,'+buf.toString('base64');
  };
  if(calibrationIndex!==undefined){
    const sample=json(path.join(dir,'calibration','calibration-summary.json'))?.samples[calibrationIndex];
    return sample?(sample.files||[sample.file]).map(f=>read(path.join(dir,imagePath('calibration',f)))):[];
  }
  if(file && !batch && papers(dir).includes(file)) return [read(path.join(dir,'papers',file))];
  if(batch) {
    const record=json(base+'.json',[])[batch-1];
    const plan=record?.plan?.[index-1];
    ensure(plan && (!id||plan.id===id),'答卷位置已变，请刷新。');
    if(!plan.sha)return file && papers(dir).includes(file)
      ? [read(path.join(dir,'papers',file))] : [];
    return (plan.pages?.length?plan.pages:[plan]).map(p=>{
      ensure(hex(p.sha),'原图编号错误');
      return read(path.join(base+'-originals',p.sha+(p.ext==='.jpg'?'.jpg':'.png')),p.sha);
    });
  }
  const row=json(base+'-audit.json',null)?.rows.find(x=>x.id===id);
  if(!row?.savedImage) return [];
  return (row.savedImages||[row.savedImage]).map(f=>{
    const relative=imagePath('records/audit-review',f),name=path.posix.basename(relative);
    return read(path.join(dir,relative),hex(name.slice(0,-4))?name.slice(0,-4):null);
  });
}
const csvCell=x=>{
  const s=String(x??'');
  return '"'+(/^\s*[=+@\-\t\r]/.test(s)?"'":"")+s.replaceAll('"','""')+'"';
};
function csv(dir,trial=false,selection=null) {
  const s=snapshot(dir);
  let rows=trial?s.trials:s.rows;
  if(selection!==null){
    const pool=trial?s.trials:[...s.rows,...s.external,...s.waiting];
    const byKey=new Map(pool.map(r=>[JSON.stringify([r.id,r.batch,r.index]),r]));
    ensure(Array.isArray(selection)&&selection.length<=pool.length,'请重新筛选答卷。');
    rows=selection.map(({id,batch,index})=>{
      const key=JSON.stringify([id,batch,index]),row=byKey.get(key);
      ensure(row,'清单已变，请重新筛选。');
      byKey.delete(key);
      return row;
    });
  }
  ensure(rows.length,trial?'尚无试评记录。':'尚无已核对成绩。');
  const values=rows.map(x=>[x.state||'平台已阅',x.batch,x.label,x.file||x.id,x.result?.a?.total,x.result?.b?.total,x.result?.c?.total,x.score,
    x.review?.review?.total,require('../engine/scoring.js').status(x.review?.status),x.result?.a?.note,x.result?.b?.note,x.result?.c?.note,x.model,x.effort,x.originalScore,
    x.teacher?(x.teacher.pending?'待查回':'已核定'):'',reviewRules.levels[x.warning],x.reviewed?'已看过':'']);
  return '\uFEFF'+[['状态','批次','答卷','编号','第一次','第二次','第三次','最终分','抽查分','抽查结论','第一次评分依据','第二次评分依据','第三次评分依据','模型','思考强度','原模型分','教师裁定','预警','复查进度'],...values].map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
function preference(home,key,enabled){
  const file=path.join(home,'preferences.json');
  const prefs=json(file,{});
  if(enabled===undefined)return prefs[key]===true;
  ensure(typeof enabled==='boolean','偏好设置无效。');
  save(file,{...prefs,[key]:enabled});
  return enabled;
}
const residentPreference=(home,value)=>preference(home,'resident',value);
const autoSwitchPreference=(home,value)=>preference(home,'autoSwitch',value);
module.exports={writable,checkTask,autoSwitchPreference,mergePeerStats,residentPreference,markReviewed,cleanLogs,catalogPayload,get models(){return catalogPayload().models;},defaults,emptyJob,ensure,init,saveJob,update,metaFor,summary,snapshot,matchProfile,bindOnline,addPapers,removePaper,validateOptions,imageData,csv,papers,checkJob,currentScope,mkdir,json};
