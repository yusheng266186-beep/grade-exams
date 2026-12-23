'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const context=require('./cli-context.cjs');
const {ALLOWED_EFFORTS,allowedEfforts,BUILTIN_MODELS}=require('./model-presets.js');

function normalize(engine,items){
  const presets=BUILTIN_MODELS[engine];
  const reserved=new Map(presets.flatMap(m=>[[m.name,m.cliId],[m.cliId,m.cliId]]));
  const models=[],ids=new Set();
  for(const item of items){
    if(!item||typeof item!=='object')continue;
    const meta=item._meta||{};
    const id=item.cliId??item.modelId??item.id;
    if(typeof id!=='string'&&!Number.isFinite(id))continue;
    const cliId=String(id).trim();
    const preset=presets.find(m=>m.cliId===cliId);
    let name=preset?.name||String(item.name||cliId).trim();
    const auto=engine==='doubao'?cliId==='9':cliId==='default-model';
    if(auto||/^auto$/i.test(String(item.name||cliId).trim())||item.supportsImages===false||meta.supportsImages===false)continue;
    if(!cliId||!name||ids.has(cliId)||
      /[\x00-\x1f\x7f]/.test(name+cliId)||cliId.startsWith('-'))continue;
    const options=meta.effortOptions;
    const efforts=allowedEfforts(options===undefined?item.efforts:
      Array.isArray(options)?options.map(o=>o?.value??o):[]);
    if(!efforts.length)continue;
    if(reserved.has(name)&&reserved.get(name)!==cliId)name+=' ('+cliId+')';
    if(name.length>128||reserved.has(name)&&reserved.get(name)!==cliId)continue;
    const raw=meta.credits??item.credits;
    const credits=typeof raw==='string'?Number(raw.trim().match(/^x?(\d+(?:\.\d+)?)(?:\s*credits)?$/i)?.[1]):raw;
    models.push({name,cliId,efforts,credits:Number.isFinite(credits)&&credits>=0?credits:null});
    ids.add(cliId);
    reserved.set(name,cliId);
  }
  const first=models.findIndex(m=>m.cliId===presets[0].cliId);
  if(first>0)models.unshift(...models.splice(first,1));
  return models;
}

function parseDoubaoModelList(stdout){
  const lines=typeof stdout==='string'?stdout.split(/\r?\n/):[stdout];
  for(let msg of lines){
    if(typeof msg==='string')try{msg=JSON.parse(msg);}catch{continue;}
    if(msg?.type==='result'&&msg.result?.type==='model_list'&&Array.isArray(msg.result.models))
      return normalize('doubao',msg.result.models);
  }
  return [];
}
function parseCodebuddyModels(response){
  const items=Array.isArray(response)?response:response?.result?.models?.availableModels;
  return Array.isArray(items)?normalize('codebuddy',items):[];
}

