'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {identity}=require('../engine/policy.cjs');
const {storageError}=require('../orchestrator/diagnostic-logs.cjs');
const qr={mode:'qr',profileId:'qr'};
function gateway(raw){
  const error='请输入有效的 HTTPS 地址，不含账号、密码、参数或片段。';
  if(typeof raw!=='string'||raw.length>1024||!/^https:\/\/[^/]/i.test(raw)||/[?#\\\s\x00-\x1f]/.test(raw))throw Error(error);
  let u;
  try{u=new URL(raw);}catch{throw Error(error);}
  if(!u.hostname||u.username||u.password||u.protocol!=='https:'||!u.hostname.replace(/\./g,''))throw Error(error);
  return u.href.replace(/\/$/,'');
}
function route(p){
  // The existing desktop QR flow selects the domestic site.
  return !p||p.environment==='internal'?'internal':p.environment==='global'?'global':identity(['custom',gateway(p.baseUrl)]);
}
function profile(data,id,old){
  const {environment}=data,name=data.name?.trim(),apiKey=data.apiKey||old?.apiKey;
  if(!name||name.length>48||/[\x00-\x1f]/.test(name)||!['internal','global','custom'].includes(environment))throw Error('请核对账号名称与站点。');
  if(typeof apiKey!=='string'||!/^[!-~]{8,2048}$/.test(apiKey))throw Error('请填写有效的 API Key。');
  const baseUrl=environment==='custom'?gateway(data.baseUrl):null;
  if(old&&old.baseUrl!==baseUrl&&!data.apiKey)throw Error('更改网关时请重新输入 API Key。');
  return {id,name,apiKey,environment,baseUrl};
}
function accountStore(dir,storage){
  const file=path.join(dir,'codebuddy-accounts.bin');
  let db={version:1,active:qr,switchedAt:null,profiles:[]},lockError=null,saving=false;
  const unavailable='系统加密存储不可用或账号库无法解锁，请检查系统钥匙串。';
  async function available(){
    if(storage?.getSelectedStorageBackend?.()==='basic_text'||!await storage?.isAsyncEncryptionAvailable())throw Error('VAULT_UNAVAILABLE');
  }
  function find(id){
    if(lockError)throw lockError;
    if(id==='qr')return null;
    const p=db.profiles.find(x=>x.id===id);
    if(!p)throw Error('该账号已不存在，请重新选择。');
    return p;
  }
  async function load(){
    if(!fs.existsSync(file))return;
    try{
      await available();
      const stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.size>2**22)throw Error();
      const {result}=await storage.decryptStringAsync(fs.readFileSync(file));
      const next=JSON.parse(result);
      if(next.version!==1||!Array.isArray(next.profiles))throw Error();
      for(const p of next.profiles){
        if(!/^[0-9a-f-]{36}$/.test(p.id))throw Error();
        profile(p,p.id);
      }
      db=next;lockError=null;
      if((find(db.active.profileId)?'api':'qr')!==db.active.mode)throw Error();
    }catch(e){lockError=storageError(unavailable,e);throw lockError;}
  }
  function view(){
    if(lockError)return {locked:true,profiles:[],active:null};
    return {active:{...db.active},switchedAt:db.switchedAt,serviceRoute:route(find(db.active.profileId)),
      profiles:db.profiles.map(({id,name,apiKey,environment,baseUrl})=>({id,name,environment,baseUrl,tail:'****'+apiKey.slice(-4),serviceRoute:route({environment,baseUrl})}))};
  }
  async function change(action,data,beforeCommit){
    if(lockError)throw lockError;
    if(saving)throw Error('正在保存，请稍候。');
    const id=data.profileId,old=id?find(id):null;
    const next=structuredClone(db);
    if(action==='save'){
      if(id&&!old)throw Error('请选择 API 档案。');
      const p=profile(data,id||randomUUID(),old);
      if(old)next.profiles[next.profiles.findIndex(x=>x.id===id)]=p;
      else next.profiles.push(p);
      const labels=JSON.stringify(next.profiles.map(x=>[x.name,x.baseUrl]));
      if(/(?:ck_|sk-)[\w.-]+/i.test(labels)||[...db.profiles,p].some(x=>labels.includes(x.apiKey)))throw Error('请勿在名称或地址中填写密钥。');
      if(old&&db.active.profileId===id&&(route(old)!==route(p)||p.apiKey!==old.apiKey))next.switchedAt=Date.now();
    }else if(action==='delete'){
      if(!old||db.active.profileId===id)throw Error('请先切换至其他账号。');
      next.profiles=next.profiles.filter(x=>x.id!==id);
    }else if(action==='switch'&&id){
      next.active=old?{mode:'api',profileId:id}:qr;
      next.switchedAt=Date.now();
    }else throw Error('账号操作无效。');
    const tmp=file+'.'+randomUUID()+'.tmp';
    saving=true;
    try{
      await available();
      const cipher=await storage.encryptStringAsync(JSON.stringify(next));
      if(!Buffer.isBuffer(cipher)||!cipher.length||cipher.length>2**22)throw Error();
      fs.writeFileSync(tmp,cipher,{mode:0o600,flag:'wx',flush:true});
      beforeCommit?.();
      fs.renameSync(tmp,file);
      db=next;
    }catch(e){throw storageError(unavailable,e);}
    finally{saving=false;fs.rmSync(tmp,{force:true});}
    return view();
  }
  function context(engine,id=db.active.profileId){
    if(engine!=='codebuddy')return {profileId:'qr',authMode:'qr',switchedAt:null};
    const p=find(id);
    const base={profileId:id,authMode:p?'api':'qr',switchedAt:id===db.active.profileId?db.switchedAt:null,serviceRoute:route(p)};
    if(!p)return base;
    const config=path.join(dir,'codebuddy-config',id);
    fs.mkdirSync(config,{recursive:true,mode:0o700});
    return {...base,env:{CODEBUDDY_API_KEY:p.apiKey,CODEBUDDY_CONFIG_DIR:config,
      ...(p.environment==='internal'?{CODEBUDDY_INTERNET_ENVIRONMENT:'internal'}:{}),
      ...(p.environment==='custom'?{CODEBUDDY_BASE_URL:p.baseUrl}:{})}};
  }
  function status(usage){
    if(lockError)return [];
    const stats=usage.view(null,db.profiles.map(({id})=>({id}))).codebuddy;
    return [null,...db.profiles].map(p=>{
      const profileId=p?.id??'qr';
      const {connection,incident}=stats[profileId]||{};
      return {profileId,name:p?.name??'微信扫码',authMode:p?'api':'qr',
        site:p?.environment??'internal',active:profileId===db.active.profileId,
        connected:connection?.ok??null,reason:incident?.reason??null,resetAt:incident?.resetAt??null};
    });
  }
  function nextProfile(serviceRoute,tried){
    if(lockError)return;
    const ids=[...db.profiles.map(p=>p.id),'qr'];
    const start=ids.indexOf(db.active.profileId)+1;
    return [...ids.slice(start),...ids.slice(0,start)].find(id=>!tried.has(id)&&route(find(id))===serviceRoute);
  }
  function mask(line){
    for(const p of db.profiles)line=line.replaceAll(p.apiKey,'[REDACTED]');
    return line;
  }
  return {load,view,status,nextProfile,change,context,mask};
}
module.exports={accountStore,gateway,route};
