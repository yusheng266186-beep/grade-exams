'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {randomUUID}=require('node:crypto');
const {AsyncLocalStorage}=require('node:async_hooks');
const {createController}=require('../../desktop/controller.cjs');
const {startAcpLogin}=require('../../desktop/codebuddy-acp-login.cjs');
const {createCloud}=require('./cloud.cjs');
const root=path.resolve(__dirname,'../..'),uiRoot=path.join(root,'desktop/ui');

function storageFor(bridge){
  // v4.0.0 stored the decoded bytes. Preserve the backend tag on new files.
  const tagged=cipher=>/^(ks1|fs1):/.test(cipher);
  return {
    getSelectedStorageBackend:()=>'keystore',
    isAsyncEncryptionAvailable:()=>bridge('vault.available'),
    async encryptStringAsync(text){
      const cipher=await bridge('vault.encrypt',{text});
      return Buffer.from(cipher,tagged(cipher)?'utf8':'base64');
    },
    async decryptStringAsync(bytes){
      const cipher=bytes.toString(tagged(bytes.subarray(0,4).toString())?'utf8':'base64');
      return {result:await bridge('vault.decrypt',{cipher})};
    }
  };
}
function nativeClient(url,token){
  return (op,body={})=>new Promise((resolve,reject)=>{
    const data=Buffer.from(JSON.stringify({op,body}));
    const req=http.request(url,{method:'POST',headers:{Connection:'close','X-Bridge-Token':token,'Content-Type':'application/json','Content-Length':data.length}},res=>{
      let raw='';
      res.setEncoding('utf8');
      res.on('data',part=>raw+=part);
      res.on('error',reject);
      res.on('end',()=>{
        try{
          const {value,error}=JSON.parse(raw);
          if(error||res.statusCode!==200)throw Error(error||'本机连接失败。');
          resolve(value);
        }catch(e){reject(e);}
      });
    });
    req.on('error',reject);
    req.end(data);
  });
}
function androidHost(paths,bridge,publish){
  const storage=storageFor(bridge),scope=new AsyncLocalStorage();
  const notify=(op,body)=>bridge(op,body).catch(e=>publish('notice',e.message));
  const cloud=createCloud(paths.userData,storage,bridge);
  let updates=Promise.resolve();
  const update=(op,body)=>{updates=updates.then(()=>notify(op,body));};
  // MCP requests run after brainSend has returned. Give each SAF export its own commit scope.
  const host={paths,storage,cloud,exportFile:desk,
    dialogs:{
      async showOpenDialog(options){
        const opened=await bridge('open',options);
        scope.getStore().importDir=opened.importDir;
        return opened;
      },
      showMessageBox:options=>bridge('message',options),
      async showSaveDialog(options){
        const save=await bridge('save',options);
        if(!save.canceled)scope.getStore().filePath=save.filePath;
        return save;
      }
    },
    power:{start:()=>update('keep',{on:true}),stop:()=>update('keep',{on:false})},
    ui:{
      platform:'android',capabilities:{resident:false,folder:false,drop:false,directory:false,tray:false},
      send(type,data){
        publish(type,data);
        if(['started','progress','finished'].includes(type))update('grading',{type,mode:data.mode,count:data.count,total:data.total});
      },
      openExternal:url=>bridge('external',{url}),
      trashItem(dir){
        const trash=path.join(paths.userData,'trash');
        fs.mkdirSync(trash,{recursive:true});
        fs.renameSync(dir,path.join(trash,randomUUID()));
      },
      startAuth({engine,cwd,onEnd}){
        if(engine!=='codebuddy')throw Error('Android 仅支持 CodeBuddy。');
        const task=startAcpLogin({...paths,cwd,onAuthUrl:url=>bridge('auth',{url})});
        task.result.then(()=>finish(0),()=>finish(1));
        function finish(code){void notify('authEnd',{code});onEnd(code);}
        return task;
      }
    }
  };
  const controller=createController(host);
  cloud.register(controller.send,controller.businessBusy,controller.matchLegacy);
  async function desk(op,body){
    if(op==='androidDim')return bridge('dim',{on:true});
    if(op==='cloudPages')return cloud.agentPages();
    if(op==='cloudNavigate')return cloud.navigate(body);
    if(op==='drop')throw Error('请使用文件选择器。');
    const save={};
    try{
      const result=await scope.run(save,()=>controller.call(op,body));
      if(save.filePath){
        const name=await bridge('commit',{filePath:save.filePath});
        if(op==='exportJob')return name;
      }
      return result;
    }finally{
      if(save.filePath)fs.rmSync(save.filePath,{force:true});
      if(save.importDir)fs.rmSync(save.importDir,{recursive:true,force:true});
    }
  }
  return {controller,cloud,desk};
}
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png',
  '.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf'};
