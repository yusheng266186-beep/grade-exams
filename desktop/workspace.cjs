'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { save, pending, done } = require('../engine/records.cjs');
const { hash, load, identity } = require('../engine/policy.cjs');
const { ENGINE_DEFAULTS } = require('../orchestrator/config.cjs');

const models = Object.fromEntries(Object.entries(ENGINE_DEFAULTS).map(([id, x]) =>
  [id, Object.entries(x.modelMap).filter(([name, value]) => name !== value).map(([name]) => name)]));
const advice=require('./ui/advice.js');
const [,batch,chunk,lanes]=advice.presets[0];
const scoring=require('../engine/scoring.js');
const defaults = {...scoring.defaults,trialCount:10,engine:'',model:'',effort:'',batch,chunk,lanes,merge:'balanced',sentinel:'third',rate:25,limit:'all',quantity:0};
const emptyJob = {source:'local',exam:'',question:'',block:'',maxScore:10,step:1,prompt:'',answer:'',criteria:[{key:'',points:10,rule:''}]};
const hex = x => /^[0-9a-f]{64}$/.test(x);
const ensure = (ok, msg) => { if (!ok) throw Error(msg); };
const json = (f, fallback) => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'')) : fallback;
const mkdir = f => fs.mkdirSync(f, {recursive:true,mode:0o700});
const papers = dir => fs.readdirSync(path.join(dir,'papers')).filter(x => /^[a-z\d][a-z\d_-]*\.(png|jpe?g)$/i.test(x)).sort();
function validateOptions(cfg, requireEngine = true) {
  const issue=advice.error(cfg);
  ensure(!issue,issue);
  scoring.normalize(cfg);scoring.auditOptions(cfg);
  ensure(cfg.merge && ['third','flag'].includes(cfg.sentinel) && ['all','until','leave'].includes(cfg.limit),'请核对合分与停批设置。');
  if (!requireEngine) return;
  ensure(models[cfg.engine]?.includes(cfg.model) && ['high','xhigh','max'].includes(cfg.effort),'请先选择评分服务、模型和思考强度。');
  ensure(advice.efforts(cfg.engine,cfg.model).includes(cfg.effort),'当前模型支持的思考强度为 '+advice.efforts(cfg.engine,cfg.model).join('、')+'。');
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
function update(dir, patch) {
  const data={...metaFor(dir),...patch,updated:Date.now()};
  save(path.join(dir,'desktop.json'),data);
  return data;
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
function bindOnline(dir,pv) {
  ensure(hex(pv.scope)&&hex(pv.binding)&&Number.isInteger(pv.total)&&pv.total>0&&Number.isInteger(pv.count)&&pv.count>=0&&pv.count<=pv.total
    &&Number.isFinite(pv.maxScore)&&pv.maxScore>0&&typeof pv.question==='string'&&pv.question.trim()&&typeof pv.block==='string'&&pv.block.trim(),'在线题目信息不完整。');
  const meta=metaFor(dir);
  ensure(meta.kind==='istudyway','只有在线作业可以关联平台。');
  ensure(!meta.binding || (meta.binding===pv.binding && meta.scope===pv.scope),'已切换教师、考试或题块，请回到原题，或新建作业。');
  const job=meta.job;
  if (!meta.binding) {
    Object.assign(job,{question:pv.question,block:pv.block,maxScore:pv.maxScore,step:pv.hasHalfScores||pv.maxScore%1 ? 0.5:job.step});
    if (job.criteria.length===1 && !job.criteria[0].rule) job.criteria[0].points=pv.maxScore;
  } else ensure(job.question===pv.question && job.maxScore===pv.maxScore && job.block===pv.block,'题号、题块或满分不匹配。');
  if(!meta.validated&&!job.exam.trim()&&typeof pv.exam==='string')job.exam=pv.exam.trim().slice(0,120);
  update(dir,{job,scope:pv.scope,binding:pv.binding,examKey:hex(pv.examKey)?pv.examKey:undefined,progress:{count:pv.count,total:pv.total}});
}
function saveJob(dir, job, settings, final=false) {
  const prev=metaFor(dir);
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
  return {id,kind,binding:m.binding,exam:job.exam||'未命名作业',question:job.question,count,total,updated};
}
function snapshot(dir) {
  const m=metaFor(dir), scope=currentScope(dir,m);
  ensure(hex(scope),'无法识别题目。');
  const base=path.join(dir,'records',scope);
  const batches=json(base+'.json',[]);
  const audit=json(base+'-audit.json',null);
  const revision=json(base+'-revision.json',null);
  const approval=json(base+'-approval.json',null);
  const files=papers(dir);
  const driver=require('../engine/pilot.cjs');
  const report=driver.read(path.join(dir,'records'),scope);
  const settings={...scoring.defaults,trialCount:10,...m.settings};
  let pilot=null;
  if(report){
    const file=path.join(dir,'job.json');
    const unchanged=fs.existsSync(file)&&identity(json(file))===identity(m.job)&&identity(load(file))===report.job;
    const current=unchanged&&driver.fresh(report)&&!report.used&&report.count===(m.progress?.count||0)&&
      report.total===(m.kind==='istudyway'?m.progress?.total:files.length);
    const {config,metrics,recommendation,history,id,time,used}=report;
    const reason=driver.explain(report,m.lastRun);
    pilot={current,passed:report.ready,config,metrics,reason,recommendation,id,time,used,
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
      if(done(b))present.add(p.id);
      group.push({batch:batch+1,index:index+1,number:b.start+index+1,id:p.id,file,label:m.labels?.[file]||file||'第 '+(b.start+index+1)+' 份',
        score:review?.teacher && !review.teacher.pending?review.teacher.score:p.score,
        state:b.state,mergeMode:b.mergeMode||'balanced', result:b.result?.[index],review,time:b.time,model:b.model,effort:b.effort});
    });
  });
  const external=[...reviews.values()].filter(x=>!present.has(x.id)).map(r=>({id:r.id,review:r,label:r.label,score:r.score,external:true}));
  const cal=json(path.join(dir,'calibration','calibration-summary.json'),null);
  return {...m,settings,pilot,...summary(dir),scope,rows,waiting,trials,external,audit:audit&&{counts:audit.counts,total:audit.totalPool,rows:audit.rows,auditRate:audit.auditRate,mergeMode:audit.mergeMode,sentinelMode:audit.sentinelMode},
    checked:rows.length,approval,files:files.map(file=>({file,label:m.labels?.[file]||file})),
    calibration:cal&&{avg:cal.avg,count:cal.samples.length},
    recalculating:!!revision?.recalculate,proposedMode:revision?.mergeMode,
    revision:revision?.items.map(({old,now,changed,posted})=>({old,now,changed,posted})),
    pendingCount:waiting.length,issueCount:(audit?.rows||[]).filter(x=>x.status.includes('核实')&&!x.teacher || x.teacher?.pending).length};
}
function imageData(dir,{file,batch,index,id}) {
  const m=metaFor(dir), scope=currentScope(dir,m);
  const base=path.join(dir,'records',scope);
  const read=(f,sha)=>{
    const st=fs.lstatSync(f);
    ensure(st.isFile()&&st.size<8500000&&fs.realpathSync(f).startsWith(fs.realpathSync(dir)+path.sep),'原图路径无效。');
    const buf=fs.readFileSync(f);
    ensure(!sha||hash(buf)===sha,'原图已变更。');
    return 'data:image/'+(buf[0]===137?'png':'jpeg')+';base64,'+buf.toString('base64');
  };
  if(file && papers(dir).includes(file)) return [read(path.join(dir,'papers',file))];
  if(batch) {
    const plan=json(base+'.json',[])[batch-1]?.plan?.[index-1];
    if(!plan?.sha) return [];
    return (plan.pages||[plan]).map(p=>{
      ensure(hex(p.sha),'原图编号错误');
      return read(path.join(base+'-originals',p.sha+(p.ext==='.jpg'?'.jpg':'.png')),p.sha);
    });
  }
  const row=json(base+'-audit.json',null)?.rows.find(x=>x.id===id);
  if(!row?.savedImage) return [];
  return (row.savedImages||[row.savedImage]).map(f=>read(f));
}
const csvCell=x=>{
  const s=String(x??'');
  return '"'+(/^\s*[=+@\-\t\r]/.test(s)?"'":"")+s.replaceAll('"','""')+'"';
};
function csv(dir,trial=false) {
  const s=snapshot(dir);
  const rows=trial?s.trials:s.rows;
  ensure(rows.length,trial?'尚无试评记录。':'尚无已核对成绩。');
  const values=rows.map(x=>[x.state,x.batch,x.label,x.file||x.id,x.result?.a?.total,x.result?.b?.total,x.result?.c?.total,x.score,
    x.review?.review?.total,require('../engine/scoring.js').status(x.review?.status),x.result?.a?.note,x.result?.b?.note,x.result?.c?.note,x.model,x.effort]);
  return '\uFEFF'+[['状态','批次','答卷','编号','第一次','第二次','第三次','最终分','抽查分','抽查结论','第一次评分依据','第二次评分依据','第三次评分依据','模型','思考强度'],...values].map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
module.exports={models,defaults,emptyJob,ensure,init,saveJob,update,metaFor,summary,snapshot,bindOnline,addPapers,removePaper,validateOptions,imageData,csv,papers,checkJob,currentScope,mkdir,json};
