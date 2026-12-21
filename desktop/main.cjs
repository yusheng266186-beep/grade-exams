'use strict';
const {app,BrowserWindow,Menu,dialog,shell,ipcMain,powerSaveBlocker}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const {fork}=require('node:child_process');
const ws=require('./workspace.cjs'), cloud=require('./cloud.cjs'),demo=require('./demo.cjs');
const {operations,rating}=require('./worker.cjs');
const {identity,load}=require('../engine/policy.cjs');
const {save}=require('../engine/records.cjs');
const {fingerprint}=require('./rubric-agent.cjs');
const {version}=require('./package.json');
const isMac=process.platform==='darwin';
const rt=app.isPackaged?path.join(process.resourcesPath,'runtime'):process.env.JW_CLI_ROOT||path.resolve(__dirname,'build/.cache/darwin-arm64');
const node=path.join(rt,isMac?'bin/node':'node.exe');
function env(){
  const e={...process.env,JW_CLI_ROOT:rt,DISABLE_AUTOUPDATER:'1',CODEBUDDY_DISABLE_AUTOUPDATE:'1'};
  for(const k of Object.keys(e)) if(/^(path|node_options|node_path|electron_run_as_node|node_channel_fd)$/i.test(k))delete e[k];
  return {...e,PATH:path.dirname(node)+path.delimiter+(process.env.PATH||process.env.Path||'')};
}
let main,root,active,login,inDialog=false,quitting=false,changing=false;
function send(type,data){
  if(main&&!main.isDestroyed())main.webContents.send('desk-event',{type,data});
}
function toFront(){
  if(main.isMinimized())main.restore();
  main.show();main.focus();
}
function resolveDir(id) {
  ws.ensure(typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id),'请先选择作业。');
  const p=path.join(root,id);
  ws.ensure(fs.lstatSync(p).isDirectory()&&ws.metaFor(p).id===id,'找不到该作业。');
  return p;
}
function list(){
  return fs.readdirSync(root).flatMap(id=>{
    try{return [ws.summary(resolveDir(id))];}catch{return [];}
  }).sort((a,b)=>b.updated-a.updated);
}
function launch(script,args,cwd){
  ws.ensure(fs.existsSync(node),'未找到内置 Node，请重新安装。');
  return fork(path.join(__dirname,script),args,{execPath:node,execArgv:[],cwd,env:env(),silent:true,windowsHide:true,serialization:'json'});
}
let chat=null;
function cancelChat(){
  if(!chat)return;
  chat.cancelled=true;
  if(chat.proc.connected)chat.proc.send({type:'cancel'},()=>{});
}
async function chatRequest(dir,b){
  ws.ensure(!chat&&!login&&!preparation&&!changing,'请等上次操作结束。');
  ws.ensure(!active,'阅卷中请用本机指令查询进度，结束后再问模型。');
  const x=dir?ws.snapshot(dir):null;
  if(b.sources?.length){
    ws.ensure(b.authorizePages===true,'请先确认所选原图和接收服务。');
    if(b.sources.some(r=>!['question','answer','upload'].includes(r.kind)))ws.ensure(x&&x.kind!=='demo'&&['engine','model','effort'].every(k=>b[k]===x.settings[k]),'题目或评分服务已变化，请重新选择原卷。');
  }
  const data={question:b.question,history:b.history,sources:b.sources,authorizePages:b.authorizePages,context:require('./assistant.cjs').context(x,b.include===true),
    engine:b.engine,model:b.model,effort:b.effort};
  const proc=launch('assistant.cjs',[],app.getPath('temp'));
  const task=chat={proc};
  proc.stderr.resume();proc.stdout.resume();
  const timer=setTimeout(()=>{if(chat===task)cancelChat();},b.sources?.length?250000:100000);
  const limit=setTimeout(()=>proc.kill(),b.sources?.length?255000:105000);
  try{
    return await new Promise((resolve,reject)=>{
      let result;
      proc.once('message',r=>{result=r;});
      proc.once('error',()=>{result={error:'无法启动阅卷助手。'};});
      proc.once('close',()=>{
        if(task.cancelled)return reject(Error('已取消提问。'));
        if(result?.value)return resolve(result.value);
        reject(Error(result?.error||'服务没有返回结果，请重试。'));
      });
      proc.send({type:'ask',data});
    });
  }finally{clearTimeout(timer);clearTimeout(limit);chat=null;}
}
let preparation=null;
async function prepareMaterials(type,data){
  ws.ensure(!preparation&&!login&&!active,'请先结束当前任务或服务登录。');
  const proc=launch('rubric-agent.cjs',[],app.getPath('temp'));
  const task=preparation={proc,type};
  const blocker=powerSaveBlocker.start('prevent-app-suspension');
  const timer=setTimeout(()=>{task.timeout=true;proc.kill();},type==='parse'?60000:265000);
  proc.stderr.resume();proc.stdout.resume();
  try{
    return await new Promise((resolve,reject)=>{
      let reply;
      proc.once('message',message=>{reply=message;});
      proc.on('error',()=>{reply={error:'无法运行材料处理程序，请检查安装包。'};});
      proc.once('close',()=>{
        if(task.cancelled)return reject(Error('已取消，原细则保留。'));
        if(task.timeout)return reject(Error('处理超时，请减少选中页数后再试。'));
        if(reply?.value)return resolve(reply.value);
        reject(Error(reply?.error||'处理未完成，请检查文件格式或服务登录状态。'));
      });
      proc.send({type,data});
    });
  }finally{
    clearTimeout(timer);
    if(powerSaveBlocker.isStarted(blocker))powerSaveBlocker.stop(blocker);
    preparation=null;
    if(quitting)app.quit();
  }
}
function cancelMaterials(){
  if(!preparation)return;
  preparation.cancelled=true;
  if(preparation.type==='parse')preparation.proc.kill();
  else if(preparation.proc.connected)preparation.proc.send({type:'stop'});
}
function endLogin(){
  const proc=login;login=null;
  proc?.cleanup?.();
  if(proc?.connected){
    proc.send({type:'stop'});
    setTimeout(()=>{if(proc.exitCode==null)proc.kill();},1800).unref();
  }
}
function auth(engine,terminal=false,switching=false){
  ws.ensure(['doubao','codebuddy'].includes(engine),'请选择服务。');
  ws.ensure(!login&&!active,'请先结束当前任务。');
  const cwd=path.join(app.getPath('userData'),'account');ws.mkdir(cwd);
  const cb=engine==='codebuddy';
  const proc=launch('auth.cjs',[engine,cb?(switching?'switch':'image'):terminal?'terminal':'image'],cwd);login=proc;
  const failed=()=>{if(proc===login){endLogin();send('authEnd',1);}};
  let stopQr,timeout=cb&&setTimeout(failed,45000);
  proc.cleanup=()=>{clearTimeout(timeout);stopQr?.();};
  proc.on('message',text=>{
    if(proc!==login)return;
    if(cb){
      if(!text?.authorize||stopQr)return;
      try{
        stopQr=require('./codebuddy-login.cjs').officialQr(text.authorize,qr=>{
          if(proc!==login)return;
          clearTimeout(timeout);timeout=setTimeout(failed,120000);
          send('loginQr',qr);
        },failed);
      }catch{failed();}
    }else if(typeof text==='string')send('terminal',text);
    else if(text?.qr)send('loginQr',text.qr);
  });
  proc.on('error',e=>send('notice',e.message));
  proc.stderr.on('data',()=>{});
  proc.on('close',code=>{proc.cleanup();if(proc===login){login=null;send('authEnd',code);}});
}
function run(dir,mode,ok,review,proposal){
  ws.ensure(!active&&!login&&operations.includes(mode),'请先结束进行中的任务。');
  const data=ws.metaFor(dir);
  if(rating.includes(mode)||['check','probe'].includes(mode)){
    ws.ensure(ok===true&&review===identity({id:data.id,mode,stamp:fingerprint(data),proposal}),'当前任务或细则已变，请重新核对后确认。');
    ws.validateOptions(data.settings,data.kind!=='demo');
  }
  const proc=launch('worker.cjs',[],dir);
  const blocker=powerSaveBlocker.start('prevent-app-suspension');
  const task=active={proc,id:data.id,mode,logs:[]};
  const log=line=>{
    const text=line.replace(/\bsid=\S+/g,'').replaceAll(dir,'作业目录').trim().slice(0,800);
    if(!text)return;
    task.logs.push(text);if(task.logs.length>160)task.logs.shift();
    send('line',text);
  };
  for(const stream of [proc.stdout,proc.stderr]){
    const lines=require('node:readline').createInterface({input:stream});
    lines.on('line',line=>log(line));
  }
  let result;
  proc.on('message',async ({type,data})=>{
    if(active!==task)return;
    if(type==='result'){result=data;return;}
    if(type==='page'){
      try{
        const write=data.op==='submit'||data.op==='correct';
        ws.ensure(!write||data.op==='submit'&&['once','full'].includes(mode)||data.op==='correct'&&['teacher','revision','recalculate'].includes(mode),'当前操作范围不允许写入。');
        const value=await cloud.page(data.op,data.arg);
        if(proc.connected)proc.send({type:'reply',id:data.id,value});
      }catch(e){
        if(proc.connected)proc.send({type:'reply',id:data.id,value:{error:e.message,notSent:e.notSent===true}});
      }
    }else{
      if(type==='question')task.question=data;
      if(type==='activity')task.activity=data;
      if(type==='progress'&&task.binding)cloud.updateProgress(task.binding,data);
      send(type,data);
    }
  });
  proc.once('error',e=>{result={ok:false,error:e.message}});
  proc.once('close',()=>{
    if(powerSaveBlocker.isStarted(blocker))powerSaveBlocker.stop(blocker);
    if(active===task)active=null;
    result??={ok:false,error:'进程提前结束，请先核对本批记录。'};
    try{ws.update(dir,{lastRun:{mode,at:Date.now(),...result,logs:task.logs.slice(-100)}});}catch{}
    send('finished',{...result,mode,id:data.id});
    if(quitting)app.quit();
  });
  const ack=identity({job:data.job,cfg:data.settings,mode,proposal});
  task.binding=data.binding;
  proc.send({type:'start',data:{dir,mode,ack,proposal}});
}
function stop(){
  if(!active?.proc.connected)return;
  const proc=active.proc;
  proc.send({type:'stop'});
  active.question=null;
  if(['check','probe'].includes(active.mode))setTimeout(()=>{if(proc.connected)proc.kill()},3000).unref();
}
async function capture(dir){
  const preview=await cloud.page('preview',{});
  if(!dir){
    const old=list().find(v=>v.kind==='istudyway'&&ws.metaFor(resolveDir(v.id)).binding===preview.binding);
    dir=old?resolveDir(old.id):ws.init(root,'istudyway');
  }
  ws.bindOnline(dir,preview);
  cloud.updateProgress(preview.binding,{count:preview.count,total:preview.total});
  return ws.snapshot(dir);
}
async function cloudHistory(dir){
  const info=ws.metaFor(dir);
  ws.ensure(info.binding,'请先关联在线题目。');
  const {question,block,maxScore,step}=info.job;
  const history=await cloud.page('history',{scope:info.scope,binding:info.binding,target:{question,block,maxScore,step}});
  ws.ensure(history.binding===info.binding&&history.scope===info.scope,'平台题目已变化。');
  const progress={count:history.count,total:history.total};
  ws.update(dir,{progress});
  cloud.updateProgress(info.binding,progress);
  const local=new Map(ws.snapshot(dir).rows.map(r=>[r.id,r.score]));
  const rows=history.marks.map((x,i)=>({id:x.id,number:i+1,score:x.score,local:local.get(x.id)??null}));
  const found=new Set(rows.map(x=>x.id));
  for(const [id,score] of local)if(!found.has(id))rows.push({id,number:null,score:null,local:score});
  return {rows,progress};
}
async function saveAs(name,content){
  const res=await dialog.showSaveDialog(main,{defaultPath:name,showOverwriteConfirmation:true});
  if(res.canceled)return false;
  fs.writeFileSync(res.filePath,content,{mode:0o600});return true;
}
async function call(op,b){
  const dir=b.id?resolveDir(b.id):null;
  switch(op){
    case 'init':return {version,fullscreen:main.isFullScreen(),models:ws.models,list:list(),platform:process.platform,
      active:active?{id:active.id,mode:active.mode,logs:active.logs,question:active.question,activity:active.activity}:null,
      components:{node:fs.existsSync(node),codebuddy:fs.existsSync(path.join(rt,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy')),doubao:fs.existsSync(path.join(rt,'doubao',isMac?'doubao':'doubao.exe'))}};
    case 'list':return list();
    case 'assist':return chatRequest(dir,b);
    case 'cancelAssist':cancelChat();return;
    case 'get':return ws.snapshot(dir);
    case 'image':return ws.imageData(dir,b.row);
    case 'folder':{
      const folder=dir?path.join(dir,({records:'records',papers:'papers',calibration:'calibration'})[b.what]||''):root;
      const err=await shell.openPath(folder);if(err)throw Error(err);
      return;
    }
    case 'export':{
      const m=ws.metaFor(dir);
      if(b.kind==='rubric')return saveAs('评分细则.json',JSON.stringify(m.job,null,2));
      if(b.kind==='report'){
        const scope=ws.currentScope(dir,m);ws.ensure(/^[a-f0-9]{64}$/.test(scope),'题目无效。');
        const audit=ws.json(path.join(dir,'records',scope+'-audit.json'));
        ws.ensure(audit,'还没有抽查记录。');
        return saveAs('抽查报告.md',require('../engine/audit.cjs').report(audit));
      }
      return saveAs(b.kind==='trial'?'试评记录.csv':'阅卷成绩.csv',ws.csv(dir,b.kind==='trial'));
    }
    case 'openCloud':cloud.open(b.key);return;
    case 'online':return cloud.state();
    case 'pickTask':return cloud.pick(b.index,b.calm);
    case 'cbTerms':return shell.openExternal(b.privacy===true?
      'https://privacy.qq.com/document/preview/284d799a07164d09bfc7cedd0ec3e089':
      'https://cloud.tencent.com/document/product/301/106125');
    case 'authKey':if(login?.connected&&typeof b.key==='string'&&b.key.length<8192)login.send({type:'key',data:b.key});return;
    case 'authClose':endLogin();return;
    case 'cancelCloudSave':cloud.cancelSave();return;
    case 'answer':if(active?.question?.id===b.token&&active.proc.connected){active.question=null;active.proc.send({type:'reply',id:b.token,value:String(b.value||'')});}return;
    case 'stop':stop();return;
    case 'cancelMaterials':cancelMaterials();return;
    case 'review':{
      const meta=ws.metaFor(dir);
      ws.ensure(identity({job:['probe','check','calibrate'].includes(b.mode)?meta.job:b.job,settings:b.settings})===identity({job:meta.job,settings:{...require('../engine/scoring.js').defaults,trialCount:10,...meta.settings}}),'当前设置与已保存的细则不一致，请重新核对。');
      return identity({id:meta.id,mode:b.mode,stamp:fingerprint(meta),proposal:b.proposal});
    }
  }
  ws.ensure(!active&&!changing,'当前任务进行中，请稍候。');
  changing=true;
  try{
    switch(op){
      case 'parseReference':return await prepareMaterials('parse',b);
      case 'generateRubric':{
        const data=ws.metaFor(dir);
        ws.ensure(data.kind==='istudyway'&&data.binding&&data.binding===b.binding&&b.allowed===true,'请关联本题并确认使用所选材料。');
        const snapshot=ws.snapshot(dir);
        ws.ensure(!snapshot.rows.length&&!snapshot.pendingCount&&!snapshot.audit&&!snapshot.revision,'已有正式批阅记录，请在原细则中使用变更回评。');
        const stamp=fingerprint(data);
        const result=await prepareMaterials('generate',{dir,stamp,input:b.input});
        ws.ensure(fingerprint(ws.metaFor(dir))===stamp,'作业已更改，请重新生成。');
        return result;
      }
      case 'create':{
        ws.ensure(['local','istudyway','demo'].includes(b.kind),'未知作业类型。');
        const d=b.kind==='demo'?demo.create(root):ws.init(root,b.kind);
        return ws.snapshot(d);
      }
      case 'save':ws.saveJob(dir,b.job,b.settings,b.final);return ws.snapshot(dir);
      case 'importRubric':{
        const res=await dialog.showOpenDialog(main,{properties:['openFile'],filters:[{name:'评分细则',extensions:['json']}]});
        if(res.canceled)return null;
        ws.ensure(fs.statSync(res.filePaths[0]).size<1500000,'评分细则文件过大。');
        const from=load(res.filePaths[0]);delete from.model;delete from.effort;
        return from;
      }
      case 'select':case 'drop':case 'directory':{
        let paths=b.paths;
        if(op!=='drop'){
          const res=await dialog.showOpenDialog(main,{title:'选择答卷图片',properties:op==='directory'?['openDirectory']:['openFile','multiSelections'],filters:[{name:'答卷图片',extensions:['png','jpg','jpeg']}]});
          if(res.canceled)return null;
          paths=res.filePaths;
          if(op==='directory')paths=fs.readdirSync(paths[0]).filter(f=>!f.startsWith('.')&&/\.(jpe?g|png)$/i.test(f)).map(f=>path.join(res.filePaths[0],f));
        }
        ws.ensure(paths?.length,'请先选择 PNG 或 JPG 答卷图片。');
        const d=dir||ws.init(root,'local');
        await ws.addPapers(d,paths);return ws.snapshot(d);
      }
      case 'remove':ws.removePaper(dir,b.file);return ws.snapshot(dir);
      case 'trash':{
        const m=ws.summary(dir);
        const res=await dialog.showMessageBox(main,{type:'warning',message:'移至废纸篓或回收站？',detail:m.exam+' 的作业副本、细则和本地记录都会移走，原始文件与平台成绩保持不变。',buttons:['取消','移走作业'],cancelId:0,defaultId:0});
        if(res.response===1){await shell.trashItem(dir);return true;}return false;
      }
      case 'auth':auth(b.engine,b.terminal===true,b.switching===true);return;
      case 'saveCloudAccount':await cloud.saveAccount(b);return;
      case 'forgetCloudAccount':cloud.forgetAccount();return;
      case 'clearCloud':await cloud.clear();return;
      case 'cloudList':return cloud.readList();
      case 'capture':return capture(dir);
      case 'history':return cloudHistory(dir);
      case 'fetchImage':{
        const {binding,scope,job:{question,block,maxScore,step}}=ws.metaFor(dir);
        ws.ensure(binding&&/^[0-9a-f]{64}$/.test(b.paper),'请选择一份已阅答卷。');
        const resp=await cloud.page('fetchImage',{binding,scope,id:b.paper,target:{question,block,maxScore,step}});
        return resp.pngs;
      }
      case 'start':run(dir,b.mode,b.ok,b.review,b.proposal);return;
      default:throw Error('不支持的操作。');
    }
  }finally{changing=false;}
}
function start(){
  root=path.join(app.getPath('userData'),'jobs');ws.mkdir(root);
  if(!isMac)app.setAppUserModelId('cn.yusheng.autograding');
  main=new BrowserWindow({width:1360,height:910,minWidth:960,minHeight:675,title:'自动阅卷',icon:cloud.windowIcon,show:false,backgroundColor:'#eaf1f6',autoHideMenuBar:true,
    titleBarStyle:isMac?'hiddenInset':'default',trafficLightPosition:isMac?{x:24,y:40}:undefined,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,preload:path.join(__dirname,'preload.cjs'),webviewTag:false}});
  main.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  main.webContents.on('will-navigate',e=>e.preventDefault());
  main.webContents.session.setPermissionRequestHandler((w,p,cb)=>cb(false));
  ipcMain.handle('desk',async(e,op,b={})=>{
    if(e.sender!==main.webContents||e.senderFrame!==main.webContents.mainFrame)throw Error('无权访问。');
    try{return {value:await call(op,b)}} catch(err){return {error:err.message};}
  });
  cloud.register(send,captureNow=>{toFront();if(captureNow)send('capture')},()=>!!active||!!preparation||!!login,main);
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(isMac?[{role:'appMenu'}]:[]),
    {label:'文件',submenu:[{label:'返回刚才的页面',accelerator:'CmdOrCtrl+1',click:()=>{if(main.isFullScreen())main.setFullScreen(false);cloud.hide();toFront();}},{label:'智慧教育云',accelerator:'CmdOrCtrl+2',click:()=>{if(!login&&!preparation)send('showCloud');}},{type:'separator'},{role:'close',label:'关闭窗口'}]},
    {label:'编辑',submenu:['undo','redo','cut','copy','paste','selectAll'].map(role=>({role}))},
    {label:'视图',submenu:[...['resetZoom','zoomIn','zoomOut'].map(role=>({role})),{type:'separator'},
      {label:'切换全屏',accelerator:isMac?'Control+Command+F':'F11',click:()=>main.setFullScreen(!main.isFullScreen())},
      {label:'退出全屏',click:()=>{if(main.isFullScreen())main.setFullScreen(false);}}]},{role:'windowMenu'}]));
  main.on('app-command',(_,key)=>{if(key==='browser-backward'||key==='browser-forward')send('navigateHistory',key==='browser-forward'?'forward':'back');});
  main.on('swipe',(_,dir)=>{if(dir==='left'||dir==='right')send('navigateHistory',dir==='right'?'forward':'back');});
  main.once('ready-to-show',()=>{main.show();cloud.restore()});
  let closing=false,flushed=false;
  main.on('close',async e=>{
    if(flushed)return;
    if(closing){e.preventDefault();return;}
    if(active||preparation){
      e.preventDefault();if(inDialog)return;inDialog=true;
      const res=await dialog.showMessageBox(main,{message:'任务仍在进行',detail:preparation?'中止材料处理将丢弃本次生成结果。':'停止后请核对已经发出的提交。',buttons:['继续运行','停止并退出'],cancelId:0,defaultId:0});
      inDialog=false;if(res.response===1){quitting=true;if(active)stop();else if(preparation)cancelMaterials();else app.quit();}
    }else{
      e.preventDefault();closing=true;cancelChat();endLogin();cloud.cancelSave();
      await Promise.race([cloud.flush(),new Promise(resolve=>setTimeout(resolve,1500))]);
      cloud.close();flushed=true;if(!main.isDestroyed())main.close();
    }
  });
  main.on('closed',()=>app.quit());
  main.loadFile(path.join(__dirname,'ui','index.html'));
}
if(!app.requestSingleInstanceLock())app.quit();
else{app.on('second-instance',()=>{if(main)toFront()});app.whenReady().then(start);}
