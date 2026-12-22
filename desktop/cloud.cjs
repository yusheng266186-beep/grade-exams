'use strict';
const path=require('node:path');
const {WebContentsView,session,ipcMain,app,safeStorage}=require('electron');
const {accountStore,isAccountPage}=require('./cloud-account.cjs');
const fs=require('node:fs');
const {allowed,onPaper}=require('../engine/platform.cjs');
const {pageInfo,readPage}=require('./cloud-navigation.cjs');
const windowIcon=process.platform==='win32'&&app.isPackaged?path.join(process.resourcesPath,'app.ico'):undefined;
const base='https://www.istudyway.com.cn/zhihuiyun/';
const center='dajingOnlineReading/index.html#/';
const routes={
  login:['平台登录','login/pc/login.html#/'],
  tasks:['阅卷任务',center+'markingTask']
};
const homeUrl=url=>url.startsWith(base+'home/');
const centerUrl=url=>url.split(/[?#]/)[0]===base+center.split('#')[0];
const taskUrl=url=>centerUrl(url)&&/^\/markingTask\/?(?:\?|$)/.test(url.split('#')[1]);
function trusted(url){
  try{
    const u=new URL(url);
    return u.protocol==='https:' && /(^|\.)istudyway\.com\.cn$/i.test(u.hostname);
  }catch{return false;}
}
const style=fs.readFileSync(path.join(__dirname,'ui/cloud-theme.css'),'utf8');
const signInStyle=fs.readFileSync(path.join(__dirname,'ui/cloud-login.css'),'utf8');
function pageKey(url){
  if(url.startsWith(base+'login/'))return 'login';
  if(allowed(url))return 'paper';
  if(pageInfo(url)?.report)return 'report';
  return Object.entries(routes).find(([,r])=>url.split('?')[0]===base+r[1])?.[0]||'';
}
// Reflect only visible list text. Never read forms, cookies, login fields or account secrets.
function visibleRows(){
  if(/登录信息不存在|登录已失效|登录已过期|请重新登录/.test(document.body.innerText))return 'expired';
  const lines=document.body.innerText.split(/\n+/).map(s=>s.trim()).filter(Boolean);
  if(lines.some(t=>/^(暂无数据|暂无相关数据|暂无任务|暂无考试|无数据|没有符合条件的记录)$/.test(t)))return 'empty';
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
function bringTaskIntoView(title,calm) {
  const matches=Array.from(document.querySelectorAll('div,span,p,b,strong,h1,h2,h3,h4,h5,li,a')).filter(el=>
    el.getClientRects().length&&el.innerText.trim()===title&&
    !Array.from(el.children).some(x=>x.innerText?.trim()===title));
  if(matches.length!==1)return false;
  const node=matches[0];
  const quiet=calm||matchMedia('(prefers-reduced-motion: reduce)').matches;
  node.scrollIntoView({block:'center',behavior:quiet?'instant':'smooth'});
  if(quiet)return true;
  node.animate([{backgroundColor:'#b3dff4',boxShadow:'0 0 0 6px #b3dff4'},{backgroundColor:'transparent',boxShadow:'none'}],{duration:1050,easing:"ease-out"});
  return true;
}
// Runs in an isolated world. Only the paper's fullscreen prompt blocks SPA startup.
function dismissFullscreenPrompt(expected){
  if(location.href!==expected)return false;
  const modal='dialog,[role=dialog],[role=alertdialog],.ivu-modal,.ivu-modal-content,.el-message-box,.el-dialog,.ant-modal-content';
  const visible=el=>!el.closest('[hidden],[aria-hidden=true],[inert]')&&el.getClientRects().length&&
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  for(const box of document.querySelectorAll(modal)){
    if(!visible(box)||box.querySelector(modal))continue;
    const walker=document.createTreeWalker(box,NodeFilter.SHOW_TEXT);
    let text='';
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(visible(node.parentElement))text+=node.nodeValue.replace(/\s+/g,'');
    }
    if(!/^温馨提示[：:]?是否进入网页全屏模式[？?]?(?:取消确定|确定取消)$/.test(text))continue;
    const cancel=Array.from(box.querySelectorAll('button,[role=button]')).filter(el=>
      visible(el)&&el.innerText.replace(/\s+/g,'')==='取消');
    if(cancel.length!==1)continue;
    const button=cancel[0];
    if(button.closest('form,a,[form],[formaction],[type=submit],:disabled,[disabled],[aria-disabled=true]')||
       getComputedStyle(button).pointerEvents==='none')continue;
    button.click();
    return true;
  }
  return false;
}
// No navigation, form access or task claims. Restrict the fallback HEAD to
// the already open task document, never follow redirects to a login page.
async function checkTask(url){
  if(location.href!==url)return false;
  if(/登录信息不存在|登录已失效|登录已过期|请重新登录/.test(document.body.innerText))return true;
  const r=await fetch(location.pathname,{method:'HEAD',credentials:'same-origin',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000)});
  return r.status===401;
}

function createCloudSession(profile,{dir,host,goBack,busy,foreground,emit,owners,onMatch}){
  const {partition,id:profileId}=profile;
  const account=accountStore(dir,safeStorage);
  let view,standby,ses,heartbeatTimer,refreshTimer,generation=0;

  const desk={profileId,connected:false,tasks:null,paper:null,loading:false,remembered:account.has(),expired:false};
  let fillId=0,clearing=false,beating=false;
  let handoff,loadTimer,watching=false,afterLogin=false;
  const flag=()=>path.join(dir,'cloud-session');
  function publish(patch){
    if(Object.keys(patch).every(k=>JSON.stringify(patch[k])===JSON.stringify(desk[k])))return;
    Object.assign(desk,patch);emit('online',desk);
  }
  async function flush(){
    if(!ses)return;
    try{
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
    generation++;
    finishHandoff();
    fs.rmSync(flag(),{force:true});
    publish({connected:false,tasks:null,paper:null,loading:false,expired});
  }
  // Automatic navigation can run several documents and a slow SPA before the
  // list exists. Keep the native view hidden for the entire trip, not just until
  // dom-ready. Only an explicit choice may show the provider's task selector.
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
    if(!panes.has(c))return;
    if(pageKey(url)==='login'){
      // Login may be the destination of a redirect in a different tab.
      generation++;
      publish({paper:null});
      for(const other of pages())if(other!==c&&allowed(other.getURL())){removePane(other);other.close();}
      return;
    }
    if(c!==view?.webContents||!afterLogin||handoff)return;
    if(homeUrl(url)||centerUrl(url))startHandoff('tasks');
  }
  function onRoute(c){
    if(c.isDestroyed()||!panes.has(c))return;
    const url=c.getURL();
    if(url.startsWith(base+'login/')){
      resetSession();
      if(c===view?.webContents)afterLogin=true;
      sync();
      return;
    }
    if(!url.startsWith(base))return;
    if(c!==view?.webContents)return;
    guardNavigation(c,url);
    if(taskUrl(url)){afterLogin=false;return;}
    if(!homeUrl(url)&&!(centerUrl(url)&&handoff?.next==='tasks'))return;
    connected();
    afterLogin=false;
    const trip=handoff;
    if(!trip||trip.failed||trip.nextTimer)return;
    // The provider finishes writing session state on its landing page.
    trip.nextTimer=setTimeout(()=>{
      if(handoff!==trip||c.isDestroyed()||taskUrl(c.getURL())||
          !(homeUrl(c.getURL())||centerUrl(c.getURL())))return;
      open(trip.next,!visible,trip);
    },650).unref();
  }
  function configure(){
    if(ses)return;
    ses=session.fromPartition(partition);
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
      if(!foreground()){event.preventDefault();return;}
      const ext=path.extname(item.getFilename()).toLowerCase();
      if(!['.xlsx','.xls','.csv','.pdf','.png','.jpeg','.jpg','.zip','.docx','.doc','.pptx'].includes(ext)){
        event.preventDefault();emit('notice','平台内只允许保存文档、图片和压缩包。');return;
      }
      item.setSaveDialogOptions({title:'另存平台文件',defaultPath:path.basename(item.getFilename()),showOverwriteConfirmation:true});
    });
  }
  const prefs=()=>({partition,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,webSecurity:true,webviewTag:false});
  const panes=new Map();
  let visible=false,selected,sequence=0,revision=0;
  function pages(){
    return [...panes.keys()].filter(c=>!c.isDestroyed());
  }
  function sync(){
    if(!host||host.isDestroyed()||!emit)return;
    const p=panes.get(selected);
    const tabs=pages().map(c=>{
      const entry=panes.get(c);
      const key=pageKey(c.getURL())||entry.key;
      return {id:entry.id,title:routes[key]?.[0]||(key==='paper'?'题块评阅':key==='report'?'评阅监控':'阅卷任务'),active:c===selected};
    });
    const key=p&&(!p.loading?pageKey(selected.getURL()):'')||p?.key;
    const data={profileId,visible,handoff:handoff?(handoff.failed?'failed':'pending'):null,goal:handoff?.next,revision:++revision,active:key,tabs,ready:pages().some(w=>allowed(w.getURL())),
      loading:p?.loading,error:!!p?.error,login:key==='login',visit:p?.visit,
      canBack:!!selected?.navigationHistory.canGoBack(),canForward:!!selected?.navigationHistory.canGoForward()};
    for(const [c,entry] of panes)if(!c.isDestroyed()&&(handoff||c!==selected||!visible||entry.loading||entry.error))entry.view.setVisible(false);
    emit('cloud',data);
  }
  function layout(b){
    const p=panes.get(selected);
    if(!foreground()||handoff||!p||p.loading||p.error||!visible||b.revision!==revision||!host||host.isDestroyed())return;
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
    return foreground()&&!!p&&!handoff&&!clearing&&!busy()&&visible&&selected===c&&view?.webContents===c&&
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
    const main=view?.webContents,pane=panes.get(main),visit=pane?.visit,stamp=generation;
    await account.save(name,password);
    if(pane&&foreground()&&stamp===generation&&panes.get(main)===pane&&pane.visit===visit){
      pane.replaceOnFill=fill===true&&isAccountPage(main.getURL());
      pane.fill=null;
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
    if(!foreground()||input.type!=='keyDown'||input.isComposing||!host||host.isDestroyed())return;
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
    if(foreground()&&host&&!host.isDestroyed())host.webContents.focus();
    if(capture)goBack(true);
  }
  function present(c){
    if(!foreground()||!panes.has(c)||c.isDestroyed())return;
    selected=c;visible=true;
    if(host.isMinimized())host.restore();
    host.show();host.focus();sync();
  }
  function removePane(c){
    const p=panes.get(c);
    if(!p)return;
    panes.delete(c);owners.delete(c);
    if(host&&!host.isDestroyed())host.contentView.removeChildView(p.view);
    if(c===selected)selected=pages().at(-1);
    if(!selected)visible=false;
    if(view===p.view)view=null;
    if(standby===c)standby=null;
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
      if(foreground())exitWindow();
    });
    const p={id:++sequence,view:pane,key,loading:true};
    panes.set(c,p);owners.set(c,profileId);
    pane.setVisible(false);pane.setBackgroundColor('#f9fcff');pane.setBorderRadius?.(16);
    host.contentView.addChildView(pane);
    const block=(e,url)=>{
      if(!trusted(url)&&url!=='about:blank'||!foreground()&&allowed(url))e.preventDefault();
    };
    c.on('will-navigate',block);c.on('will-redirect',block);
    c.setWindowOpenHandler(({url})=>{
      if(!trusted(url)&&url!=='about:blank')return {action:'deny'};
      if(!foreground()||!visible||busy()||handoff||c!==selected)return {action:'deny'};
      if(afterLogin&&(homeUrl(url)||centerUrl(url))&&view?.webContents){
        const main=view.webContents;
        guardNavigation(main,url);
        const trip=handoff;
        main.loadURL(url).catch(()=>{if(handoff===trip)failHandoff();});
        return {action:'deny'};
      }
      return {action:'allow',createWindow:opts=>{
        if(!foreground()||!visible||busy()||c!==selected)throw Error('教师或页面已切换。');
        const v=createPane(opts,pageKey(url)||'more');
        present(v.webContents);
        return v.webContents;
      }};
    });
    c.once('destroyed',()=>removePane(c));
    c.on('did-start-navigation',(_,url,inPage,mainFrame)=>{
      if(!mainFrame||!panes.has(c))return;
      p.visit=(p.visit||0)+1;p.fill=null;
      guardNavigation(c,url);
      if(inPage)return;
      p.epoch=(p.epoch||0)+1;p.loading=true;p.error=false;p.fill=null;p.replaceOnFill=false;
      p.dismissedFullscreen=false;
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
        if(!panes.has(c)||c.isDestroyed()||p.epoch!==epoch)return;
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
    if(clearing||busy()&&!background){
      emit('notice','任务进行中，请先完成或停止，再切换阅卷任务。');return;
    }
    configure();
    if(!heartbeatTimer){
      heartbeatTimer=setInterval(heartbeat,10*60*1000).unref();
      refreshTimer=setInterval(refresh,1800).unref();
    }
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
      key='login';
    }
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
  function filled(e,id){
    const p=panes.get(e.sender);
    if(!canFill(e.sender,e.senderFrame,p)||p.fill?.id!==id||p.fill.phase!=='sent')return;
    p.fill.phase='filled';
    emit('notice','已填入本机保存的账号和密码。请核对账号，按平台提示完成登录。');
  }
  function portal(key,body){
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
  }
  function restore(){
    if(fs.existsSync(flag())&&!view){
      startHandoff('tasks');
      open('tasks',true,handoff);
    }
  }
  // A task holds this exact document for its entire lifetime. Never reselect a tab on retry.
  function paperDocument(){
    const hits=pages().filter(w=>allowed(w.getURL()));
    if(desk.expired||pages().some(c=>pageKey(c.getURL())==='login'))throw Error('请先重新登录并打开本题阅卷页。');
    if(hits.length!==1)throw Error(hits.length?'请只保留一个目标题的阅卷页。':'请打开智慧教育云，登录后进入目标考试的普通单份批阅页。');
    const tab=hits[0],pane=panes.get(tab),url=tab.getURL(),visit=pane.visit,stamp=generation;
    function check(){
      if(!foreground()||generation!==stamp||tab.isDestroyed()||panes.get(tab)!==pane||pane.visit!==visit||
         pane.error||tab.isLoadingMainFrame()||tab.getURL()!==url)
        throw Error('阅卷页已切换或连接中断，请先进入本题阅卷页。');
    }
    async function execute(op,arg={}){
      check();
      if(op==='peerStats'&&(!arg.binding||!arg.scope||!arg.target))throw Error('请先进入本题阅卷页。');
      const value=await tab.executeJavaScript('('+onPaper.toString()+')('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
      check();
      if(!value||typeof value!=='object')throw Error('平台内已断开，请重新核对。');
      if(value.error)throw Object.assign(Error(value.error),{notSent:!!value.notSent});
      if(['preview','info','history'].includes(op)&&![value.scope,value.binding].every(v=>/^[a-f0-9]{64}$/.test(v)))throw Error('读取平台信息失败。');
      return value;
    }
    return {execute,check};
  }
  async function page(op,arg){
    if(!['preview','peerStats','locate'].includes(op))throw Error('请先锁定本题阅卷页。');
    return paperDocument().execute(op,arg);
  }
  async function lock({cloudProfileId,scope,binding,job}){
    if(cloudProfileId&&cloudProfileId!==profileId)throw Error('请切回本题所属的教师档案。');
    if(!scope||!binding)throw Error('请先关联在线题目。');
    const doc=paperDocument();
    const {question,block,maxScore,step}=job;
    const fixed={scope,binding,target:{question,block,maxScore,step}};
    async function verify(){
      const live=await doc.execute('locate',fixed);
      if(!live.ready||live.binding!==binding||live.scope!==scope)throw Error('教师或题目已切换，请重新核对。');
    }
    await verify();
    return {profileId,verify,async page(op,arg={}){
      const write=op==='submit'||op==='correct';
      try{
        if(arg.binding&&arg.binding!==binding||arg.scope&&arg.scope!==scope)throw Error('教师或题目已切换，请重新核对。');
        if(write)await verify();
        doc.check();
      }catch(e){if(write)e.notSent=true;throw e;}
      // onPaper checks these again inside the same execution as the platform request.
      return doc.execute(op,{...arg,...fixed});
    }};
  }
  const listed=c=>taskUrl(c.getURL());
  async function readList(quiet=false){
    const trip=handoff;
    const target=trip?view?.webContents:quiet?pages().find(listed):selectedPage();
    const visit=panes.get(target)?.visit,stamp=generation;
    if(trip&&(!target||!listed(target)))return [];
    if(!target||!listed(target))throw Error('请先在平台中打开「'+routes.tasks[0]+'」，选择学期和考试后再读取。');
    const rows=await target.executeJavaScript('('+visibleRows.toString()+')()');
    if(target.isDestroyed()||!panes.has(target)||panes.get(target).visit!==visit||stamp!==generation||trip!==handoff||!listed(target))return [];
    if(rows==='expired'){
      resetSession(true);
      if(!quiet&&target===view?.webContents&&listed(target))open('login');
      if(!quiet)throw Error('智慧教育云登录已过期，请重新登录。');
      return [];
    }
    if(rows==='empty'||Array.isArray(rows)&&rows.length){
      const result=rows==='empty'?[]:rows;
      connected({tasks:result,loading:false});
      if(trip?.next==='tasks'){
        finishHandoff();afterLogin=false;
        if(visible)hide();else sync();
      }
      return result;
    }
    if(!Array.isArray(rows))return [];
    if(!quiet)throw Error('当前页面没有可读取的数据。请检查筛选条件，或在平台内直接查看。');
    return rows;
  }
  async function heartbeat(){
    if(beating||watching||foreground()&&busy()||!desk.connected||desk.loading||clearing||handoff)return;
    const ready=pages().filter(c=>!c.isLoadingMainFrame());
    if(ready.some(c=>pageKey(c.getURL())==='login'))return;
    const papers=ready.filter(c=>allowed(c.getURL()));
    const c=foreground()&&papers.length===1?papers[0]:ready.find(c=>taskUrl(c.getURL()));
    if(!c)return;
    const url=c.getURL(),visit=panes.get(c).visit,stamp=generation;
    beating=true;
    try{
      const expired=allowed(url)?(await page('locate',{checkSession:true,heartbeat:true})).expired:
        await c.executeJavaScriptInIsolatedWorld(1001,[{code:'('+checkTask.toString()+')('+JSON.stringify(url)+')'}]);
      if(expired===true&&stamp===generation&&(!foreground()||!busy())&&panes.has(c)&&!c.isDestroyed()&&panes.get(c).visit===visit&&c.getURL()===url){
        resetSession(true);
        emit('notice','智慧教育云登录已过期，请手动重新登录。');
      }
    }catch{}finally{beating=false;} // A network interruption does not prove expiry.
  }
  async function refresh(){
    if(watching||clearing||(foreground()?busy():!handoff)||desk.expired&&!desk.connected&&!handoff&&!afterLogin)return;
    const stamp=generation;
    watching=true;
    try{
      for(const c of pages()){
        if(!foreground()||stamp!==generation||!panes.has(c)||c.isDestroyed()||busy())continue;
        const url=c.getURL(),pane=panes.get(c);
        if(!allowed(url)||c.isLoadingMainFrame()||pane.dismissedFullscreen)continue;
        const epoch=pane.epoch;
        const code='('+dismissFullscreenPrompt.toString()+')('+JSON.stringify(url)+')';
        const dismissed=await c.executeJavaScriptInIsolatedWorld(1001,[{code}]).catch(()=>false);
        if(dismissed&&stamp===generation&&pane.epoch===epoch)pane.dismissedFullscreen=true;
      }
      if(stamp!==generation||foreground()&&busy())return;
      if(pages().some(c=>taskUrl(c.getURL())&&!c.isLoadingMainFrame()))await readList(true);
      if(!foreground()||stamp!==generation||busy())return;
      const papers=pages().filter(c=>allowed(c.getURL()));
      if(papers.length!==1){
        if(desk.paper)publish({paper:null});
        return;
      }
      const doc=paperDocument();
      const located=await doc.execute('locate');
      if(located.ready&&located.binding!==desk.paper?.binding){
        const pv=await doc.execute('preview');
        doc.check();
        if(pv.binding===located.binding){
          const paper={scope:pv.scope,binding:pv.binding,exam:pv.exam,question:pv.question,block:pv.block,maxScore:pv.maxScore,count:pv.count,total:pv.total};
          if(busy())return;
          connected({paper});
          onMatch?.(profileId,paper);
          if(visible)hide();
        }
      }
    }catch{
      if(stamp===generation&&desk.paper&&!busy())publish({paper:null});
    }finally{watching=false;}
  }
  async function pick(index,calm=false){
    const stamp=generation,info=desk.tasks?.[index];
    if(!info)throw Error('任务列表已变，请重新同步。');
    if(busy())throw Error('批阅进行中，请先停止或完成本次批阅。');
    if(!view||!listed(view.webContents))open('tasks');
    const c=view.webContents;
    present(c);
    for(let attempt=0;attempt<22;attempt++){
      if(stamp!==generation||busy())break;
      if(!c.isDestroyed()&&listed(c)&&!c.isLoadingMainFrame()){
        const visit=panes.get(c)?.visit;
        const visible=await c.executeJavaScript('('+bringTaskIntoView.toString()+')('+JSON.stringify(info[0])+','+Boolean(calm)+')');
        if(visible&&stamp===generation&&panes.has(c)&&panes.get(c).visit===visit)return true;
      }
      await new Promise(resolve=>setTimeout(resolve,250));
      if(c.isDestroyed()||busy())break;
    }
    return false;
  }
  function updateProgress(binding,progress){
    if(binding&&desk.paper?.binding===binding)publish({paper:{...desk.paper,...progress}});
  }
  function agentPages(){
    return pages().map(c=>{
      const p=panes.get(c),raw=c.getURL(),info=pageInfo(raw);
      const loading=!!p.loading||c.isLoadingMainFrame(),error=!!p.error;
      return {id:p.id,url:info?.url||'',key:pageKey(raw)||p.key,active:c===selected,
        ready:!!info&&!info.login&&!loading&&!error,loading,error};
    });
  }
  function selectedPage(){
    const p=panes.get(selected);
    if(!p||selected.isDestroyed()||p.loading||p.error||handoff||clearing)throw Error('请等待当前智慧教育云页面就绪。');
    return selected;
  }
  async function inspect(click){
    const c=selectedPage(),visit=panes.get(c).visit,stamp=generation;
    const result=await readPage(c,click);
    if(stamp!==generation||!panes.has(c)||!click&&panes.get(c).visit!==visit)
      throw Error('教师或页面已切换，请重新读取。');
    return result;
  }
  async function navigate({action,id,match,contextMatch=''}){
    if(busy()||clearing||handoff)throw Error('请先等待当前任务或登录结束。');
    if(action==='tasks'){
      const main=view?.webContents;
      if(main&&listed(main)&&desk.connected){
        present(main);
        main.reload();
      }else open('tasks');
      return true;
    }
    if(action==='clickText'){
      if(!visible)throw Error('请先选择要操作的标签页。');
      return inspect({match,contextMatch});
    }
    const eligible=c=>{
      const info=pageInfo(c.getURL());
      return info&&!info.login;
    };
    if(action==='selectPane'){
      const c=pages().find(c=>panes.get(c).id===id);
      if(!c||!eligible(c))throw Error('无法选择该标签页。');
      present(c);
      return true;
    }
    if(action==='closeExtraPanes'){
      const main=view?.webContents;
      if(!main||!listed(main))throw Error('请先打开主任务页。');
      const extras=pages().filter(c=>c!==main);
      if(!extras.every(eligible))throw Error('请先手动核对登录页或非平台标签页。');
      for(const c of extras){removePane(c);c.close();}
      present(main);
      publish({paper:null});
      return extras.length;
    }
    throw Error('不允许此导航操作。');
  }
  function close(){
    generation++;
    clearInterval(heartbeatTimer);clearInterval(refreshTimer);
    heartbeatTimer=refreshTimer=null;
    finishHandoff();clearTimeout(loadTimer);
    visible=false;
    for(const c of pages()){removePane(c);c.close();}
    view=selected=null;
  }
  async function clear(){
    clearing=true;
    try{
      close();resetSession(false);afterLogin=false;
      forgetAccount();
      configure();
      await ses.clearStorageData();await ses.clearCache();await flush();
    }finally{clearing=false;}
  }
  function suspend(){
    generation++;
    hide();
    if(!desk.connected||handoff||pages().some(c=>listed(c)||pageKey(c.getURL())==='login'))return;
    // Preserve the paper even when it replaced the main task document.
    standby=createPane({},'tasks').webContents;
    standby.loadURL(base+routes.tasks[1]).catch(()=>{});
  }
  function resume(show){
    generation++;
    if(standby){
      const c=standby;
      removePane(c);c.close();
    }
    emit('online',desk);
    if(show)open('resume');else sync();
    void refresh();
  }
  return {heartbeat,open,page,lock,clear,close,saveAccount,forgetAccount,cancelSave:account.cancelSave,flush,readList,restore,pick,hide,updateProgress,state:()=>desk,
    portal,windowKeys,deliverFill,filled,suspend,resume,visible:()=>visible,agentPages,inspect,navigate};
}

function createManager(send,goBack,busy,host,onMatch){
  const store=require('./cloud-profiles.cjs').profileStore(app.getPath('userData'));
  const sessions=new Map(),owners=new WeakMap();
  const profiles=()=>store.list(id=>sessions.get(id)?.state().connected);
  const notify=()=>send('cloudProfiles',profiles());
  function instance(id){
    if(sessions.has(id))return sessions.get(id);
    const dir=store.directory(id),foreground=()=>id===store.current();
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    let online=false;
    const emit=(type,data)=>{
      if(type==='online'&&online!==data.connected){online=data.connected;notify();}
      if(foreground())send(type,data);
    };
    const session=createCloudSession(store.get(id),{dir,host,goBack,busy,foreground,emit,owners,onMatch});
    sessions.set(id,session);
    return session;
  }
  function current(expected){
    const id=store.current();
    if(expected!==undefined&&expected!==id)throw Error('当前教师档案已切换，请切回本题所属教师。');
    return instance(id);
  }
  current();
  host.webContents.on('before-input-event',(...args)=>current().windowKeys(...args));
  const fullscreen=()=>send('windowFullscreen',host.isFullScreen());
  host.on('enter-full-screen',fullscreen);
  host.on('leave-full-screen',fullscreen);
  for(const [channel,method] of [['cloud:ready','deliverFill'],['cloud:filled','filled']]){
    ipcMain.on(channel,(e,id)=>sessions.get(owners.get(e.sender))?.[method](e,id));
  }
  ipcMain.handle('portal',({sender,senderFrame},key,body={})=>{
    if(host.isDestroyed()||sender!==host.webContents||senderFrame!==sender.mainFrame)return;
    if(body.profileId!==store.current())return false;
    return current().portal(key,body);
  });
  let changing=false;
  async function change(action,{profileId,name}){
    if(busy()||changing)throw Error('任务进行中，请结束后再管理教师档案。');
    changing=true;
    try{
      if(action==='create'||action==='switch'){
        const id=action==='create'?store.create(name).id:profileId;
        const old=current(),next=instance(id);
        if(old!==next){
          const show=old.visible();
          store.activate(id);
          old.suspend();
          notify();
          next.resume(show);
          return profiles();
        }
      }else if(action==='rename')store.rename(profileId,name);
      else if(action==='remove'||action==='clear'){
        if(action==='remove'&&profileId===store.current())throw Error('不能移除当前教师档案。');
        await instance(profileId).clear();
        if(action==='remove'){
          store.remove(profileId);
          sessions.delete(profileId);
        }
      }else throw Error('未知教师档案操作。');
      notify();
      return profiles();
    }finally{changing=false;}
  }
  return {current,profiles,change,
    remember(id,teachers){current(id);store.remember(id,teachers);notify();},
    restore(){for(const {id} of store.all())instance(id).restore();},
    flush:()=>Promise.all([...sessions.values()].map(s=>s.flush())),
    close(){for(const s of sessions.values())s.close();}
  };
}

let manager;
function register(...args){manager=createManager(...args);}
const active=method=>(...args)=>manager.current()[method](...args);
module.exports={register,windowIcon,visibleRows,
  profiles:()=>manager.profiles(),change:(action,b)=>manager.change(action,b),
  remember:(id,teachers)=>manager.remember(id,teachers),
  restore:()=>manager.restore(),flush:()=>manager.flush(),close:()=>manager.close(),
  saveAccount:b=>manager.current(b.profileId).saveAccount(b),
  forgetAccount:id=>manager.current(id).forgetAccount(),cancelSave:id=>manager.current(id).cancelSave(),
  page:(op,arg,id)=>manager.current(id).page(op,arg),lock:active('lock'),
  state:active('state'),open:active('open'),hide:active('hide'),heartbeat:active('heartbeat'),
  readList:active('readList'),pick:active('pick'),updateProgress:active('updateProgress'),
  agentPages:active('agentPages'),inspect:active('inspect'),navigate:active('navigate')};
