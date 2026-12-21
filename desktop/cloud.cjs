'use strict';
const path=require('node:path');
const {BrowserWindow,WebContentsView,session,ipcMain,app}=require('electron');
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
const partition='persist:jw-istudyway',windows=new Set();
let host,view,configured=false,goBack,emit,active='login',started=false;
let desk={connected:false,tasks:null,monitor:null,paper:null,loading:false};
let resumeAfterLogin=false, busy=()=>false,watching=false,afterLogin=false;
let destination='tasks';
const flag=()=>path.join(app.getPath('userData'),'cloud-session');
function publish(patch){
  if(Object.keys(patch).every(k=>JSON.stringify(patch[k])===JSON.stringify(desk[k])))return;
  Object.assign(desk,patch);emit('online',desk);
}
function resetSession(){
  resumeAfterLogin=false;
  fs.rmSync(flag(),{force:true});
  publish({connected:false,tasks:null,monitor:null,paper:null,loading:false});
}
function onRoute(c){
  if(c.isDestroyed())return;
  const url=c.getURL();
  if(url.startsWith(base+'login/')){
    resetSession();afterLogin=true;
    return;
  }
  if(!url.startsWith(base))return;
  if(url.startsWith(base+'home/index.html')){
    publish({connected:true});
    if(afterLogin&&c===view?.webContents){
      afterLogin=false;
      const next=destination;
      destination='tasks';
      resumeAfterLogin=next==='tasks';
      setTimeout(()=>{if(!c.isDestroyed()&&c.getURL().startsWith(base+'home/index.html')&&next!=='home')open(next);},650);
    }
  }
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
  ses.setPermissionRequestHandler((wc,p,cb)=>cb(p==='fullscreen'));
  ses.setPermissionCheckHandler((wc,p)=>p==='fullscreen');
  ses.setUserAgent(ses.getUserAgent().replace(/(自动阅卷|AutoGrading|auto-grading|Electron)\/\S+\s*/ig,''));
  ses.on('will-download',(event,item)=>{
    const ext=path.extname(item.getFilename()).toLowerCase();
    if(!['.xlsx','.xls','.csv','.pdf','.png','.jpeg','.jpg','.zip','.docx','.doc','.pptx'].includes(ext)){
      event.preventDefault();emit('notice','专窗只允许保存文档、图片和压缩包。');return;
    }
    item.setSaveDialogOptions({title:'另存平台文件',defaultPath:path.basename(item.getFilename()),showOverwriteConfirmation:true});
  });
}
const prefs=()=>({partition,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,webSecurity:true,webviewTag:false});
function protect(c){
  const block=(e,url)=>{if(!trusted(url))e.preventDefault();};
  c.on('will-navigate',block);c.on('will-redirect',block);
  c.setWindowOpenHandler(({url})=>trusted(url)||url==='about:blank'?{action:'allow',overrideBrowserWindowOptions:{
    width:1280,height:850,icon:windowIcon,autoHideMenuBar:true,title:'智慧教育云 · 自动阅卷',webPreferences:prefs()}}:{action:'deny'});
  c.on('did-create-window',child=>{
    windows.add(child);protect(child.webContents);
    child.on('closed',()=>{windows.delete(child);sync()});
  });
  c.on('did-navigate',sync);c.on('did-navigate-in-page',sync);
  c.on('did-finish-load',()=>{onRoute(c);refresh()});
  c.on('did-fail-load',(_,code,msg,url,main)=>{if(main&&code!==-3){publish({loading:false});emit('notice','平台页面暂时无法加载，请检查网络后刷新。')}});
}
function pages(){
  const live=[...windows].filter(w=>!w.isDestroyed()).map(w=>w.webContents);
  if(view&&!view.webContents.isDestroyed())live.unshift(view.webContents);
  return live;
}
function sync(){
  if(!view||!host||host.isDestroyed())return;
  const c=view.webContents, url=c.getURL().split('?')[0];
  const pair=Object.entries(routes).find(([,r])=>url===base+r[1]);
  if(pair)active=pair[0];
  else if(url.includes('/zhihuiyun/login/'))active='login';
  const state={active,ready:pages().some(w=>allowed(w.getURL())),catalog};
  host.webContents.send('desk-event',{type:'cloud',data:state});
  emit('cloud',state);
}
function open(key='resume',background=false){
  if(busy()&&key!=='resume'){
    emit('notice','批阅进行中，请先完成或停止本次批阅再切换平台页面。');
    goBack(false);return;
  }
  configure();
  if(!started){started=true;setInterval(refresh,1800).unref();}
  if(key==='resume'){
    const paper=[...windows].find(w=>allowed(w.webContents.getURL()));
    if(paper){paper.show();paper.focus();return;}
  }
  if(!host){
    host=new BrowserWindow({width:1490,height:940,icon:windowIcon,show:false,minWidth:1050,minHeight:710,autoHideMenuBar:true,backgroundColor:'#eaf1f6',title:'智慧教育云 · 自动阅卷',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(__dirname,'preload.cjs')}});
    const local=host.webContents;
    local.on('will-navigate',e=>e.preventDefault()); local.setWindowOpenHandler(()=>({action:'deny'}));
    local.once('did-finish-load',sync);
    host.loadFile(path.join(__dirname,'ui','portal.html'));
    view=new WebContentsView({webPreferences:prefs()});host.contentView.addChildView(view);
    const layout=()=>{const [width,height]=host.getContentSize();const left=width<1230?156:185;
      view.setBounds({x:left,y:48,width:width-left,height:height-48});view.webContents.setZoomFactor(Math.min(1,(width-left)/1070));};
    host.on('resize',layout);layout();
    const remote=view.webContents;
    protect(remote);
    host.on('close',event=>{event.preventDefault();host.hide();goBack(false)});
    host.on('closed',()=>{host=null;view=null;if(!remote.isDestroyed())remote.close();publish({loading:false,paper:null})});
    if(key==='resume')key=desk.connected?'tasks':'login';
  }
  if(Object.hasOwn(routes,key)){
    if(!background&&!desk.connected&&key!=='login'){
      destination=key;
      key='login';
    }else if(!background&&key==='login')destination='tasks';
    if(key==='login')afterLogin=true;
    if(key==='tasks'){
      publish({loading:true});
      setTimeout(()=>{if(desk.loading)publish({loading:false})},12000).unref();
    }
    active=key;
    view.webContents.loadURL(base+routes[key][1]).catch(()=>{});sync();
  }
  if(background)return;
  if(host.isMinimized())host.restore();
  host.show();host.focus();
}
function register(send,back,isBusy) {
  emit=send;goBack=back;busy=isBusy;
  ipcMain.handle('portal',({sender,senderFrame},key)=>{
    if(!host||sender!==host.webContents||senderFrame!==sender.mainFrame)return;
    const c=view.webContents;
    if(key==='state')sync();
    else if(key==='work')goBack(false);
    else if(busy()){goBack(false);emit('notice','批阅进行中，切换平台页面前请先停止批阅。');}
    else if(key==='link')goBack(true);
    else if(key==='back'&&c.navigationHistory.canGoBack())c.navigationHistory.goBack();
    else if(key==='forward'&&c.navigationHistory.canGoForward())c.navigationHistory.goForward();
    else if(key==='reload')c.reload();
    else if(Object.hasOwn(routes,key))open(key);
  });
}
function restore(){
  if(fs.existsSync(flag())&&!host){
    open('tasks',true);
    setTimeout(()=>{if(desk.loading)publish({loading:false})},12500).unref();
  }
}
async function page(op,arg={}){
  const hits=pages().filter(w=>allowed(w.getURL()));
  if(hits.length!==1)throw Error(hits.length?'请只保留一个目标题的阅卷页。':'请打开智慧教育云，登录后进入目标考试的普通单份批阅页。');
  const value=await hits[0].executeJavaScript('('+onPaper.toString()+')('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
  if(!value||typeof value!=='object')throw Error('专窗已断开，请重新核对。');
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
const listed=(c,key)=>c.getURL().split('?')[0]===base+routes[key][1];
async function readList(kind,quiet=false){
  if(!['tasks','monitor'].includes(kind))throw Error('请指定要同步的列表。');
  const target=pages().find(w=>listed(w,kind));
  if(!target)throw Error('请先在专窗打开「'+routes[kind][0]+'」，选择学期和考试后再读取。');
  const rows=await target.executeJavaScript('('+visibleRows.toString()+')('+JSON.stringify(kind)+')');
  if(rows==='expired'){
    resetSession();
    if(target===view?.webContents&&listed(target,kind))open('login',!host.isVisible());
    if(!quiet)throw Error('智慧教育云登录已过期，请重新登录。');
    return [];
  }
  if(target.isDestroyed()||!listed(target,kind))return [];
  if(rows==='empty'){
    publish({[kind]:[],loading:false,connected:true});
    if(kind==='tasks'&&resumeAfterLogin&&!busy()){resumeAfterLogin=false;if(host?.isFocused())goBack(false);}
    return [];
  }
  if(!Array.isArray(rows))return [];
  if(rows.length){
    if(!fs.existsSync(flag()))fs.writeFileSync(flag(),'resume',{mode:0o600});
    const wasLoading=desk.loading;
    publish({[kind]:rows,connected:true,loading:false});
    if(kind==="tasks" && wasLoading && resumeAfterLogin && !busy()){resumeAfterLogin=false;if(host?.isFocused())goBack(false);}
  }else if(!quiet)throw Error('当前页面没有可读取的数据。请检查筛选条件，或在专窗直接查看。');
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
        publish({paper,connected:true});
        if(BrowserWindow.getFocusedWindow() && !busy())goBack(false);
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
  if(!host||!listed(view.webContents,'tasks'))open('tasks');
  const c=view.webContents;
  host.show();host.focus();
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
  for(const win of windows)win.destroy();
  host?.destroy();
}
async function clear(){
  close();resetSession();destination='tasks';afterLogin=false;
  const ses=session.fromPartition(partition);
  await ses.clearStorageData();await ses.clearCache();
}
module.exports={open,page,clear,close,register,catalog,readList,visibleRows,restore,pick,updateProgress,windowIcon,state:()=>desk};
