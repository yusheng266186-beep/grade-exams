'use strict';
const fs=require('node:fs'),path=require('node:path');
const {profileStore}=require('../../desktop/cloud-profiles.cjs');
const {inspectPage,pageInfo}=require('../../desktop/cloud-navigation.cjs');
const {accountStore,isAccountPage}=require('../../desktop/cloud-account.cjs');
const {base,routes,trusted,pageKey,taskUrl,homeUrl,centerUrl,visibleRows,bringTaskIntoView,dismissFullscreenPrompt,checkTask}=require('../../desktop/cloud-core.cjs');
const {allowed,onPaper}=require('../../engine/platform.cjs');
const script=(fn,...args)=>'('+fn+')('+args.map(x=>JSON.stringify(x)).join(',')+')';
function fillLogin(url,{account,password},replace){
  if(location.href!==url||document.hidden)return false;
  const box=document.querySelector('#login .login_box .loginbox');
  const fields=[box?.querySelector('input[placeholder*="账号"],input[placeholder*="帐号"],input[autocomplete=username]'),
    box?.querySelector('input[type=password],input[placeholder*="密码"]')];
  if(fields.some(el=>!el?.getClientRects().length||el.disabled||el.readOnly||!replace&&el.value))return false;
  const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
  set.call(fields[0],account);
  set.call(fields[1],password);
  fields.forEach(el=>{
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  });
  return true;
}
function createCloud(home,storage,bridge){
  const store=profileStore(home),sessions=new Map();
  let send,busy,onMatch,timer,heartbeatTimer,refreshing=false,refreshPending=false,beating=false,revision=0,layoutSeq=0;
  function current(id=store.current()){
    if(id!==store.current())throw Error('当前教师档案已切换。');
    return session(id);
  }
  function session(profileId){
    if(!sessions.has(profileId)){
      const dir=store.directory(profileId);
      fs.mkdirSync(dir,{recursive:true});
      const account=accountStore(dir,storage);
      sessions.set(profileId,{profileId,account,flag:path.join(dir,'cloud-session'),tabs:[],visible:false,seq:0,generation:0,dismissed:new Set(),
        state:{profileId,connected:false,tasks:null,paper:null,loading:false,expired:false,remembered:account.has()}});
    }
    return sessions.get(profileId);
  }
  const profiles=()=>store.list(id=>sessions.get(id)?.state.connected);
  const notify=()=>send('cloudProfiles',profiles());
  function publish(s,patch){
    const before=s.state.connected;
    if(Object.keys(patch).every(k=>JSON.stringify(s.state[k])===JSON.stringify(patch[k])))return;
    Object.assign(s.state,patch);
    if(before!==s.state.connected){
      if(s.state.connected){
        fs.writeFileSync(s.flag,'resume');
        if(s===current())void background(route('flush'));
      }else fs.rmSync(s.flag,{force:true});
      notify();
    }
    if(s===current())send('online',s.state);
  }
  const selected=s=>s.tabs.find(t=>t.active);
  const ready=t=>!t.loading&&!t.error;
  const papersIn=s=>s.tabs.filter(t=>allowed(t.url));
  const sameDocument=(a,b)=>a?.id===b.id&&a.visit===b.visit&&a.url===b.url;
  const tabTitle=url=>routes[pageKey(url)]?.[0]||(allowed(url)?'题块评阅':
    centerUrl(url)&&url.includes('#/chooseBlock')?'选择题块':'智慧教育云');
  function sync(){
    const s=current(),tab=selected(s),active=tab&&pageKey(tab.url),papers=papersIn(s);
    const tabs=s.tabs.map(({id,url,active})=>({id,active,title:tabTitle(url)}));
    send('cloud',{profileId:s.profileId,visible:s.visible,revision:++revision,tabs,active,login:active==='login',
      ready:!s.state.expired&&papers.length===1&&!papers[0].error,viewportMode:s.viewportMode||'fit',
      visit:tab?.visit,loading:tab?.loading,error:tab?.error,canBack:tab?.canBack,canForward:tab?.canForward});
  }
  function reset(s,expired){
    s.generation++;
    if(!s.state.connected)fs.rmSync(s.flag,{force:true}); // Failed startup restore.
    clearTimeout(s.syncTimer);
    publish(s,{connected:false,expired,paper:null,tasks:null,loading:false,syncMessage:''});
  }
  const landing=(s,url)=>homeUrl(url)||s.afterLogin&&centerUrl(url)&&!taskUrl(url);
  function changed({profileId,tabs,visible,seq,viewportMode}){
    const s=sessions.get(profileId);
    if(!s||seq<=s.seq)return;
    // WebView may report raw Chinese in the fragment. The page's location.href
    // and the shared inspection helpers use the browser's serialized URL.
    tabs=tabs.map(t=>trusted(t.url)?{...t,url:new URL(t.url).href}:t);
    Object.assign(s,{tabs,visible,seq,viewportMode});
    const tab=selected(s);
    const papers=papersIn(s);
    for(const visit of s.dismissed)if(!papers.some(t=>t.visit===visit))s.dismissed.delete(visit);
    if(s.state.paper&&(papers.length!==1||!sameDocument(papers[0],s.paperTab)||papers[0].error))publish(s,{paper:null});
    if(tab&&pageKey(tab.url)==='login'){
      s.afterLogin=true;
      reset(s,s.state.connected||s.state.expired);
    }else if(tab&&taskUrl(tab.url)&&s.afterLogin){
      s.afterLogin=false;
      publish(s,{expired:false});
    }else if(tab&&!tab.loading&&!tab.error&&(s.afterLogin||!s.state.connected)&&landing(s,tab.url)&&s===current()&&s.landingVisit!==tab.visit){
      publish(s,{connected:true,expired:false});
      // Allow the landing page to finish writing session state before leaving it.
      s.landingVisit=tab.visit;
      clearTimeout(s.redirect);
      s.redirect=setTimeout(()=>{
        const live=selected(s);
        if(s===current()&&live?.visit===tab.visit&&!live.error&&landing(s,live.url))open('tasks',!s.visible);
      },650).unref();
    }
    if(s===current()){
      sync();
      if(refreshing)refreshPending=true;
      else void refresh();
    }
  }
  const route=(key,args={},s=current())=>bridge('cloud',{...args,key,profileId:s.profileId});
  const background=p=>p.catch(e=>send('notice',e.message));
  function open(key='resume',hidden=false){
    const s=current(),papers=papersIn(s);
    const tab=!s.state.expired&&papers.length===1&&ready(papers[0])?papers[0]:selected(s);
    if(key==='resume'&&tab&&(!s.state.expired||pageKey(tab.url)==='login'))return background(route('select',{id:tab.id}));
    if(!s.state.connected&&!hidden)key='login';
    if(!Object.hasOwn(routes,key))key='tasks';
    return background(route('open',{url:base+routes[key][1],hidden}));
  }
  function hide(){
    current().visible=false;sync();
    return background(route('work'));
  }
  async function portal(key,args={}){
    const s=current();
    if(args.profileId&&args.profileId!==s.profileId)return false;
    if(key==='state')return sync();
    if(key==='work')return hide();
    if(key==='layout'){
      // State notifications can overtake a measurement. Only a newer measurement
      // supersedes it, including resizes within one render.
      const {revision,layoutSeq:step=0,width,height}=args;
      if(!s.visible||!(width>0&&height>0)||revision<s.layoutRevision||
        revision===s.layoutRevision&&step<s.layoutStep)return;
      s.layoutRevision=revision;s.layoutStep=step;
      return route('layout',{...args,seq:++layoutSeq});
    }
    if(busy())return false;
    if(key==='restore'){
      const t=s.tabs.find(t=>t.id===args.id&&t.visit===args.visit);
      if(!t||t.loading||t.error||pageKey(t.url)==='login')return false;
      await route('select',{id:t.id});return true;
    }
    if(!s.visible)return;
    if(key==='link'){await hide();send('capture',s.profileId);}
    else if(key==='viewportMode')return route(key,{mode:args.mode==='zoom'?'zoom':'fit'});
    else if(Object.hasOwn(routes,key))return open(key);
    else if(['back','forward','reload','select','dismiss'].includes(key))return route(key,{id:args.id});
  }
  function documentFor(s,tab){
    const generation=s.generation;
    function check(){
      const live=s.tabs.find(t=>t.id===tab.id);
      if(current()!==s||s.generation!==generation||!sameDocument(live,tab)||!ready(live)||!trusted(tab.url))
        throw Error('页面已切换，请重新核对。');
    }
    async function evaluate(fn,...args){
      check();
      const result=await bridge('evalAsync',{profileId:s.profileId,id:tab.id,visit:tab.visit,url:tab.url,script:script(fn,...args),
        timeoutMs:fn===visibleRows||fn===dismissFullscreenPrompt?12000:90000});
      check();return result;
    }
    return {check,evaluate};
  }
  // Expose the portal's tab buttons to the existing inspect_page / click_entry
  // tool. Match both the label and the tab ID, even for identical paper titles.
  const tabEntry=t=>({text:tabTitle(t.url),context:'智慧教育云标签页 '+t.id});
  async function inspect(click){
    const s=current(),tab=selected(s);
    if(!tab||tab.loading||tab.error)throw Error('请先打开智慧教育云页面并等待加载完成。');
    const result=await inspectPage(tab.url,click,documentFor(s,tab).evaluate);
    if(click)return result;
    const pages=agentPages();
    for(const [i,p] of pages.entries())if(!p.active&&p.ready)p.entry=tabEntry(s.tabs[i]);
    return {...result,pages};
  }
  function agentPages(){
    return current().tabs.map(t=>{
      const info=pageInfo(t.url);
      return {id:t.id,url:info?.url||'',key:pageKey(t.url),active:!!t.active,
        ready:!!info&&!info.login&&ready(t),loading:!!t.loading,error:!!t.error};
    });
  }
  async function navigate({action,id,match,contextMatch='',profileId}){
    if(busy())throw Error('请先等待当前任务或登录结束。');
    const s=current(profileId),[main,...extras]=s.tabs;
    const eligible=t=>{
      const info=t&&pageInfo(t.url);
      return info&&!info.login;
    };
    if(action==='tasks'){
      if(main&&taskUrl(main.url)&&s.state.connected){
        await route('select',{id:main.id},s);
        await route('reload',{},s);
      }else await open('tasks');
      return true;
    }
    if(action==='clickText'){
      const pane=s.tabs.find(t=>!t.active&&tabEntry(t).context===contextMatch);
      if(pane&&tabTitle(pane.url)===match)return navigate({action:'selectPane',id:pane.id,profileId:s.profileId});
      if(!s.visible)throw Error('请先选择要操作的标签页。');
      return inspect({match,contextMatch});
    }
    if(action==='selectPane'){
      const tab=s.tabs.find(t=>t.id===id);
      if(!eligible(tab))throw Error('无法选择该标签页。');
      await route('select',{id},s);
      return true;
    }
    if(action==='closeExtraPanes'){
      if(!main||!taskUrl(main.url))throw Error('请先打开主任务页。');
      if(!extras.every(eligible))throw Error('请先手动核对登录页或非平台标签页。');
      for(const t of extras)await route('dismiss',{id:t.id},s);
      await route('select',{id:main.id},s);
      publish(s,{paper:null});
      return extras.length;
    }
    throw Error('不允许此导航操作。');
  }
  function paper(s){
    const hits=papersIn(s);
    if(s.state.expired||hits.length!==1)throw Error('请登录并只打开一个目标题的阅卷页。');
    const doc=documentFor(s,hits[0]);
    return async(op,arg={})=>{
      const value=await doc.evaluate(onPaper,op,arg);
      if(!value||typeof value!=='object')throw Error('平台连接中断。');
      if(value.error)throw Object.assign(Error(value.error),{notSent:!!value.notSent});
      if(['preview','info','history'].includes(op)&&![value.scope,value.binding].every(x=>/^[a-f0-9]{64}$/.test(x)))throw Error('读取平台信息失败。');
      return value;
    };
  }
  async function lock({cloudProfileId,scope,binding,job}){
    if(!scope||!binding)throw Error('请先关联在线题目。');
    const s=current(cloudProfileId||undefined),execute=paper(s);
    const {question,block,maxScore,step}=job;
    const fixed={scope,binding,target:{question,block,maxScore,step}};
    async function verify(){
      const live=await execute('locate',fixed);
      if(!live.ready||live.binding!==binding||live.scope!==scope)throw Error('教师或题目已切换，请重新核对。');
    }
    await verify();
    return {profileId:s.profileId,verify,async page(op,arg={}){
      const write=['submit','correct'].includes(op);
      try{
        if(arg.binding&&arg.binding!==binding||arg.scope&&arg.scope!==scope)throw Error('请重新核对题目。');
        if(write)await verify();
      }catch(e){if(write)e.notSent=true;throw e;}
      return execute(op,{...arg,...fixed});
    }};
  }
  async function scanTasks(s,tabs){
    const generation=s.generation;
    const results=await Promise.allSettled(tabs.map(tab=>documentFor(s,tab).evaluate(visibleRows)));
    if(s!==current()||generation!==s.generation)throw Error('教师或页面已切换，请重新同步。');
    const rows=new Map();
    let rendered=false;
    for(const [i,{value}] of results.entries()){
      if(!s.tabs.some(t=>sameDocument(t,tabs[i])&&ready(t)))continue;
      if(value==='expired'){
        reset(s,true);
        throw Error('智慧教育云登录已过期，请重新登录。');
      }
      if(value==='empty')rendered=true;
      if(!Array.isArray(value))continue;
      for(const row of value){
        const key=JSON.stringify(row.slice(0,3));
        if(!rows.has(key))rows.set(key,{row,id:tabs[i].id});
      }
    }
    // [] from the extractor means the SPA has not rendered a result yet.
    if(!rendered&&!rows.size){
      if(results.every(r=>r.status==='rejected'))throw results[0].reason;
      if(s.state.tasks===null)publish(s,{tasks:[]});
      return null;
    }
    const tasks=Array.from(rows.values(),x=>x.row);
    s.taskTabs=Array.from(rows.values(),x=>x.id);
    clearTimeout(s.syncTimer);
    publish(s,{connected:true,expired:false,tasks,loading:false,syncMessage:''});
    return tasks;
  }
  async function readList(){
    const s=current(),tabs=s.tabs.filter(t=>taskUrl(t.url));
    const message='正在同步阅卷任务，页面加载后将自动更新。';
    publish(s,{loading:true,syncMessage:message});
    clearTimeout(s.syncTimer);
    s.syncTimer=setTimeout(()=>{
      if(s.state.loading)publish(s,{loading:false,syncMessage:'同步超时，请检查网络或刷新阅卷任务页。'});
    },12000).unref();
    try{
      if(!tabs.length||tabs.every(t=>t.error)){
        await route('open',{url:base+routes.tasks[1],hidden:false});
        return null;
      }
      const loaded=tabs.filter(ready);
      return loaded.length?await scanTasks(s,loaded):null;
    }catch(e){
      clearTimeout(s.syncTimer);
      publish(s,{loading:false,syncMessage:''});
      throw Error('同步任务失败。'+e.message);
    }
  }
  async function heartbeat(){
    const s=current();
    if(beating||busy()||!s.state.connected||s.state.loading)return;
    const tabs=s.tabs.filter(ready);
    if(tabs.some(t=>pageKey(t.url)==='login'))return;
    const papers=tabs.filter(t=>allowed(t.url)),task=tabs.find(t=>taskUrl(t.url));
    if(papers.length!==1&&!task)return;
    beating=true;
    try{
      const expired=papers.length===1?(await paper(s)('locate',{checkSession:true,heartbeat:true})).expired:
        await documentFor(s,task).evaluate(checkTask,task.url);
      if(expired===true&&!busy()){
        reset(s,true);
        send('notice','智慧教育云登录已过期，请手动重新登录。');
      }
    }catch{/* Network errors and tab changes do not prove expiry. */}finally{beating=false;}
  }
  async function fillAccount(s,t){
    const saved=await s.account.load().catch(e=>{
      if(s===current()&&s.visible&&selected(s)?.visit===t.visit&&s.warned!==t.visit){
        s.warned=t.visit;
        send('notice',e.message);
      }
    });
    if(saved&&s===current()&&s.visible&&selected(s)?.visit===t.visit&&s.account.has()&&
      await documentFor(s,t).evaluate(fillLogin,t.url,saved,!!s.replace)){
      s.filled=t.visit;s.replace=false;
    }
  }
  async function scanPapers(s,tabs){
    await Promise.all(tabs.map(async t=>{
      if(s.dismissed.has(t.visit))return;
      if(await documentFor(s,t).evaluate(dismissFullscreenPrompt,t.url).catch(()=>false))s.dismissed.add(t.visit);
    }));
    if(s!==current()||busy()||s.state.expired||tabs.length!==1||papersIn(s).length!==1)return;
    const tab=tabs[0];
    documentFor(s,tab).check();
    const execute=paper(s),located=await execute('locate');
    if(busy()||s.state.paper?.binding===located.binding)return;
    if(s.state.paper)publish(s,{paper:null});
    if(!located.ready)return;
    const {scope,binding,exam,question,block,maxScore,count,total}=await execute('preview');
    if(binding!==located.binding||busy()||papersIn(s).length!==1)return;
    const info={scope,binding,exam,question,block,maxScore,count,total};
    s.paperTab=tab;
    publish(s,{connected:true,expired:false,paper:info});
    onMatch?.(s.profileId,info);
  }
  async function refresh(){
    if(refreshing||beating||busy())return;
    const s=current(),t=selected(s);
    const fill=t&&ready(t)&&isAccountPage(t.url)&&s.visible&&s.account.has()&&s.filled!==t.visit;
    const tabs=s.tabs.filter(ready);
    const tasks=tabs.filter(t=>taskUrl(t.url)),papers=tabs.filter(t=>allowed(t.url));
    if(!fill&&(s.state.expired||!tasks.length&&!papers.length))return;
    refreshing=true;
    try{
      // A slow or transitioning task page must not prevent paper discovery.
      if(fill)await fillAccount(s,t);
      else await Promise.allSettled([tasks.length&&scanTasks(s,tasks),papers.length&&scanPapers(s,papers)]);
    }catch{/* The login page can change while the vault is opening. */}finally{
      refreshing=false;
      if(refreshPending){refreshPending=false;void refresh();}
    }
  }
  async function change(action,{profileId,name}){
    if(busy())throw Error('请等待当前任务结束。');
    if(action==='create'||action==='switch'){
      const id=action==='create'?store.create(name).id:profileId;
      const prev=current(),next=session(id);
      if(prev!==next){
        prev.generation++;
        const multi=await route('activate',{},next);
        prev.visible=false;
        if(!multi){
          prev.tabs=[];publish(prev,{connected:false,paper:null,tasks:null});
        }
        store.activate(id);sync();send('online',next.state);restore();
      }
    }else if(action==='rename')store.rename(profileId,name);
    else if(action==='remove'||action==='clear'){
      if(action==='remove'&&profileId===store.current())throw Error('不能移除当前教师档案。');
      const s=session(profileId);
      await route('clear',{},s);
      s.account.forget();fs.rmSync(s.flag,{force:true});sessions.delete(profileId);
      if(action==='remove')store.remove(profileId);
      if(profileId===store.current()){sync();send('online',current().state);}
    }
    notify();return profiles();
  }
  function restore(){const s=current();if(!s.tabs.length&&fs.existsSync(s.flag))open('tasks',true);}
  return {
    register(emit,isBusy,match){
      send=emit;busy=isBusy;onMatch=match;current();
      heartbeatTimer=setInterval(heartbeat,10*60*1000).unref();
      timer=setInterval(refresh,2000).unref();
    },
    state:()=>current().state,profiles,change,open,hide,portal,sync,changed,restore,readList,lock,inspect,
    agentPages,navigate,
    page(op,arg,id){
      if(!['preview','locate','peerStats'].includes(op))throw Error('请先锁定阅卷页。');
      return paper(current(id))(op,arg);
    },
    async pick(index,calm){
      const s=current(),title=s.state.tasks?.[index]?.[0];
      if(!title||busy())throw Error('请重新选择考试。');
      const tab=s.tabs.find(t=>t.id===s.taskTabs?.[index]&&taskUrl(t.url))||s.tabs.find(t=>taskUrl(t.url));
      if(!tab){await open('tasks');return false;}
      await route('select',{id:tab.id});
      return documentFor(s,tab).evaluate(bringTaskIntoView,title,!!calm);
    },
    async saveAccount({profileId,account,password,consent,fill}){
      const s=current(profileId);
      if(consent!==true||busy())throw Error('请确认保存账号和密码。');
      await s.account.save(account,password);s.filled=null;s.replace=fill===true;
      publish(s,{remembered:true});
    },
    forgetAccount(id){const s=current(id);s.account.forget();publish(s,{remembered:false});if(isAccountPage(selected(s)?.url))background(route('reload'));},
    cancelSave:id=>current(id).account.cancelSave(),
    updateProgress(binding,data){const s=current();if(s.state.paper?.binding===binding)publish(s,{paper:{...s.state.paper,...data}});},
    remember(id,teachers){current(id);store.remember(id,teachers);notify();},
    flush:()=>route('flush'),close(){
      clearInterval(timer);clearInterval(heartbeatTimer);
      for(const s of sessions.values()){clearTimeout(s.redirect);clearTimeout(s.syncTimer);}
      return background(route('close'));
    }
  };
}
module.exports={createCloud};