function asset(url,token){
  if(url==='/'||url==='/index.html'){
    const html=fs.readFileSync(path.join(uiRoot,'index.html'),'utf8')
      .replace("connect-src 'none'","connect-src 'self'").replace("img-src 'self' data:","img-src 'self' data: blob:")
      .replace('<script src="app.js"',`<script src="/android-preload.js" data-token="${token}" defer></script><script src="app.js"`);
    return ['text/html',html];
  }
  if(url.includes('\\')||url.includes('\0')||url.split('/').includes('..'))return;
  let file=path.join(uiRoot,url);
  if(url==='/android-preload.js')file=path.join(__dirname,'preload-web.js');
  if(url.startsWith('/node_modules/katex/'))file=path.join(root,'desktop',url);
  if(['/engine/scoring.js','/engine/review.js','/orchestrator/model-presets.js'].includes(url))file=path.join(root,url);
  const type=types[path.extname(file)];
  if(type&&fs.statSync(file,{throwIfNoEntry:false})?.isFile())return [type,fs.readFileSync(file)];
}
async function start(env=process.env){
  const paths={userData:env.ANDROID_USER_DATA,temp:env.ANDROID_TEMP,runtimeDir:env.ANDROID_RUNTIME_DIR,nodeBin:env.ANDROID_NODE_BIN||process.execPath};
  const token=randomUUID(),secret=env.ANDROID_BRIDGE_TOKEN;
  const bridge=nativeClient(env.ANDROID_BRIDGE_URL,secret);
  if(env===process.env)delete process.env.ANDROID_BRIDGE_TOKEN;
  const streams=new Set();
  function publish(type,data){
    const frame='event: desk-event\ndata: '+JSON.stringify({type,data})+'\n\n';
    for(const res of streams)res.write(frame);
  }
  const {controller,desk,cloud}=androidHost(paths,bridge,publish);
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    function json(body,status=200){
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(body));
    }
    try{
      const {pathname,searchParams}=new URL(req.url,'http://127.0.0.1');
      const get=req.method==='GET',authorized=req.headers['x-desk-token']===token;
      if(get&&!pathname.startsWith('/api/')){
        // Only the WebView's initial request carries the bootstrap header.
        const item=asset(decodeURIComponent(pathname),authorized?token:'');
        if(!item)return json({error:'Not found'},404);
        res.writeHead(200,{'Content-Type':item[0]});return res.end(item[1]);
      }
      if(get&&pathname==='/api/health')return json({ok:true,port:server.address().port});
      const native=pathname==='/api/native';
      const events=get&&pathname==='/api/events';
      const valid=native?secret&&req.headers['x-bridge-token']===secret:
        authorized||events&&searchParams.get('token')===token;
      if(!valid)return json({error:'Unauthorized'},401);
      if(events){
        res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});
        res.write('retry: 1500\n\n');
        streams.add(res);
        const timer=setInterval(()=>res.write(': heartbeat\n\n'),20000);
        res.on('close',()=>{clearInterval(timer);streams.delete(res);});
        // Restore can finish between the initial desk call and EventSource connecting.
        cloud.sync();
        controller.send('online',cloud.state());
        return;
      }
      if(req.method!=='POST')return json({error:'Not found'},404);
      let raw='';req.setEncoding('utf8');
      for await(const part of req)raw+=part;
      const {op,body,key,args}=JSON.parse(raw);
      let value;
      if(native)cloud.changed(body);
      else if(pathname==='/api/desk')value=await desk(op,body);
      else if(pathname==='/api/portal')value=await cloud.portal(key,args);
      else return json({error:'Not found'},404);
      json({value:value??null});
    }catch(e){json({error:e.message},400);}
  });
  await new Promise((resolve,reject)=>{
    const listen=port=>server.listen(port,'127.0.0.1');
    server.once('error',e=>{
      if(e.code!=='EADDRINUSE')return reject(e);
      server.once('error',reject);listen(0);
    });
    server.once('listening',resolve);
    listen(Number(env.ANDROID_HOST_PORT??48219));
  });
  console.log('ANDROID_HOST_READY '+JSON.stringify({port:server.address().port,token}));
  cloud.restore();
  async function shutdown(){
    controller.close();controller.flush();
    await cloud.flush().catch(()=>{});cloud.close();process.exit();
  }
  process.once('SIGTERM',shutdown);
  server.once('close',()=>{process.off('SIGTERM',shutdown);controller.close();cloud.close();});
  return server;
}
if(require.main===module)start().catch(e=>{console.error(e);process.exit(1);});
module.exports={start,nativeClient,storageFor};
