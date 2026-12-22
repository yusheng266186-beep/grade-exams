'use strict';
const {app,BrowserWindow,Menu,dialog,shell,ipcMain,powerSaveBlocker,safeStorage,Tray,nativeImage}=require('electron');
const path=require('node:path');
const ws=require('./workspace.cjs'),cloud=require('./cloud.cjs');
const {createController}=require('./controller.cjs');
const {version}=require('./package.json');
const isMac=process.platform==='darwin';
const rt=app.isPackaged?path.join(process.resourcesPath,'runtime'):process.env.JW_CLI_ROOT||path.resolve(__dirname,'build/.cache/darwin-arm64');
let main,tray,resident=false,inDialog=false,quitting=false,controller;
const send=(type,data)=>controller.send(type,data);
function toFront(){
  if(main.isMinimized())main.restore();
  main.show();main.focus();
}
function startAuth({engine,terminal,switching,cwd,launch,send,onEnd}){
  let cancelled=false;
  const cb=engine==='codebuddy';
  const proc=launch('auth.cjs',[engine,cb?(switching?'switch':'image'):terminal?'terminal':'image'],cwd);
  function cancel(){
    cancelled=true;cleanup();
    if(proc.connected){
      proc.send({type:'stop'});
      setTimeout(()=>{if(proc.exitCode==null)proc.kill();},1800).unref();
    }
  }
  const failed=()=>{if(!cancelled){cancel();onEnd(1);}};
  let stopQr,timeout=cb&&setTimeout(failed,45000);
  const cleanup=()=>{clearTimeout(timeout);stopQr?.();};
  proc.on('message',text=>{
    if(cancelled)return;
    if(cb){
      if(!text?.authorize||stopQr)return;
      try{
        stopQr=require('./codebuddy-login.cjs').officialQr(text.authorize,qr=>{
          if(cancelled)return;
          clearTimeout(timeout);timeout=setTimeout(failed,120000);
          send('loginQr',qr);
        },failed);
      }catch{failed();}
    }else if(typeof text==='string')send('terminal',text);
    else if(text?.qr)send('loginQr',text.qr);
  });
  proc.on('error',e=>send('notice',e.message));
  proc.stderr.on('data',()=>{});
  proc.on('close',code=>{cleanup();if(!cancelled)onEnd(code);});
  return {cancel,key(data){if(proc.connected)proc.send({type:'key',data});}};
}
function setResident(enabled,persist=true){
  const created=enabled&&!tray;
  if(created){
    const icon=nativeImage.createFromPath(path.join(__dirname,'ui/assets/school-crest.png'));
    if(icon.isEmpty())throw Error('无法加载托盘图标。');
    tray=new Tray(icon.resize({width:isMac?18:24}));
    tray.setToolTip('自动阅卷');
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'显示主窗口',click:toFront},
      {label:'查看阅卷进度',click:()=>{cloud.hide();toFront();send('showProgress');}},
      {type:'separator'},{label:'彻底退出',click:()=>app.quit()}
    ]));
    tray.on('click',toFront);
  }
  try{
    if(persist)ws.residentPreference(app.getPath('userData'),enabled);
    resident=enabled;
  }finally{
    if(!resident){tray?.destroy();tray=null;}
  }
  return resident;
}
async function start(){
  const home=app.getPath('userData');
  const electronHost={
    paths:{userData:home,temp:app.getPath('temp'),runtimeDir:rt,nodeBin:path.join(rt,process.platform==='win32'?'node.exe':'bin/node'),catalogFile:path.join(home,'model-catalog.json')},
    storage:safeStorage,cloud,
    dialogs:{
      showOpenDialog:options=>dialog.showOpenDialog(main,options),
      showSaveDialog:options=>dialog.showSaveDialog(main,options),
      showMessageBox:options=>dialog.showMessageBox(main,options)
    },
    power:{
      start:()=>powerSaveBlocker.start('prevent-app-suspension'),
      stop:id=>{if(powerSaveBlocker.isStarted(id))powerSaveBlocker.stop(id);}
    },
    ui:{
      platform:process.platform,capabilities:{resident:true,folder:true,drop:true,directory:true,tray:true},
      send(type,data){if(main&&!main.isDestroyed())main.webContents.send('desk-event',{type,data});},
      toFront,startAuth,setResident,isFullScreen:()=>main.isFullScreen(),
      openExternal:url=>shell.openExternal(url),openPath:p=>shell.openPath(p),trashItem:p=>shell.trashItem(p),
      get resident(){return resident;},get quitting(){return quitting;},quitIfNeeded(){if(quitting)app.quit();}
    }
  };
  controller=createController(electronHost);
  await controller.ready;
  const {call,status,businessBusy,matchLegacy}=controller;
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
  cloud.register(send,captureNow=>{toFront();if(captureNow)send('capture',cloud.state().profileId)},businessBusy,main,matchLegacy);
  let bridge;
  try{
    bridge=await require('./agent-bridge.cjs').start({version,cloud,call,status});
  }catch{
    main.once('ready-to-show',()=>send('notice','本机控台未开启，请检查路径及权限。'));
  }
  app.once('will-quit',()=>bridge?.close());
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(isMac?[{role:'appMenu'}]:[]),
    {label:'文件',submenu:[{label:'返回刚才的页面',accelerator:'CmdOrCtrl+1',click:()=>{if(main.isFullScreen())main.setFullScreen(false);cloud.hide();toFront();}},{label:'智慧教育云',accelerator:'CmdOrCtrl+2',click:()=>{if(controller.canShowCloud)send('showCloud');}},{type:'separator'},{role:'close',label:'关闭窗口'}]},
    {label:'编辑',submenu:['undo','redo','cut','copy','paste','selectAll'].map(role=>({role}))},
    {label:'视图',submenu:[...['resetZoom','zoomIn','zoomOut'].map(role=>({role})),{type:'separator'},
      {label:'切换全屏',accelerator:isMac?'Control+Command+F':'F11',click:()=>main.setFullScreen(!main.isFullScreen())},
      {label:'退出全屏',click:()=>{if(main.isFullScreen())main.setFullScreen(false);}}]},{role:'windowMenu'}]));
  main.on('app-command',(_,key)=>{if(key==='browser-backward'||key==='browser-forward')send('navigateHistory',key==='browser-forward'?'forward':'back');});
  main.on('swipe',(_,dir)=>{if(dir==='left'||dir==='right')send('navigateHistory',dir==='right'?'forward':'back');});
  main.once('ready-to-show',()=>{main.show();cloud.restore()});
  try{if(ws.residentPreference(home))setResident(true,false);}
  catch{main.once('ready-to-show',()=>send('notice','托盘未能启动，本次关闭窗口将退出。'));}
  app.on('activate',()=>{if(!main.isDestroyed())toFront();});
  app.on('before-quit',()=>{quitting=true;});
  app.once('will-quit',()=>{tray?.destroy();controller.flush();});
  let closing=false,flushed=false;
  main.on('close',async e=>{
    if(flushed)return;
    if(resident&&!quitting){e.preventDefault();main.hide();return;}
    if(closing){e.preventDefault();return;}
    if(controller.running||controller.preparing){
      e.preventDefault();if(inDialog)return;inDialog=true;
      const res=await dialog.showMessageBox(main,{message:'任务仍在进行',detail:controller.preparing?'中止材料处理将丢弃本次生成结果。':'停止后请核对已经发出的提交。',buttons:['继续运行','停止并退出'],cancelId:0,defaultId:0});
      inDialog=false;if(res.response!==1)quitting=false;
      if(res.response===1){quitting=true;if(controller.running)controller.stop();else if(controller.preparing)controller.cancelMaterials();else app.quit();}
    }else{
      e.preventDefault();closing=true;bridge?.close();controller.close();cloud.cancelSave();
      await cloud.flush();
      cloud.close();flushed=true;if(!main.isDestroyed())main.close();
    }
  });
  main.on('closed',()=>app.quit());
  main.loadFile(path.join(__dirname,'ui','index.html'));
}
if(!app.requestSingleInstanceLock())app.quit();
else{app.on('second-instance',()=>{if(main)toFront()});app.whenReady().then(start);}
