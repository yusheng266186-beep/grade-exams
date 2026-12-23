'use strict';
const fs=require('node:fs'),path=require('node:path');
const {profileStore}=require('../../desktop/cloud-profiles.cjs');
const {inspectPage}=require('../../desktop/cloud-navigation.cjs');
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
  let send,busy,onMatch,timer,heartbeatTimer,refreshing=false,beating=false,revision=0;
  function current(id=store.current()){
    if(id!==store.current())throw Error('当前教师档案已切换。');
    return session(id);
  }
  function session(profileId){
    if(!sessions.has(profileId)){
      const dir=store.directory(profileId);
      fs.mkdirSync(dir,{recursive:true});
      const account=accountStore(dir,storage);
      sessions.set(profileId,{profileId,account,flag:path.join(dir,'cloud-session'),tabs:[],visible:false,seq:0,generation:0,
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
  function sync(){
    const s=current(),tab=selected(s),active=tab&&pageKey(tab.url);
    const tabs=s.tabs.map(({id,url,active})=>({id,active,title:routes[pageKey(url)]?.[0]||(allowed(url)?'题块评阅':'智慧教育云')}));
    send('cloud',{profileId:s.profileId,visible:s.visible,revision:++revision,tabs,active,login:active==='login',
      ready:s.tabs.some(t=>allowed(t.url)),visit:tab?.visit,loading:tab?.loading,error:tab?.error,canBack:tab?.canBack,canForward:tab?.canForward});
  }
  function reset(s,expired){
    s.generation++;
    if(!s.state.connected)fs.rmSync(s.flag,{force:true}); // Failed startup restore.
    publish(s,{connected:false,expired,paper:null,tasks:null,loading:false});
  }
  const landing=(s,url)=>homeUrl(url)||s.afterLogin&&centerUrl(url)&&!taskUrl(url);
  function changed({profileId,tabs,visible,seq}){
    const s=sessions.get(profileId);
    if(!s||seq<=s.seq)return;
    Object.assign(s,{tabs,visible,seq});
    const tab=selected(s);
    if(!tabs.some(t=>allowed(t.url))&&s.state.paper)publish(s,{paper:null});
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
    if(s===current()){sync();void refresh();}
  }
  const route=(key,args={},s=current())=>bridge('cloud',{...args,key,profileId:s.profileId});
  const background=p=>p.catch(e=>send('notice',e.message));
  function open(key='resume',hidden=false){
    const s=current(),tab=selected(s);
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
      if(s.visible&&args.revision===revision)return route('layout',{...args,seq:s.seq});
      return;
    }
    if(busy())return false;
    if(key==='restore'){
      const t=s.tabs.find(t=>t.id===args.id&&t.visit===args.visit);
      if(!t||t.loading||t.error||pageKey(t.url)==='login')return false;
      await route('select',{id:t.id});return true;
    }
    if(!s.visible)return;
    if(key==='link'){await hide();send('capture',s.profileId);}
    else if(Object.hasOwn(routes,key))return open(key);
    else if(['back','forward','reload','select','dismiss'].includes(key))return route(key,{id:args.id});
  }
  function documentFor(s,tab){
    const generation=s.generation;
    function check(){
      const live=s.tabs.find(t=>t.id===tab.id);
      if(current()!==s||s.generation!==generation||!live||live.visit!==tab.visit||live.url!==tab.url||live.loading||live.error||!trusted(tab.url))
        throw Error('页面已切换，请重新核对。');
    }
    async function evaluate(fn,...args){
      check();
      const result=await bridge('evalAsync',{profileId:s.profileId,id:tab.id,visit:tab.visit,url:tab.url,script:script(fn,...args),timeoutMs:90000});
      check();return result;
    }
    return {check,evaluate};
  }
  async function inspect(click){
    const s=current(),tab=selected(s);
    if(!tab||tab.loading||tab.error)throw Error('请先打开智慧教育云页面并等待加载完成。');
    return inspectPage(tab.url,click,documentFor(s,tab).evaluate);
  }
  function paper(s){
    const hits=s.tabs.filter(t=>allowed(t.url));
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
  async function readList(){
    const s=current(),tab=s.tabs.find(t=>taskUrl(t.url));
    if(!tab)throw Error('请先打开阅卷任务。');
    const rows=await documentFor(s,tab).evaluate(visibleRows);
    if(rows==='expired')reset(s,true);
    if(rows!=='empty'&&(!Array.isArray(rows)||!rows.length))throw Error('请检查登录状态与考试筛选条件。');
    const tasks=rows==='empty'?[]:rows;
    const first=!s.state.tasks;
    publish(s,{connected:true,expired:false,tasks,loading:false});
    if(first&&selected(s)?.id===tab.id&&s.visible)await hide();
    return tasks;
  }
  async function heartbeat(){
    const s=current();
    if(beating||refreshing||busy()||!s.state.connected||s.state.loading)return;
    const ready=s.tabs.filter(t=>!t.loading&&!t.error);
    if(ready.some(t=>pageKey(t.url)==='login'))return;
    const papers=ready.filter(t=>allowed(t.url)),task=ready.find(t=>taskUrl(t.url));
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
  async function refresh(){
    if(refreshing||beating||busy())return;
    refreshing=true;
    const s=current(),t=selected(s);
    try{
      if(!t||t.loading||t.error||!s.visible&&s.state.connected&&(s.state.tasks||s.state.paper))return;
      const doc=documentFor(s,t);
      if(isAccountPage(t.url)&&s.visible&&s.account.has()&&s.filled!==t.visit){
        const saved=await s.account.load().catch(e=>{
          if(s===current()&&s.visible&&selected(s)?.visit===t.visit&&s.warned!==t.visit){
            s.warned=t.visit;
            send('notice',e.message);
          }
        });
        if(saved&&s.visible&&selected(s)?.id===t.id&&s.account.has()&&await doc.evaluate(fillLogin,t.url,saved,!!s.replace)){s.filled=t.visit;s.replace=false;}
      }else if(taskUrl(t.url)&&!s.state.expired)await readList();
      else if(allowed(t.url)){
        if(s.dismissed!==t.visit&&await doc.evaluate(dismissFullscreenPrompt,t.url))s.dismissed=t.visit;
        const execute=paper(s),located=await execute('locate');
        if(located.ready&&located.binding!==s.state.paper?.binding){
          const {scope,binding,exam,question,block,maxScore,count,total}=await execute('preview');
          if(binding!==located.binding||busy())return;
          const info={scope,binding,exam,question,block,maxScore,count,total};
          publish(s,{connected:true,expired:false,paper:info});
          onMatch(s.profileId,info);
          if(s.visible)await hide();
        }
      }
    }catch{/* SPA may still be loading. */}finally{refreshing=false;}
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
    async navigate({action,match,contextMatch=''}){
      if(action!=='clickText'||busy()||!current().visible)throw Error('请先打开空闲的阅卷任务或题块列表。');
      return inspect({match,contextMatch});
    },
    page(op,arg,id){
      if(!['preview','locate','peerStats'].includes(op))throw Error('请先锁定阅卷页。');
      return paper(current(id))(op,arg);
    },
    async pick(index,calm){
      const s=current(),title=s.state.tasks?.[index]?.[0];
      if(!title||busy())throw Error('请重新选择考试。');
      const tab=s.tabs.find(t=>taskUrl(t.url));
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
      for(const s of sessions.values())clearTimeout(s.redirect);
      return background(route('close'));
    }
  };
}
module.exports={createCloud};
