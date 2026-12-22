'use strict';
// Local, opt-in NDJSON transport. Never expose Electron, IPC, or arbitrary page operations.
const fs=require('node:fs'),net=require('node:net'),path=require('node:path');
const {once}=require('node:events');
const calls=new Set(['init','refreshModels','list','get','create','save','review','start','stop','capture','history','image','fetchImage',
  'cloudList','pickTask','openCloud','online','answer','assist','cancelAssist','peerStats','codebuddyStatus','switchCodebuddy','cloudProfiles','switchCloudProfile']);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const isWindows=process.platform==='win32';
function endpoint(argv){
  const flags=argv.filter(s=>s.startsWith('--agent-bridge='));
  if(!flags.length)return null;
  const name=flags[0].slice('--agent-bridge='.length);
  if(flags.length!==1||/[\0\r\n]/.test(name)||(isWindows
    ? !/^\\\\\.\\pipe\\[a-z0-9_.-]{1,200}$/i.test(name)
    : !path.isAbsolute(name)||Buffer.byteLength(name)>(process.platform==='darwin'?103:107)))
    throw Error('请指定一个本机套接字绝对路径或 Windows 本机命名管道。');
  return name;
}

async function dispatch({version,cloud,call,status},op,body={}){
  if(!object(body))throw Error('请求参数无效。');
  switch(op){
    case 'status':{
      const {active,lastFinished}=status();
      return {version,online:cloud.state(),pages:cloud.agentPages(),active,lastFinished};
    }
    case 'call':{
      const {op:name,args={}}=body;
      if(!calls.has(name)||!object(args))throw Error('不允许此业务操作或参数。');
      if(name==='refreshModels'&&Object.keys(args).some(k=>k!=='engine'||!['doubao','codebuddy'].includes(args.engine)))throw Error('只能指定豆包或 CodeBuddy。');
      if(['codebuddyStatus','cloudProfiles'].includes(name)&&Object.keys(args).length)throw Error('账号查询无需参数。');
      if(name==='switchCodebuddy'||name==='switchCloudProfile'){
        if(Object.keys(args).length!==1||typeof args.profileId!=='string'||!args.profileId)throw Error('只能选择已保存的账号。');
        if(name==='switchCloudProfile'&&status().active)throw Error('任务进行中，无法切换教师。');
        return call(name,{profileId:args.profileId});
      }
      const result=await call(name,args);
      // Also cover get/save/capture, which return whole desktop snapshots.
      const p=result?.peerStats;
      if(!p)return result;
      const {peerSummary}=require('./ui/assistant-core.js');
      const summary=peerSummary(p);
      if(name==='peerStats'&&summary){
        summary.currentIndex=p.currentIndex;
        summary.blocks=p.blocks.map(({type,markingBlockAttrId,blockNum},i)=>({
          type,markingBlockAttrId,blockNum:Number.isFinite(blockNum)?blockNum:null,
          ...peerSummary({...p,currentIndex:i}),averageFetchedAt:p.summaries[i].fetchedAt??null
        }));
      }
      return {...result,peerStats:summary};
    }
    case 'cloudInspect':return cloud.inspect();
    case 'cloudNavigate':return cloud.navigate(body);
    default:throw Error('不支持的控台操作。');
  }
}

// Defense in depth for log lines, exceptions and future changes to business responses.
const {maskKeys,keyName}=require('../orchestrator/diagnostic-logs.cjs');
function redact(key,value){
  if(keyName.test(key))return;
  if(typeof value==='string')value=maskKeys(value);
  if(/^(?:account|baseUrl|tail|userName|password|passwd|cookies?|safeStorage|authorization|accessToken|refreshToken|sessionId|secret)$/i.test(key))return;
  if(typeof value==='string'&&!value.startsWith('data:image/')&&
    /codebuddy-accounts\.bin|cloud-account\.bin|safeStorage|\b(?:set-cookie|cookie|authorization|bearer)\b|(?:账号|密码|password|passwd|account|username|(?:access[_-]?)?token|sid)["']?\s*[:=：]/i.test(value))
    return '[已隐藏]';
  return value;
}
async function reply(line,api){
  let id=null;
  try{
    let req;
    try{req=JSON.parse(line);}catch{throw Error('请求 JSON 无效。');}
    if(!object(req)||!(typeof req.id==='string'||Number.isSafeInteger(req.id)))throw Error('请求编号无效。');
    id=req.id;
    const value=await dispatch(api,req.op,req.body);
    return JSON.stringify({id,value:value??null},redact);
  }catch(e){
    return JSON.stringify({id,error:e.message||'操作失败。'},redact);
  }
}
async function serve(socket,api){
  // A single assistant request can contain up to 48 MB of base64-encoded scans.
  const limit=68*1024*1024;
  socket.setEncoding('utf8');
  let buffer='';
  for await(const chunk of socket){
    buffer+=chunk;
    let end;
    while((end=buffer.indexOf('\n'))>=0){
      if(end>limit)throw Error('请求过长。');
      const line=buffer.slice(0,end);
      buffer=buffer.slice(end+1);
      if(!line.trim())continue;
      const data=await reply(line,api);
      if(socket.destroyed)return;
      if(!socket.write(data+'\n'))await once(socket,'drain');
    }
    if(buffer.length>limit)throw Error('请求过长。');
  }
  socket.end();
}

function removeSocket(name,original){
  const st=fs.lstatSync(name,{throwIfNoEntry:false});
  if(st?.isSocket()&&st.dev===original.dev&&st.ino===original.ino)fs.unlinkSync(name);
}
async function clearStale(name){
  const st=fs.lstatSync(name,{throwIfNoEntry:false});
  if(!st)return;
  if(!st.isSocket()||st.uid!==process.getuid())throw Error('控台路径已被占用。');
  const probe=net.createConnection({path:name});
  probe.setTimeout(1000,()=>probe.destroy(Error('控台路径检查超时。')));
  try{
    await once(probe,'connect');
    throw Error('控台已经在运行。');
  }catch(e){
    if(e.code!=='ECONNREFUSED'&&e.code!=='ENOENT')throw e;
    removeSocket(name,st);
  }finally{probe.destroy();}
}
async function start(api,argv=process.argv){
  const name=endpoint(argv);
  if(!name)return null;
  if(!isWindows)await clearStale(name);
  const clients=new Set();
  let original,closed=false;
  const server=net.createServer({allowHalfOpen:true},socket=>{
    if(closed)return socket.destroy();
    clients.add(socket);
    socket.once('close',()=>clients.delete(socket));
    serve(socket,api).catch(()=>socket.destroy());
  });
  function close(){
    if(closed)return;
    closed=true;
    for(const socket of clients)socket.destroy();
    server.close();
    if(original)removeSocket(name,original);
  }
  try{
    // Restrict access from the instant of bind, before the listening event.
    const mask=!isWindows&&process.umask(0o077);
    try{server.listen({path:name});}finally{if(!isWindows)process.umask(mask);}
    await once(server,'listening');
    if(!isWindows){
      original=fs.lstatSync(name);
      if(!original.isSocket()||original.uid!==process.getuid())throw Error('控台套接字无效。');
      fs.chmodSync(name,0o600);
    }
    server.on('error',close);
    return {close};
  }catch(e){close();throw e;}
}
module.exports={start,serve,endpoint};
