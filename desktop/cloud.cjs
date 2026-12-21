'use strict';
const path=require('node:path');
const {WebContentsView,session,ipcMain,app,safeStorage}=require('electron');
const {accountStore,isAccountPage}=require('./cloud-account.cjs');
const fs=require('node:fs');
const {allowed,onPaper}=require('../engine/platform.cjs');
const windowIcon=process.platform==='win32'&&app.isPackaged?path.join(process.resourcesPath,'app.ico'):undefined;
const base='https://www.istudyway.com.cn/zhihuiyun/';
const center='dajingOnlineReading/index.html#/';
const routes={
  login:['平台登录','login/pc/login.html#/','log-in'],
  home:['教师首页','home/index.html#/','house'],
  overview:['智能测评',center,'panels-top-left'],
  tasks:['阅卷任务',center+'markingTask','clipboard-list'],
  monitor:['评阅监控',center+'reMonitoring','activity'],
  analysis:['新成绩分析','testpaperanalysis/index.html#/newtestpaper/index','chart-no-axes-combined'],
  legacy:['成绩分析','testpaperanalysis/index.html#/','chart-column'],
  lessons:['命题备课','precisionteaching/index.html#/subjectteacher','notebook-pen'],
  homework:['智慧作业','smarthomework/index.html#/','book-open-check'],
  resources:['资源中心','resource-center/index.html#/','library-big'],
  timetable:['教师课表','coursetable/','calendar-days'],
  more:['更多业务','home/index.html#/morefeatures','layout-grid']
};
const catalog=Object.fromEntries(Object.entries(routes).map(([key,[title,,icon]])=>[key,{title,icon}]));
const partition='persist:jw-istudyway';
let host,view,configured=false,goBack,emit,started=false;
let desk={connected:false,tasks:null,monitor:null,paper:null,loading:false,remembered:false,expired:false};
let account,fillId=0,clearing=false;
let handoff,loadTimer,busy=()=>false,watching=false,afterLogin=false;
let destination='tasks';
const flag=()=>path.join(app.getPath('userData'),'cloud-session');
function publish(patch){
  if(Object.keys(patch).every(k=>JSON.stringify(patch[k])===JSON.stringify(desk[k])))return;
  Object.assign(desk,patch);emit('online',desk);
}
async function flush(){
  if(!configured)return;
  try{
    const ses=session.fromPartition(partition);
    ses.flushStorageData();
    await ses.cookies.flushStore();
  }catch{if(host&&!host.isDestroyed())emit('notice','登录信息暂时无法写入本机。重启后可能需要重新验证。');}
}
function connected(patch={}){
  if(clearing)return;
  const changed=!desk.connected;
  if(changed||!fs.existsSync(flag())){
    try{fs.writeFileSync(flag(),'resume',{mode:0o600});}
    catch{if(changed)emit('notice','无法保存启动状态，下次请手动打开智慧教育云。');}
  }
  publish({...patch,connected:true,expired:false});
  if(changed)void flush();
}
function resetSession(expired=desk.connected||desk.expired||fs.existsSync(flag())){
  finishHandoff();
  fs.rmSync(flag(),{force:true});
  publish({connected:false,tasks:null,monitor:null,paper:null,loading:false,expired});
}
// Automatic navigation can run several documents and a slow SPA before the
// list exists. Keep the native view hidden for the entire trip, not just until
// dom-ready. Only an explicit choice may show the provider's task selector.
const homeUrl=url=>url.startsWith(base+'home/');
const centerUrl=url=>url.split(/[?#]/)[0]===base+center.split('#')[0];
const taskUrl=url=>centerUrl(url)&&/^\/markingTask\/?(?:\?|$)/.test(url.split('#')[1]);
function finishHandoff(){
  clearTimeout(handoff?.timeout);clearTimeout(handoff?.nextTimer);
  handoff=null;
}
function failHandoff(){
  if(!handoff)return;
  clearTimeout(handoff.timeout);clearTimeout(handoff.nextTimer);
  handoff.failed=true;
  publish({loading:false});
  sync();
}
function startHandoff(next){
  finishHandoff();
  handoff={next,failed:false,timeout:setTimeout(failHandoff,18000).unref()};
  // An earlier layout IPC can still be in flight at the navigation boundary.
  for(const [c,p] of panes)if(!c.isDestroyed())p.view.setVisible(false);
  publish({loading:true});
  sync();
}
function guardNavigation(c,url){
  if(c!==view?.webContents||!afterLogin||handoff)return;
  if((homeUrl(url)&&destination!=='home')||(centerUrl(url)&&destination==='tasks')||taskUrl(url)){
    startHandoff(taskUrl(url)?'tasks':destination);
  }
}
function onRoute(c){
  if(c.isDestroyed())return;
  const url=c.getURL();
  if(url.startsWith(base+'login/')){
    if(c!==view?.webContents)return;
    resetSession();afterLogin=true;sync();
    return;
  }
  if(!url.startsWith(base))return;
  if(c!==view?.webContents)return;
  guardNavigation(c,url);
  if(taskUrl(url)){afterLogin=false;destination='tasks';return;}
  if(!homeUrl(url)&&!(centerUrl(url)&&handoff?.next==='tasks'))return;
  connected();
  afterLogin=false;destination='tasks';
  const trip=handoff;
  if(!trip||trip.failed||trip.nextTimer)return;
  // The provider finishes writing session state on its landing page.
  trip.nextTimer=setTimeout(()=>{
    if(handoff!==trip||c.isDestroyed()||taskUrl(c.getURL())||
        !(homeUrl(c.getURL())||centerUrl(c.getURL())))return;
    open(trip.next,!visible,trip);
  },650).unref();
}
function trusted(url){
  try{
    const u=new URL(url);
    return u.protocol==='https:' && /(^|\.)istudyway\.com\.cn$/i.test(u.hostname);
  }catch{return false;}
}
function configure(){
  if(configured)return;configured=true;
  const ses=session.fromPartition(partition);
  // A grading pane may request HTML fullscreen on the first click. Leave
  // native fullscreen under the desktop user's control, including popups.
  ses.setPermissionRequestHandler((_wc,_permission,reply)=>reply(false));
  ses.setPermissionCheckHandler(()=>false);
  // Denying a WebContentsView request at permission time alone can leave
  // its promise pending. Declare the restriction on the document as well.
  ses.webRequest.onHeadersReceived({urls:['https://*.istudyway.com.cn/*']},(details,done)=>{
    if(details.resourceType!=='mainFrame')return done({});
    const headers={...details.responseHeaders};
    const key=Object.keys(headers).find(k=>k.toLowerCase()==='permissions-policy')||'Permissions-Policy';
    headers[key]=[...(headers[key]||[]),'fullscreen=()'];
    done({responseHeaders:headers});
  });
  ses.setUserAgent(ses.getUserAgent().replace(/(自动阅卷|AutoGrading|auto-grading|Electron)\/\S+\s*/ig,''));
  ses.on('will-download',(event,item)=>{
    const ext=path.extname(item.getFilename()).toLowerCase();
    if(!['.xlsx','.xls','.csv','.pdf','.png','.jpeg','.jpg','.zip','.docx','.doc','.pptx'].includes(ext)){
      event.preventDefault();emit('notice','平台内只允许保存文档、图片和压缩包。');return;
    }
    item.setSaveDialogOptions({title:'另存平台文件',defaultPath:path.basename(item.getFilename()),showOverwriteConfirmation:true});
  });
}
const prefs=()=>({partition,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,webSecurity:true,webviewTag:false});
const style=fs.readFileSync(path.join(__dirname,'ui/cloud-theme.css'),'utf8');
const signInStyle=fs.readFileSync(path.join(__dirname,'ui/cloud-login.css'),'utf8');
const panes=new Map();
let visible=false,selected,sequence=0,revision=0;
function pages(){
  return [...panes.keys()].filter(c=>!c.isDestroyed());
}
function pageKey(url){
  if(url.startsWith(base+'login/'))return 'login';
  if(allowed(url))return 'paper';
  return Object.entries(routes).find(([,r])=>url.split('?')[0]===base+r[1])?.[0]||'';
}
function sync(){
  if(!host||host.isDestroyed()||!emit)return;
  const p=panes.get(selected);
  const tabs=pages().map(c=>{
    const entry=panes.get(c);
    const key=pageKey(c.getURL())||entry.key;
    return {id:entry.id,title:catalog[key]?.title||(key==='paper'?'题块评阅':'平台业务'),active:c===selected};
  });
  const key=p&&(!p.loading?pageKey(selected.getURL()):'')||p?.key;
  const data={visible,handoff:handoff?(handoff.failed?'failed':'pending'):null,goal:handoff?.next,revision:++revision,active:key,tabs,ready:pages().some(w=>allowed(w.getURL())),
    loading:p?.loading,error:!!p?.error,login:key==='login',visit:p?.visit,
    canBack:!!selected?.navigationHistory.canGoBack(),canForward:!!selected?.navigationHistory.canGoForward()};
  for(const [c,entry] of panes)if(!c.isDestroyed()&&(handoff||c!==selected||!visible||entry.loading||entry.error))entry.view.setVisible(false);
  emit('cloud',data);
}
function layout(b){
  const p=panes.get(selected);
  if(handoff||!p||p.loading||p.error||!visible||b.revision!==revision||!host||host.isDestroyed())return;
  if(![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<80||b.height<80)return;
  const ratio=host.webContents.getZoomFactor(),[w,h]=host.getContentSize();
  const x=Math.max(0,Math.round(b.x*ratio)),y=Math.max(0,Math.round(b.y*ratio));
  const width=Math.min(w-x,Math.round(b.width*ratio)),height=Math.min(h-y,Math.round(b.height*ratio));
  if(width<80||height<80)return;
  p.view.setBounds({x,y,width,height});
  const isLogin=pageKey(selected.getURL())==='login';
  selected.setZoomFactor(isLogin?Math.min(1.08,width/410,height/512):Math.min(1.05,width/1120));
  p.view.setVisible(true);
  if(isLogin)prepareFill(selected,p);
}
// A fill request belongs to one visible, first-party login document. Popups and
// third-party sign-in verification frames have neither a bridge nor a saved secret.
function canFill(c,frame,p){
  return !!p&&!handoff&&!clearing&&!busy()&&visible&&selected===c&&view?.webContents===c&&
    !c.isDestroyed()&&!p.loading&&!p.error&&p.view.getVisible()&&frame&&frame===c.mainFrame&&
    isAccountPage(frame.url)&&isAccountPage(c.getURL())&&account.has();
}
function prepareFill(c,p){
  if(p.fill||!canFill(c,c.mainFrame,p))return;
  p.fill={id:++fillId,phase:'ready',replace:!!p.replaceOnFill};
  p.replaceOnFill=false;
  c.mainFrame.send('cloud:prepare',p.fill.id,p.fill.replace);
}
async function deliverFill(e,id){
  const c=e.sender,frame=e.senderFrame,p=panes.get(c);
  if(!canFill(c,frame,p)||p.fill?.id!==id||p.fill.phase!=='ready')return;
  const request=p.fill;
  request.phase='reading';
  try{
    const value=await account.load();
    if(!value||p.fill!==request||!canFill(c,frame,p))return;
    request.phase='sent';
    frame.send('cloud:fill',id,value,request.replace);
  }catch{
    if(p.fill===request&&canFill(c,frame,p))emit('notice','本机保存的账号无法解锁。请手动登录或重新保存。');
  }
}
async function saveAccount({account:name,password,consent,fill}){
  if(consent!==true||busy()||clearing)throw Error('请确认要在本机记住账号和密码。');
  await account.save(name,password);
  for(const [c,p] of panes){
    p.replaceOnFill=fill===true&&c===view?.webContents&&isAccountPage(c.getURL());
    p.fill=null;
  }
  publish({remembered:true});
}
function forgetAccount(){
  account.forget();
  for(const [c,p] of panes){
    const filled=['sent','filled'].includes(p.fill?.phase);
    p.fill=null;p.replaceOnFill=false;
    if(filled&&!c.isDestroyed()&&isAccountPage(c.getURL()))c.reload();
  }
  publish({remembered:false});
}
function exitWindow(){
  if(!host||host.isDestroyed())return;
  if(host.isFullScreen())host.setFullScreen(false);
}
function windowKeys(event,input){
  if(input.type!=='keyDown'||input.isComposing||!host||host.isDestroyed())return;
  if(input.key==='Escape'&&!input.alt&&!input.control&&!input.meta&&!input.shift&&host.isFullScreen()){
    event.preventDefault();exitWindow();return;
  }
  if(visible&&!input.shift&&(input.meta&&input.key==='['||input.alt&&input.key==='ArrowLeft')){
    event.preventDefault();
    if(!handoff&&selected?.navigationHistory.canGoBack())selected.navigationHistory.goBack();else hide();
    return;
  }
  if(visible&&!input.shift&&(input.meta&&input.key===']'||input.alt&&input.key==='ArrowRight')){
    event.preventDefault();
    if(!handoff&&selected?.navigationHistory.canGoForward())selected.navigationHistory.goForward();
    else emit('navigateHistory','forward');
    return;
  }
  const mod=process.platform==='darwin'?input.meta:input.control;
  if(visible&&mod&&!input.alt&&!input.shift&&input.key==='1'){
    event.preventDefault();exitWindow();hide();
  }
}
function hide(capture=false){
  const p=panes.get(selected);
  if(p&&['ready','reading'].includes(p.fill?.phase))p.fill=null;
  visible=false;sync();
  if(host&&!host.isDestroyed())host.webContents.focus();
  if(capture)goBack(true);
}
function present(c){
  if(!panes.has(c)||c.isDestroyed())return;
  selected=c;visible=true;
  if(host.isMinimized())host.restore();
  host.show();host.focus();sync();
}
function removePane(c){
  const p=panes.get(c);
  if(!p)return;
  panes.delete(c);
  if(host&&!host.isDestroyed())host.contentView.removeChildView(p.view);
  if(c===selected)selected=pages().at(-1);
  if(!selected)visible=false;
  if(view===p.view)view=null;
  sync();
}
function createPane(options={},key='more'){
  // Official popups retain their opener and session, but live inside this same window.
  const webPreferences={...options.webPreferences,...prefs()};
  delete webPreferences.preload;
  if(!options.webContents)webPreferences.preload=path.join(__dirname,'cloud-fill.cjs');
  const pane=new WebContentsView({webPreferences,...(options.webContents?{webContents:options.webContents}:{})});
  const c=pane.webContents;
  c.on('before-input-event',windowKeys);
  // Some Chromium versions let an opener transfer an already granted
  // fullscreen state. Release it even if the originating pane just hid.
  c.on('enter-html-full-screen',()=>{
    if(!c.isDestroyed())void c.executeJavaScript('document.fullscreenElement ? document.exitFullscreen() : undefined').catch(()=>{});
    exitWindow();
  });
  const p={id:++sequence,view:pane,key,loading:true};
  panes.set(c,p);
  pane.setVisible(false);pane.setBackgroundColor('#f9fcff');pane.setBorderRadius?.(16);
  host.contentView.addChildView(pane);
  const block=(e,url)=>{if(!trusted(url)&&url!=='about:blank')e.preventDefault();};
  c.on('will-navigate',block);c.on('will-redirect',block);
  c.setWindowOpenHandler(({url})=>{
    if(!trusted(url)&&url!=='about:blank')return {action:'deny'};
    if(!visible||busy()||handoff||c!==selected)return {action:'deny'};
    if(afterLogin&&(homeUrl(url)||centerUrl(url))&&view?.webContents){
      const main=view.webContents;
      guardNavigation(main,url);
      main.loadURL(url).catch(()=>{if(handoff)failHandoff();});
      return {action:'deny'};
    }
    return {action:'allow',createWindow:opts=>{
      const v=createPane(opts,pageKey(url)||'more');
      present(v.webContents);
      return v.webContents;
    }};
  });
  c.once('destroyed',()=>removePane(c));
  c.on('did-start-navigation',(_,url,inPage,mainFrame)=>{
    if(!mainFrame||!panes.has(c))return;
    p.visit=(p.visit||0)+1;
    guardNavigation(c,url);
    if(inPage)return;
    p.epoch=(p.epoch||0)+1;p.loading=true;p.error=false;p.fill=null;p.replaceOnFill=false;
    p.key=pageKey(url)||p.key;
    if(c===selected)sync();
  });
  c.on('did-redirect-navigation',(_,url,inside,main)=>{if(main)guardNavigation(c,url);});
  c.on('did-navigate-in-page',(_,url,mainFrame)=>{
    if(!mainFrame||!panes.has(c))return;
    p.key=pageKey(url)||p.key;
    onRoute(c);sync();refresh();
  });
  c.on('dom-ready',async()=>{
    if(!panes.has(c))return;
    const epoch=p.epoch;
    const url=c.getURL();
    if(!trusted(url))return;
    try{
      guardNavigation(c,url);
      const login=pageKey(url)==='login';
      await c.insertCSS(style+(login?'\n'+signInStyle:''),{cssOrigin:'user'});
      if(c.isDestroyed()||p.epoch!==epoch)return;
      p.key=pageKey(c.getURL())||p.key;p.loading=false;
      sync();
    }catch{if(p.epoch===epoch)loadFailed();}
  });
  c.on('did-finish-load',()=>{if(panes.has(c)){onRoute(c);refresh();}});
  function loadFailed(){
    if(!panes.has(c))return;
    p.loading=false;p.error=true;
    if(handoff&&c===view?.webContents){failHandoff();return;}
    publish({loading:false});sync();
  }
  c.on('did-fail-load',(_,code,msg,url,main)=>{if(main&&code!==-3)loadFailed();});
  c.on('render-process-gone',loadFailed);
  return pane;
}
function open(key='resume',background=false,trip=null){
  if(busy()){
    emit('notice','任务进行中，请先完成或停止，再切换平台功能。');return;
  }
  configure();
  if(!started){started=true;setInterval(refresh,1800).unref();}
  if(key==='resume'){
    if(handoff&&view){present(view.webContents);return;}
    const previous=pages().find(c=>allowed(c.getURL()))||selected||view?.webContents;
    if(previous){present(previous);return;}
    key=desk.connected?'tasks':'login';
  }
  if(!Object.hasOwn(routes,key))return;
  if(handoff&&(!trip||key!=='tasks')){
    finishHandoff();publish({loading:false});
  }
  if(!background&&!desk.connected&&key!=='login'&&!trip){
    destination=key;
    key='login';
  }else if(!background&&key==='login')destination='tasks';
  afterLogin=key==='login';
  clearTimeout(loadTimer);
  if(key==='tasks'){
    publish({loading:true});
    if(!handoff)loadTimer=setTimeout(()=>{if(desk.loading&&!handoff)publish({loading:false});},12000).unref();
  }
  if(!view||view.webContents.isDestroyed())view=createPane({},key);
  selected=view.webContents;
  const p=panes.get(selected);
  p.key=key;p.error=false;
  const url=base+routes[key][1];
  // Reuse an active document, including any pending captcha or login challenge.
  if((selected.getURL()!==url&&!(key==='login'&&pageKey(selected.getURL())==='login'))||selected.isCrashed()){
    if(url.split('#')[0]!==selected.getURL().split('#')[0])p.loading=true;
    selected.loadURL(url).catch(()=>{});
  }else if(key==='tasks')refresh();
  if(!background&&!trip)present(selected);
  else sync();
}
function register(send,back,isBusy,mainWindow){
  emit=send;goBack=back;busy=isBusy;host=mainWindow;
  host.webContents.on('before-input-event',windowKeys);
  const fullscreen=()=>emit('windowFullscreen',host.isFullScreen());
  host.on('enter-full-screen',fullscreen);
  host.on('leave-full-screen',fullscreen);
  account=accountStore(app.getPath('userData'),safeStorage);
  desk.remembered=account.has();
  ipcMain.on('cloud:ready',deliverFill);
  ipcMain.on('cloud:filled',(e,id)=>{
    const p=panes.get(e.sender);
    if(!canFill(e.sender,e.senderFrame,p)||p.fill?.id!==id||p.fill.phase!=='sent')return;
    p.fill.phase='filled';
    emit('notice','已填入本机保存的账号和密码。请核对账号，按平台提示完成登录。');
  });
  ipcMain.handle('portal',({sender,senderFrame},key,body={})=>{
    if(!host||host.isDestroyed()||sender!==host.webContents||senderFrame!==sender.mainFrame)return;
    if(key==='layout'){layout(body);return;}
    if(key==='exitFullscreen'){exitWindow();return;}
    if(key==='work'){exitWindow();hide();return;}
    if(key==='state'){sync();return;}
    // Restore just this live tab. Never navigate back to a login or replay a request.
    if(key==='restore'){
      if(visible||busy()||clearing||handoff)return false;
      const tab=pages().find(x=>panes.get(x).id===body.id);
      const pane=panes.get(tab);
      if(!pane||pane.loading||pane.error||pane.visit!==body.visit||pageKey(tab.getURL())==='login')return false;
      present(tab);return true;
    }
    if(!selected||!visible||busy())return;
    const c=selected;
    if(handoff){
      if(!handoff.failed)return;
      if(key==='retry'){
        const next=handoff.next;
        startHandoff(next);
        if(c.getURL()===base+routes[next][1])c.reload();
        else open(next,false,handoff);
      }else if(key==='inspect'){
        const next=handoff.next;
        finishHandoff();afterLogin=false;
        open(next);
      }
      return;
    }
    if(key==='link')hide(true);
    else if(key==='back'&&c.navigationHistory.canGoBack())c.navigationHistory.goBack();
    else if(key==='forward'&&c.navigationHistory.canGoForward())c.navigationHistory.goForward();
    else if(key==='reload'){const p=panes.get(c);p.error=false;p.loading=true;sync();c.reload();}
    else if(key==='select'||key==='dismiss'){
      const found=pages().find(x=>panes.get(x).id===body.id);
      if(found&&key==='select')present(found);
      else if(found&&found!==view?.webContents){removePane(found);found.close();}
    }else if(Object.hasOwn(routes,key))open(key);
  });
}
function restore(){
  if(fs.existsSync(flag())&&!view){
    startHandoff('tasks');
    open('tasks',true,handoff);
  }
}
async function page(op,arg={}){
  const hits=pages().filter(w=>allowed(w.getURL()));
  if(hits.length!==1)throw Error(hits.length?'请只保留一个目标题的阅卷页。':'请打开智慧教育云，登录后进入目标考试的普通单份批阅页。');
  const value=await hits[0].executeJavaScript('('+onPaper.toString()+')('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
  if(!value||typeof value!=='object')throw Error('平台内已断开，请重新核对。');
  if(value.error)throw Object.assign(Error(value.error),{notSent:!!value.notSent});
  if(['preview','info','history'].includes(op)&&![value.scope,value.binding].every(v=>/^[a-f0-9]{64}$/.test(v)))throw Error('读取平台信息失败。');
  return value;
}
// Reflect only visible list text. Never read forms, cookies, login fields or account secrets.
function visibleRows(kind){
  if(/登录信息不存在|登录已失效|登录已过期|请重新登录/.test(document.body.innerText))return 'expired';
  const lines=document.body.innerText.split(/\n+/).map(s=>s.trim()).filter(Boolean);
  if(lines.some(t=>/^(暂无数据|暂无相关数据|暂无任务|暂无考试|无数据|没有符合条件的记录)$/.test(t)))return 'empty';
  if(kind==='tasks'){
    const list=[];
    for(let i=1;i<lines.length;i++){
      if(!/考试科目\s*[：:]/.test(lines[i]))continue;
      let end=i+1;
      while(end<lines.length&&!/考试科目\s*[：:]/.test(lines[end]))end++;
      const chunk=lines.slice(i,Math.min(end,i+12)).join(' ');
      const detail=chunk.match(/考试科目\s*[：:]\s*(.*?)\s*考试日期\s*[：:]\s*([\d ./年月日—至~-]+)/);
      if(!detail)continue;
      const status=chunk.match(/已完成|进行中|待批阅|未开始|批阅中|已结束|阅卷中|未完成|未开启|待阅卷|已关闭|已截止/)?.[0]||'查看任务';
      const title=lines[i].split(/考试科目\s*[：:]/)[0].trim()||lines[i-1];
      list.push([title.slice(0,120),detail[1].slice(0,45),detail[2].trim(),status]);
    }
    return list.slice(0,100);
  }
  const all=Array.from(document.querySelectorAll('tr')).filter(t=>t.getClientRects().length)
    .map(row=>Array.from(row.querySelectorAll('td')).map(td=>td.innerText.trim().slice(0,58)));
  let data=all.filter(r=>r.length>=9&&r.some(s=>s.includes('%'))).slice(0,80).map(r=>[r[0],r[1],r[5],r[6],r[7],r[8]]);
  if(!data.length){
    const cells=lines.flatMap(s=>s.split(/\t+/)).map(s=>s.trim()).filter(Boolean);
    for(let i=7;i<cells.length-1;i++)if(/^[\d.]+%$/.test(cells[i])&&/\d+\s*\/\s*\d+/.test(cells[i+1])){
      data.push([cells[i-7],cells[i-6],cells[i-2],cells[i-1],cells[i],cells[i+1]]);
    }
  }
  return data.slice(0,80);
}
function bringTaskIntoView(title) {
  const matches=Array.from(document.querySelectorAll('div,span,p,b,strong,h1,h2,h3,h4,h5,li,a')).filter(el=>
    el.getClientRects().length&&el.innerText.trim()===title&&
    !Array.from(el.children).some(x=>x.innerText?.trim()===title));
  if(matches.length!==1)return false;
  const node=matches[0];
  node.scrollIntoView({block:'center',behavior:'smooth'});
  node.animate([{backgroundColor:'#b3dff4',boxShadow:'0 0 0 6px #b3dff4'},{backgroundColor:'transparent',boxShadow:'none'}],{duration:2600});
  return true;
}
const listed=(c,key)=>key==='tasks'?taskUrl(c.getURL()):c.getURL().split('?')[0]===base+routes[key][1];
async function readList(kind,quiet=false){
  if(!['tasks','monitor'].includes(kind))throw Error('请指定要同步的列表。');
  const trip=handoff;
  const target=trip?view?.webContents:pages().find(w=>listed(w,kind));
  const epoch=panes.get(target)?.epoch;
  if(trip&&(!target||!listed(target,kind)))return [];
  if(!target)throw Error('请先在平台中打开「'+routes[kind][0]+'」，选择学期和考试后再读取。');
  const rows=await target.executeJavaScript('('+visibleRows.toString()+')('+JSON.stringify(kind)+')');
  if(target.isDestroyed()||!panes.has(target)||panes.get(target).epoch!==epoch||trip!==handoff||!listed(target,kind))return [];
  if(rows==='expired'){
    resetSession(true);
    if(target===view?.webContents&&listed(target,kind))open('login',!visible);
    if(!quiet)throw Error('智慧教育云登录已过期，请重新登录。');
    return [];
  }
  if(rows==='empty'||Array.isArray(rows)&&rows.length){
    const result=rows==='empty'?[]:rows;
    connected({[kind]:result,loading:false});
    if(kind==='tasks'&&trip&&trip.next==='tasks'){
      finishHandoff();afterLogin=false;
      if(visible)hide();else sync();
    }
    return result;
  }
  if(!Array.isArray(rows))return [];
  if(!quiet)throw Error('当前页面没有可读取的数据。请检查筛选条件，或在平台内直接查看。');
  return rows;
}
async function refresh(){
  if(watching||busy())return;
  watching=true;
  try{
    for(const kind of ['tasks','monitor']){
      if(pages().some(c=>listed(c,kind)&&!c.isLoadingMainFrame()))await readList(kind,true);
    }
    const papers=pages().filter(c=>allowed(c.getURL()));
    if(papers.length!==1){
      if(desk.paper)publish({paper:null});
      return;
    }
    const located=await page('locate');
    if(located.ready&&located.binding!==desk.paper?.binding){
      const pv=await page('preview');
      if(pv.binding===located.binding){
        const paper={scope:pv.scope,binding:pv.binding,exam:pv.exam,question:pv.question,block:pv.block,maxScore:pv.maxScore,count:pv.count,total:pv.total};
        if(panes.has(papers[0]))connected({paper});
        if(visible&&!busy())hide();
      }
    }
  }catch{
    if(desk.paper && !busy())publish({paper:null});
  }finally{watching=false;}
}
async function pick(index){
  const info=desk.tasks?.[index];
  if(!info)throw Error('任务列表已变，请重新同步。');
  if(busy())throw Error('批阅进行中，请先停止或完成本次批阅。');
  if(!view||!listed(view.webContents,'tasks'))open('tasks');
  const c=view.webContents;
  present(c);
  for(let attempt=0;attempt<22;attempt++){
    if(!c.isDestroyed()&&listed(c,'tasks')&&!c.isLoadingMainFrame()){
      const visible=await c.executeJavaScript('('+bringTaskIntoView.toString()+')('+JSON.stringify(info[0])+')');
      if(visible)return true;
    }
    await new Promise(resolve=>setTimeout(resolve,250));
    if(c.isDestroyed()||busy())break;
  }
  return false;
}
function updateProgress(binding,progress){
  if(binding&&desk.paper?.binding===binding)publish({paper:{...desk.paper,...progress}});
}
function close(){
  finishHandoff();clearTimeout(loadTimer);
  visible=false;
  for(const c of pages()){removePane(c);c.close();}
  view=selected=null;
}
async function clear(){
  clearing=true;
  try{
    close();resetSession(false);destination='tasks';afterLogin=false;
    forgetAccount();
    const ses=session.fromPartition(partition);
    await ses.clearStorageData();await ses.clearCache();await flush();
  }finally{clearing=false;}
}
module.exports={open,page,clear,close,register,saveAccount,forgetAccount,cancelSave:()=>account?.cancelSave(),flush,catalog,readList,visibleRows,restore,pick,hide,updateProgress,windowIcon,state:()=>desk};