// No grading lane, usage tracker, workspace files or prompt in this protocol.
async function fetchLiveModels(engine,{timeoutMs=15000,signal}={}){
  signal?.throwIfAborted();
  if(!Object.hasOwn(BUILTIN_MODELS,engine))throw Error('请选择豆包或 CodeBuddy。');
  const bin=require('./config.cjs').findBin(engine);
  if(!bin)throw Error('未找到 '+engine+' CLI，请先安装并登录。');
  const acp=engine==='codebuddy';
  const args=acp?['--acp','--strict-mcp-config','--tools','','--setting-sources','user']:['model','list','--json'];
  const {cliCommand,killProcessTree}=require('./cli-runner.cjs');
  const spec=cliCommand(engine,bin,args);
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'grade-models-'));
  try{
    return await new Promise((resolve,reject)=>{
      const child=spawn(spec.exe,spec.args,{
        cwd,env:context.cliEnv(engine),windowsHide:true,shell:spec.shell,detached:process.platform!=='win32'
      });
      let phase=1,done=false,auth=false;
      const cancel=()=>finish(null,'模型查询已取消。');
      signal?.addEventListener('abort',cancel,{once:true});
      const timer=setTimeout(()=>finish(null,'查询模型超时，请检查网络和登录状态后重试。'),timeoutMs);
      function finish(models,message){
        if(done)return;
        done=true;
        clearTimeout(timer);
        signal?.removeEventListener('abort',cancel);
        child.stdin.end();
        killProcessTree(child);
        if(models?.length)resolve(models);
        else reject(Error(message||(auth?'未登录或鉴权失败，请重新登录或检查 API Key 和站点。':'未获取到可用模型，请检查登录状态、网络和站点。')));
      }
      const checkAuth=text=>{if(/\b401\b|unauthori[sz]ed|auth(?:entication)? (?:failed|required)|not logged in|login required|未登录|请先登录|鉴权失败/i.test(text))auth=true;};
      const send=(id,method,params)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
      child.once('error',()=>finish(null,'无法启动模型查询，请检查 CLI 安装。'));
      child.stdin.on('error',()=>finish());
      child.stderr.setEncoding('utf8').on('data',checkAuth);
      const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
      lines.on('line',line=>{
        if(done)return;
        let msg;
        try{msg=JSON.parse(line);}catch{checkAuth(line);return;}
        if(!acp){
          if(msg?.result?.type==='model_list'&&msg.type==='result'&&Array.isArray(msg.result.models))finish(parseDoubaoModelList(msg));
          else checkAuth(line);
          return;
        }
        if(msg?.id!==phase||msg.method)return;
        if(msg.error||!msg.result){checkAuth(line);return finish();}
        if(phase===1){
          phase=2;
          send(2,'session/new',{cwd,mcpServers:[]});
        }else finish(parseCodebuddyModels(msg));
      });
      child.once('close',()=>finish());
      if(acp)send(1,'initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'grade-exams',version:'4.1.0'}});
      else child.stdin.end();
    });
  }finally{fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3});}
}

function readCatalogCache(file=process.env.JW_MODEL_CATALOG){
  if(file&&fs.existsSync(file)){
    try{
      const data=JSON.parse(fs.readFileSync(file,'utf8'));
      if(data&&typeof data==='object'&&!Array.isArray(data))return data;
    }catch{}
  }
  return {};
}
const currentRoute=()=>context.publicInfo().serviceRoute||'internal';
const cacheKey=(engine,route)=>engine==='codebuddy'?'codebuddy:'+route:'doubao';
function writeCatalogCache(file,engine,models,serviceRoute=currentRoute()){
  if(!Object.hasOwn(BUILTIN_MODELS,engine)||!Array.isArray(models))throw Error('模型目录无效。');
  const list=normalize(engine,models);
  if(!list.length)throw Error('无可用模型，已保留原目录。');
  const cache=readCatalogCache(file);
  const entry={updatedAt:Date.now(),models:list};
  cache[cacheKey(engine,serviceRoute)]=entry;
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(tmp,JSON.stringify(cache),{mode:0o600,flag:'wx'});
    fs.renameSync(tmp,file);
  }finally{fs.rmSync(tmp,{force:true});}
  return entry;
}
function getCatalog(cacheFile=process.env.JW_MODEL_CATALOG,serviceRoute=currentRoute()){
  const cache=readCatalogCache(cacheFile);
  return Object.fromEntries(Object.entries(BUILTIN_MODELS).map(([engine,builtin])=>{
    const entry=cache[cacheKey(engine,serviceRoute)];
    const live=Array.isArray(entry?.models)?normalize(engine,entry.models):[];
    return [engine,{models:live.length?live:builtin,updatedAt:live.length?entry.updatedAt:null,
      source:live.length?'live':'builtin',serviceRoute:engine==='codebuddy'?serviceRoute:null}];
  }));
}
function modelInfo(engine,model,cacheFile,serviceRoute){
  if(!Object.hasOwn(BUILTIN_MODELS,engine))return;
  const match=m=>m.name===model||m.cliId===model;
  return getCatalog(cacheFile,serviceRoute)[engine].models.find(match)||BUILTIN_MODELS[engine].find(match);
}
function resolveDynamicCliId(engine,model,cacheFile,serviceRoute){
  return modelInfo(engine,model,cacheFile,serviceRoute)?.cliId;
}
module.exports={ALLOWED_EFFORTS,BUILTIN_MODELS,parseDoubaoModelList,parseCodebuddyModels,fetchLiveModels,
  readCatalogCache,writeCatalogCache,getCatalog,modelInfo,resolveDynamicCliId};
