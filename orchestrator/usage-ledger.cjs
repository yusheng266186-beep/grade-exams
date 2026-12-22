'use strict';
// One writer per ledger (desktop main process or standalone commander). Fold live attempts into a
// snapshot on every flush so a killed worker still counts as a real launch.
const fs=require('node:fs'),path=require('node:path');
const {save}=require('../engine/records.cjs');
const {sum,resetTime}=require('./usage.cjs');
const day=ms=>{const d=new Date(ms);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');};
function ledger(dir,warn=()=>{}){
  const file=path.join(dir,'cli-usage.json');
  let db={rows:{},last:{}},timer,broken=false;
  try{
    if(fs.existsSync(file)){
      const old=JSON.parse(fs.readFileSync(file,'utf8'));
      if(!old.rows||!old.last)throw Error();
      db=old;
    }
  }catch{broken=true;warn();}
  const live=new Set();
  function fold(target,x){
    const {engine,profileId,authMode,switchedAt,jobId,date,runId,at,usage,reason,resetAt,connected}=x;
    const key=[engine,profileId,jobId,date].join('/'),account=engine+'/'+profileId;
    const old=target.rows[key],last=target.last[account];
    const stats=prev=>({...sum(prev?[prev,usage]:[usage]),at,authMode,switchedAt});
    target.rows[key]={engine,profileId,jobId,date,...stats(old)};
    if(!last||last.runId===runId||at>=last.at)
      target.last[account]={runId,jobId,...stats(last?.runId===runId?last:null)};
    if(reason)target.rows[key].incident={reason,at,resetAt};
    else if(old?.incident)target.rows[key].incident=old.incident;
    if(connected!=null)target.rows[key].connection={ok:connected,at};
    else if(old?.connection)target.rows[key].connection=old.connection;
  }
  function snapshot(){
    const copy=structuredClone(db);
    for(const x of live)fold(copy,x);
    return copy;
  }
  function flush(){
    clearTimeout(timer);timer=null;
    if(broken)return;
    try{
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      save(file,snapshot());
    }catch{warn();}
  }
  function track(engine,{profileId,authMode,switchedAt},jobId,runId=require('node:crypto').randomUUID()){
    const attempts=new Map();
    function receive({id,kind,usage,reason,resetAt,connected},now=Date.now()){
      if(kind==='start'&&!attempts.has(id)){
        const x={engine,profileId,authMode,switchedAt,jobId:jobId||null,runId,date:day(now),at:now,usage:{starts:1}};
        attempts.set(id,x);live.add(x);
      }
      const x=attempts.get(id);
      if(!x)return;
      if(usage){
        const value=k=>Number.isFinite(usage[k])&&usage[k]>=0?usage[k]:null;
        const status=k=>['known','partial'].includes(usage[k])?usage[k]:'unknown';
        x.usage={starts:1,modelCalls:value('modelCalls'),credits:value('credits'),tokens:value('tokens'),
          creditStatus:status('creditStatus'),tokenStatus:status('tokenStatus')};
      }
      if(kind==='finish'){
        if(['authFailed','quotaExhausted','rateLimited'].includes(reason))Object.assign(x,{reason,resetAt:resetTime(resetAt)});
        if(typeof connected==='boolean')x.connected=connected;
        x.at=now;
        fold(db,x);live.delete(x);attempts.delete(id);
      }
      timer??=setTimeout(flush,250);
    }
    function close(){
      for(const id of attempts.keys())receive({kind:'finish',id});
      if(timer)flush();
    }
    return {receive,close};
  }
  function view(jobId,profiles=[],now=Date.now()){
    const {rows,last}=snapshot();
    function get(engine,id){
      const items=Object.values(rows).filter(x=>x.engine===engine&&x.profileId===id);
      const latest=k=>items.map(x=>x[k]).filter(Boolean).sort((a,b)=>b.at-a.at)[0];
      return {today:sum(items.filter(x=>x.date===day(now))),job:jobId?sum(items.filter(x=>x.jobId===jobId)):null,
        run:last[engine+'/'+id],incident:latest('incident'),connection:latest('connection')};
    }
    return {broken,doubao:get('doubao','qr'),codebuddy:Object.fromEntries(['qr',...profiles.map(p=>p.id)].map(id=>[id,get('codebuddy',id)]))};
  }
  return {track,view,flush};
}
module.exports={ledger};
