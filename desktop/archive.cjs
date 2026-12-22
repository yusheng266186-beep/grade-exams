'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {inflateRawSync,crc32}=require('node:zlib');
const {zipSync}=require('fflate');
const {isDeepStrictEqual}=require('node:util');
const {hash,identity,load}=require('../engine/policy.cjs');
const {normalizeImages,done,pending,save}=require('../engine/records.cjs');
const ws=require('./workspace.cjs');
const {ensure}=ws;
const version=require('./package.json').version;
const MiB=1024*1024,MAX=512*MiB,FILE=64*MiB,COUNT=10000,RATIO=300;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const pathOrder=(a,b)=>a.path<b.path?-1:a.path>b.path?1:0;
const img=p=>/\.(png|jpe?g)$/i.test(p);
const decode=b=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);
const encode=v=>Buffer.from(JSON.stringify(v));
const valid=ok=>ensure(ok,'作业包结构或记录无效，请从原作业重新导出。');
const sizeOK=ok=>ensure(ok,'作业包条目数、文件大小、展开体积或压缩比超限。');
const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(obj,k)).map(k=>[k,obj[k]]));
const privateKey=/^(?:(?:cloudProfile|profile|device|machine|account|session|client)[_-]?id|authMode|switchedAt|lastRun|logs|error|errorReason|stack|attribution|credentials?)$/i;
const sensitive=()=>{throw Error('发现疑似 API Key、Cookie、令牌、密码或手机号。请清理敏感信息后重试。');};
function scan(text){
  if(/(?:^|[^a-z0-9])(?:sk|ck|pk|rk)-[\w-]{6,}|\b(?:cookie|bearer|authorization|set-cookie)\b|(?:api[-_ ]?key|password|passwd|secret|token|密码|口令)["']?\s*[:=：]/i.test(text))sensitive();
  // Skip digit runs inside cryptographic digests, but never mask a key prefix.
  if(/(?:^|\D)1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)/.test(text.replace(/[0-9a-f]{64}/gi,'#')))sensitive();
}
function json(bytes,strip=false){
  const text=decode(bytes).replace(/^\uFEFF/,'');
  scan(text);
  return JSON.parse(text,(k,v)=>{
    valid(!['__proto__','prototype','constructor'].includes(k)&&!(typeof v==='number'&&!Number.isFinite(v)));
    if(/^(?:api[-_ ]?key|password|passwd|secret|.*token|cookie|authorization|密码|口令)$/i.test(k))sensitive();
    if(privateKey.test(k)){valid(strip);return undefined;}
    if(typeof v==='string')scan(v);
    if(k==='points'&&Array.isArray(v))valid(v.every(Number.isFinite));
    if(['score','total','maxScore','old','now','thirds','p95','step','lanes','chunk','batch','gap','avg'].includes(k)&&v!=null)valid(Number.isFinite(v));
    return v;
  });
}
function checkPath(p,seen){
  scan(p);
  ensure(p.length<=512&&p.split('/').every(x=>x&&x.length<=255&&!/[. ]$|[\\<>:"|?*\x00-\x1f\x7f]/.test(x)&&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(x)),'ZIP 路径或文件名不安全。');
  const key=p.normalize('NFC').toUpperCase().normalize('NFC');
  ensure(!seen.has(key),'ZIP 文件名重复（含大小写或 Unicode 等价名称）。');
  seen.add(key);
}

// Inspect both headers before inflating anything. Format 1 uses single-disk ZIP32,
// no descriptors, extra fields or directory entries. Never extract by a ZIP name.
function openZip(file){
  const st=fs.lstatSync(file);
  sizeOK(st.isFile()&&st.size>=22&&st.size<=MAX+8*MiB);
  const buf=fs.readFileSync(file),end=buf.length-22;
  const u16=i=>buf.readUInt16LE(i),u32=i=>buf.readUInt32LE(i);
  valid(u32(end)===0x06054b50&&!u32(end+4)&&!u16(end+20));
  const count=u16(end+10),central=u32(end+16),entries=new Map(),seen=new Set();
  sizeOK(count>0&&count<=COUNT);
  valid(u16(end+8)===count&&central+u32(end+12)===end);
  let offset=0,declared=0,c=central;
  for(let i=0;i<count;i++){
    valid(c+46<=end&&u32(c)===0x02014b50);
    const flags=u16(c+8),method=u16(c+10),crc=u32(c+16),packed=u32(c+20),size=u32(c+24);
    const n=u16(c+28),attrs=u32(c+38),type=(attrs>>>16)&0xf000;
    ensure((type===0||type===0x8000)&&!(attrs&0x458),'ZIP 包含符号链接或非普通文件。');
    valid(!(flags&~0x806)&&[0,8].includes(method)&&!u32(c+30)&&!u16(c+34)&&u32(c+42)===offset);
    const name=buf.subarray(c+46,c+46+n),p=decode(name);
    checkPath(p,seen);
    valid(u32(offset)===0x04034b50&&buf.subarray(offset+4,offset+30).equals(buf.subarray(c+6,c+32))&&
      name.equals(buf.subarray(offset+30,offset+30+n)));
    const start=offset+30+n;
    offset=start+packed;
    declared+=size;
    sizeOK(size<=FILE&&declared<=MAX&&size<=packed*RATIO);
    valid(offset<=central&&(method===8||size===packed));
    entries.set(p,{method,crc,size,data:buf.subarray(start,offset)});
    c+=46+n;
  }
  valid(offset===central&&c===end);
  let total=0;
  return {entries,read(p){
    const {method,crc,size,data}=entries.get(p);
    // fflate's fixed output buffer can truncate a forged stream. Use Node's
    // bounded raw decoder so the first excess byte aborts the operation.
    const bytes=method===0?data:inflateRawSync(data,{maxOutputLength:Math.max(1,Math.min(size,MAX-total))});
    total+=bytes.length;
    sizeOK(total<=MAX&&bytes.length<=FILE&&bytes.length<=data.length*RATIO);
    ensure(bytes.length===size&&crc32(bytes)===crc,'ZIP 校验失败，文件已损坏。');
    return bytes;
  }};
}

function allowed(p,scope,local){
  if(/-eval-cache\.json$|(?:^|[./-])(?:tmp|temp|cache|account|config|cookies?)(?:[.-]|$)/i.test(p))return false;
  if(['desktop.json','job.json','calibration/calibration-summary.json'].includes(p))return true;
  if(local&&/^papers\/[a-z0-9][\w-]*\.(png|jpe?g)$/i.test(p))return true;
  if(/^(?:calibration|records\/audit-review)\/[^/.][^/]*\.(png|jpe?g)$/i.test(p))return true;
  if(/^records\/[a-f0-9]{64}-confirmed\.json$/.test(p))return true;
  if(!p.startsWith('records/'+scope))return false;
  const suffix=p.slice(8+scope.length);
  return local&&suffix==='-local.json'||/^(?:-(?:approval|pilot|sample|audit|revision))?\.json$/.test(suffix)||
    /^-(?:抽查|回评差异)\.md$/.test(suffix)||/^-originals\/[a-f0-9]{64}\.(jpg|png)$/.test(suffix)||
    /^-(?:revision-[\w-]+(?:\.json|-previous-抽查\.md)|audit-[\w-]+\.(?:json|md))$/.test(suffix);
}
function portable(meta){
  const m=pick(meta,['kind','job','scope','binding','examKey','validated','sealed','labels','reviewedIds']);
  m.progress=meta.progress?pick(meta.progress,['count','total']):null;
  m.settings=pick(meta.settings,[...Object.keys(ws.defaults),'auditAtLimit','auditRule']);
  if(m.settings.auditRule)m.settings.auditRule=pick(m.settings.auditRule,['merge','rounding','highShare','thirdPair','sentinel']);
  const stats=meta.peerStats;
  if(stats){
    const clean=ws.mergePeerStats(null,stats,undefined,stats.fetchedAt);
    clean.blocks.forEach(b=>b.teachers.forEach(t=>{t.teacherName=t.isMe?'本人':'同组教师';}));
    clean.summaries.forEach((s,i)=>{s.fetchedAt=stats.summaries[i].fetchedAt??null;});
    m.peerStats=clean;
  }
  return m;
}
function normalize(p,data){
  if(p==='calibration/calibration-summary.json')normalizeImages(data.samples,true);
  if(/-audit(?:-[\w-]+)?\.json$/.test(p))normalizeImages(data.rows);
}
function localBinding(scope,files){
  const rows=[...files.keys()].filter(p=>p.startsWith('papers/')).sort().map(p=>{
    const name=p.slice(7);
    return {name,id:hash(scope+'|'+name),sha:files.get(p).sha256};
  });
  return identity([scope,rows]);
}
function summary(m,files,ledger){
  const {exam,question,block,maxScore}=m.job;
  const scope=ws.currentScope(null,m);
  const binding=m.kind==='local'?localBinding(scope,files):m.binding;
  valid(hex(scope)&&hex(binding));
  return {source:m.kind,scope,binding,exam,question,block,maxScore,progress:m.progress,
    checked:ledger.filter(done).reduce((n,b)=>n+b.plan.length,0)};
}
function collect(dir){
  valid(fs.lstatSync(dir).isDirectory()&&fs.lstatSync(path.join(dir,'desktop.json')).isFile());
  const original=ws.metaFor(dir),scope=ws.currentScope(dir,original),local=original.kind==='local';
  ensure(uuid(original.id)&&hex(scope)&&(local||original.kind==='istudyway'&&hex(original.binding)),'请先关联在线题目或选择本地作业。');
  ensure(fs.existsSync(path.join(dir,'job.json')),'请先确认并保存评分细则。');
  const m=json(encode(portable(original)),true);
  const data=new Map([['desktop.json',m]]),files=new Map(),payload=Object.create(null),seen=new Set(),base='records/'+scope;
  let total=0;
  function add(p,data){
    checkPath(p,seen);
    total+=data.length;
    sizeOK(data.length<=FILE&&total<=MAX&&files.size+2<=COUNT);
    const sha256=hash(data);
    if(img(p))checkImage(p,data,sha256);
    files.set(p,{path:p,bytes:data.length,sha256});
    payload[p]=[data,{level:img(p)?0:6}];
  }
  add('desktop.json',encode(m));
  let ledger=[],raw=[],pilot;
  for(const folder of ['',...(local?['papers']:[]),'records',base+'-originals','records/audit-review','calibration']){
    const parent=path.join(dir,folder);
    if(!fs.existsSync(parent))continue;
    valid(fs.lstatSync(parent).isDirectory());
    for(const name of fs.readdirSync(parent).sort()){
      const p=(folder?folder+'/'+name:name).normalize('NFC');
      if(p==='desktop.json'||!allowed(p,scope,local))continue;
      const f=path.join(parent,name),st=fs.lstatSync(f);
      valid(st.isFile());
      sizeOK(st.size<=FILE&&total+st.size<=MAX);
      const bytes=fs.readFileSync(f);
      if(img(p)){add(p,bytes);continue;}
      if(p.endsWith('.md')){scan(decode(bytes));add(p,bytes);continue;}
      const value=json(bytes,true);
      if(p.endsWith('-confirmed.json')&&value.scope!==scope)continue;
      if(p===base+'.json'){raw=JSON.parse(decode(bytes).replace(/^\uFEFF/,''));ledger=value;}
      if(p===base+'-pilot.json'){pilot=value;continue;}
      normalize(p,value);
      data.set(p,value);
      add(p,encode(value));
    }
  }
  if(pilot){
    // Removing per-rating account attribution changes the trial digest.
    // Only translate a digest that matched the original trial in full.
    const digest=rows=>identity(rows.filter(b=>b.pilotId===pilot.id&&b.state==='试评'));
    if(pilot.digest)pilot.digest=pilot.digest===digest(raw)?digest(ledger):null;
    data.set(base+'-pilot.json',pilot);
    add(base+'-pilot.json',encode(pilot));
  }
  const info=summary(m,files,ledger);
  validateJob(dir,data,files,info);
  return {payload,info,originalId:original.id,files:[...files.values()].sort(pathOrder)};
}
function exportJob(dir,dest){
  const {payload,info,originalId,files}=collect(dir);
  const manifest={formatVersion:1,clientVersion:version,exportedAt:new Date().toISOString(),originalId,...info,files};
  const metadata=encode(manifest);
  scan(decode(metadata));
  payload['manifest.json']=metadata;
  const temp=path.join(path.dirname(dest),'.'+randomUUID()+'.tmp');
  try{
    fs.writeFileSync(temp,zipSync(payload),{mode:0o600,flag:'wx',flush:true});
    openZip(temp);
    fs.renameSync(temp,dest);
  }finally{fs.rmSync(temp,{force:true});}
  return manifest;
}

function checkImage(p,bytes,sha256){
  valid(/\.png$/i.test(p)?bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a':bytes.subarray(0,2).toString('hex')==='ffd8');
  const key=path.posix.parse(p).name;
  if(hex(key))ensure(key===sha256,'原图 SHA-256 与文件名不符。');
}
function checkRecords(data,files,info){
  const {scope,binding,maxScore}=info,base='records/'+scope;
  const ledger=data.get(base+'.json')??[];
  const score=n=>Number.isFinite(n)&&n>=0&&n<=maxScore;
  const ids=new Set();
  function plan(batch,formal){
    valid(Array.isArray(batch.plan)&&batch.plan.length>0&&(!batch.result||Array.isArray(batch.result)&&batch.result.length===batch.plan.length));
    for(const r of batch.plan){
      valid(typeof r.id==='string'&&r.id.length>0&&(!formal||score(r.score)&&!ids.has(r.id)));
      if(formal)ids.add(r.id);
      if(r.sha||r.pages){
        valid(hex(r.sha)&&(!r.pages||Array.isArray(r.pages)&&r.pages[0]?.sha===r.sha));
        for(const page of r.pages||[r]){
          valid(hex(page.sha)&&['.png','.jpg'].includes(page.ext??'.png'));
          ensure(files.get(base+'-originals/'+page.sha+(page.ext||'.png'))?.sha256===page.sha,'原图缺失或 SHA-256 不匹配。');
        }
      }
    }
  }
  valid(Array.isArray(ledger));
  for(const b of ledger){
    valid((done(b)||pending(b)||['试评','已作废','未发出'].includes(b.state))&&Number.isSafeInteger(b.start)&&b.start>=0&&
      b.binding===binding&&(!b.policy||hex(b.policy)));
    plan(b,done(b)||pending(b));
    for(const revision of b.revisions||[])plan(revision,false);
  }
  for(const [p,obj] of data){
    if(p.startsWith('records/')){
      valid(obj&&typeof obj==='object'&&(obj.scope===undefined||obj.scope===scope)&&(obj.binding===undefined||obj.binding===binding));
      if(p.endsWith('-confirmed.json'))valid(p==='records/'+obj.id+'-confirmed.json'&&obj.scope===scope&&obj.binding===binding);
      if(p.endsWith('-approval.json'))valid(hex(obj.id)&&obj.binding===binding&&obj.scope===scope);
      if(p.endsWith('-local.json'))valid(obj.binding===binding&&Array.isArray(obj.marks));
      if(p.endsWith('-revision.json'))valid(Array.isArray(obj.items)&&hex(obj.policy));
      if(p.endsWith('-pilot.json'))valid(obj.config&&typeof obj.id==='string');
      if(p.endsWith('-sample.json'))valid(Array.isArray(obj.rows));
    }
    const calibration=p.startsWith('calibration/');
    if(!calibration&&!/-audit(?:-[\w-]+)?\.json$/.test(p))continue;
    const key=calibration?'file':'savedImage',rows=calibration?obj.samples:obj.rows;
    valid(Array.isArray(rows));
    for(const row of rows){
      if(!calibration)valid(typeof row.id==='string'&&score(row.score));
      if(row[key]||row[key+'s']){
        const paths=row[key+'s']||[row[key]];
        valid(Array.isArray(paths)&&paths[0]===row[key]&&paths.every(f=>files.has(f)));
      }
    }
  }
  return ledger;
}
function validateJob(dir,data,byName,manifest){
  const {source,scope,binding}=manifest;
  const m=data.get('desktop.json'),job=load(path.join(dir,'job.json'));
  valid(m.kind===source&&job.source===source&&m.job.source===source&&
    (source==='local'?!m.scope&&!m.binding:!!m.progress&&m.scope===scope&&m.binding===binding));
  valid(isDeepStrictEqual(portable(m),m));
  const fields=[...Object.keys(ws.emptyJob),'notes','model','effort'];
  valid(Object.keys(m.job).every(k=>fields.includes(k)));
  valid(!m.validated||identity(m.job)===identity(data.get('job.json')));
  valid(m.job.criteria?.every(x=>Object.keys(x).every(k=>['key','rule','points'].includes(k))));
  valid(['exam','question','block','prompt','answer'].every(k=>typeof m.job[k]==='string')&&
    Number.isFinite(m.job.maxScore)&&Array.isArray(m.job.criteria)&&m.job.criteria.every(x=>typeof x.key==='string'&&typeof x.rule==='string'&&Number.isFinite(x.points)));
  valid([m.validated,m.sealed].every(x=>x===undefined||typeof x==='boolean')&&(!m.examKey||hex(m.examKey)));
  valid([.5,1].includes(m.job.step)&&['','doubao','codebuddy'].includes(m.settings.engine));
  if(m.progress)valid(Number.isSafeInteger(m.progress.count)&&Number.isSafeInteger(m.progress.total)&&m.progress.count>=0&&m.progress.count<=m.progress.total);
  if(m.labels)valid(Object.entries(m.labels).every(([name,label])=>byName.has('papers/'+name)&&typeof label==='string'));
  if(m.reviewedIds)valid(Array.isArray(m.reviewedIds)&&m.reviewedIds.every(x=>typeof x==='string'));
  if(!require('../engine/scoring.js').isSingle(m.settings))ws.validateOptions({...ws.defaults,...m.settings},false);
  const ledger=checkRecords(data,byName,manifest);
  const info=summary(m,byName,ledger);
  valid(isDeepStrictEqual(info,pick(manifest,Object.keys(info))));
  if(source==='local'&&[...byName.keys()].some(p=>p.startsWith('papers/')))require('../engine/local-source.cjs')(path.join(dir,'records'),job);
  return m;
}
function unpack(zipPath,dir){
  const zip=openZip(zipPath);
  valid(zip.entries.has('manifest.json'));
  const manifest=json(zip.read('manifest.json'));
  const {formatVersion,originalId,files,scope,source,binding}=manifest;
  valid(formatVersion===1&&uuid(originalId)&&hex(scope)&&hex(binding)&&['local','istudyway'].includes(source)&&
    typeof manifest.clientVersion==='string'&&Number.isFinite(Date.parse(manifest.exportedAt))&&Array.isArray(files));
  files.sort(pathOrder);
  const byName=new Map(files.map(f=>[f.path,f]));
  ensure(byName.size===files.length&&files.length+1===zip.entries.size&&byName.has('job.json')&&byName.has('desktop.json')&&
    files.every(f=>zip.entries.has(f.path)&&allowed(f.path,scope,source==='local')),'ZIP 文件集合与清单或白名单不符。');
  ws.mkdir(path.join(dir,'papers'));ws.mkdir(path.join(dir,'records'));
  const data=new Map();
  for(const {path:p,bytes,sha256} of files){
    const buf=zip.read(p);
    ensure(buf.length===bytes&&hash(buf)===sha256,'作业包字节数或 SHA-256 校验失败。');
    if(img(p))checkImage(p,buf,sha256);
    else if(p.endsWith('.md'))scan(decode(buf));
    else{
      const obj=json(buf);
      normalize(p,obj);
      data.set(p,obj);
    }
    const dest=path.join(dir,p);
    ws.mkdir(path.dirname(dest));
    fs.writeFileSync(dest,data.has(p)?encode(data.get(p)):buf,{flag:'wx',mode:0o600});
  }
  const m=validateJob(dir,data,byName,manifest);
  const {pendingCount,teacherPending}=ws.snapshot(dir);
  return {manifest,meta:m,pendingCount,teacherPending};
}

function matches(root,{scope,binding,source}){
  if(!root||!fs.existsSync(root))return [];
  const dirs=[];
  for(const id of fs.readdirSync(root)){
    const dir=path.join(root,id);
    if(!uuid(id)||!fs.lstatSync(dir).isDirectory())continue;
    if(!fs.lstatSync(path.join(dir,'desktop.json'),{throwIfNoEntry:false})?.isFile())continue;
    const m=ws.metaFor(dir);
    if(m.kind!==source||ws.currentScope(dir,m)!==scope)continue;
    const key=source==='local'?localBinding(scope,new Map(ws.papers(dir).map(name=>{
      const file=path.join(dir,'papers',name);
      valid(fs.lstatSync(file).isFile());
      return ['papers/'+name,{sha256:hash(fs.readFileSync(file))}];
    }))):m.binding;
    if(key===binding)dirs.push(dir);
  }
  return dirs;
}
function processPackage(file,root,opts){
  if(root)ws.mkdir(root);
  const temp=fs.mkdtempSync(path.join(root||os.tmpdir(),'.import-'));
  try{
    const {manifest,meta,pendingCount,teacherPending}=unpack(file,temp);
    const same=matches(root,manifest);
    const identical=same.some(dir=>{
      try{
        return isDeepStrictEqual(collect(dir).files,manifest.files);
      }catch{return false;}
    });
    const conflict=identical?'identical':same.length?'different':null;
    const preview={...manifest,conflict,pendingCount,teacherPending,readOnly:!!conflict};
    if(!opts)return preview;
    if(opts.preview)ensure(identity(preview)===identity(opts.preview),'作业包或冲突状态已变，请重新预检。');
    ensure(!identical,'已有相同作业，无需重复导入。');
    const id=randomUUID(),dir=path.join(root,id),readOnly=!!conflict;
    save(path.join(temp,'desktop.json'),{...meta,id,cloudProfileId:null,updated:Date.now(),readOnly,
      needsVerification:meta.kind==='istudyway'&&(manifest.checked>0||pendingCount>0||teacherPending)});
    valid(!fs.existsSync(dir));
    fs.renameSync(temp,dir);
    return {dir,id,readOnly,conflict,pendingCount,teacherPending};
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
const inspectArchive=(file,root)=>processPackage(file,root);
const importJob=(file,root,opts={})=>processPackage(file,root,opts);
function promoteJob(dir){
  const meta=ws.metaFor(dir);
  ensure(meta.readOnly,'该作业已可写。');
  const scope=ws.currentScope(dir,meta),source=meta.kind;
  const binding=source==='local'?collect(dir).info.binding:meta.binding;
  // Demote first. Even an interrupted switch cannot create two writers.
  for(const other of matches(path.dirname(dir),{scope,source,binding})){
    if(!ws.metaFor(other).readOnly)ws.update(other,{readOnly:true});
  }
  ws.update(dir,{readOnly:false,needsVerification:source==='istudyway'});
}
module.exports={exportJob,inspectArchive,importJob,promoteJob};
