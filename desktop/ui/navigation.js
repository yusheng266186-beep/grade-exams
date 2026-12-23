'use strict';
// A visit only stores identifiers, filters and viewport positions. Re-open the
// current version of a job, never a stale copy of marks or a previous login.
const deskNav=(()=>{
  const past=[],future=[],names=()=>Object.fromEntries(pages.map(([key,name])=>[key,name]));
  let moving=false;
  const cloudOpen=()=>!$('#embedded').hidden;
  function visit(){
    const {page,taskQuery,undone,tab,filter,queue,range,exact,level,unread}=state;
    const panel=integratedCloud.bookmark();
    return {page,panel,id:d()?.id,taskQuery,undone,tab,filter,queue,range,exact,level,unread,scroll:viewMotion.savePosition()};
  }
  function remember(entry){
    if(!stage.childElementCount)return;
    past.push(entry||visit());if(past.length>36)past.shift();
    future.length=0;
  }
  function clear(){past.length=future.length=0;}
  function remove(id){
    for(const stack of [past,future])for(let i=stack.length-1;i>=0;i--)if(stack[i].id===id)stack.splice(i,1);
  }
  const label=page=>names()[page]||'我的阅卷';
  function toolbar(){
    const prev=past.at(-1),next=future.at(-1);
    const disabled=to=>!to||busy()&&(!!to.panel||to.id!==d()?.id);
    const name=to=>{
      if(to.panel)return to.panel.title;
      if(to.page===state.page&&to.id&&to.id!==d()?.id){
        const job=env.list.find(x=>x.id===to.id);
        return job?(job.question?'第 '+job.question+' 题 · ':'')+job.exam:'上一份作业';
      }
      return label(to.page);
    };
    const button=(cmd,to,dir)=>btn(cmd,'',dir==='返回'?'arrow-left':'arrow-right','icon quiet small',disabled(to),to?dir+'到'+name(to):'没有可'+dir+'的页面');
    return `<nav class="trail" aria-label="浏览记录">${button('back',prev,'返回')}${button('forward',next,'前进')}
      <div class="crumbs">${prev?`<button class="quiet small" data-cmd="back" data-tip="返回${enc(name(prev))}" ${disabled(prev)?'disabled':''}>${enc(name(prev))}</button>${I('chevron-right')}`:''}<strong>${label(state.page)}</strong></div></nav>`;
  }
  function needJob(page){
    if(page==='home'||d())return false;
    const choices=env.list.slice(0,5).map(x=>`<button class="job" data-cmd="resumeJob:${x.id}:${page}">
      <span class="grow"><span class="label ellipsis">${enc(x.exam)} · 第 ${enc(x.question||'—')} 题</span><small>已阅 ${x.count} / ${x.total??'—'} 份</small></span>${I('chevron-right')}</button>`).join('');
    dialog(label(page),tip('先选一道题','每道题都有自己的细则、批阅进度和成绩。'+(choices?'可以直接接着上次的题。':'从智慧教育云选考试，打开需要评阅的题。'))+
      (choices?sm+'<div class="joblist">'+choices+'</div>':''),btn('close','返回'+label(state.page),'arrow-left','quiet')+btn('jobs:'+page,'作业夹','folder-clock')+
      btn('cloud:tasks',state.cloud?.connected?'选择考试':'登录智慧教育云','cloud','primary'));
    return true;
  }
  async function hideCloud(){
    if(cloudOpen())await window.portalRoute('work');
  }
  async function move(forward=false){
    if(moving)return;
    if(cloudOpen()&&!forward)return hideCloud();
    const from=forward?future:past,to=forward?past:future;
    const entry=from.at(-1);if(!entry)return;
    if(busy()&&(entry.panel||entry.id!==d()?.id))return toast('批阅中，请等待本次结束后再换题。');
    const request=++navigationId;
    moving=true;
    try{
      await save();
      let snapshot=d();
      if(entry.id&&(entry.id!==d()?.id||entry.page==='records'&&currentTask()))snapshot=await call('get',{id:entry.id});
      if(entry.page==='home')env.list=await call('list');
      if(request!==navigationId)return;
      close();
      const origin=visit();
      if(cloudOpen())await hideCloud();
      if(request!==navigationId)return;
      // A live platform pane sits above its originating page. Returning from
      // the pane already exposes that page, so don't duplicate it in history.
      if(!forward||!entry.panel)to.push(origin);
      from.pop();
      const {page,taskQuery,undone,tab,filter,queue,range,exact,level,unread,scroll}=entry;
      if(snapshot?.id!==d()?.id){state.logs=[];state.hist=null;changeId++;}
      Object.assign(state,{page,d:snapshot,taskQuery,undone,tab,filter,queue,range,exact,level,unread});
      render(true,forward?1:-1);viewMotion.restorePosition(scroll);
      if(entry.panel&&!await window.portalRoute('restore',entry.panel)){
        toast('刚才的平台页面已经关闭或刷新，已回到打开它的位置。');
      }
    }finally{moving=false;}
  }
  function handleBack(forward=false){
    if($('#writingDesk').open)return true;
    if(modal.open){if(!forward)close();return true;}
    if(!forward&&!moving&&!cloudOpen()&&!past.length&&env?.platform==='android'){
      if(state.page==='home')return false;
      past.push({...visit(),page:'home',scroll:null});
    }
    move(forward).catch(err=>toast(err.message));
    return true;
  }
  document.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.isComposing||e.shiftKey||e.ctrlKey||cloudOpen())return;
    const back=e.metaKey&&e.key==='['||e.altKey&&e.key==='ArrowLeft';
    const next=e.metaKey&&e.key===']'||e.altKey&&e.key==='ArrowRight';
    if(!back&&!next||e.target.closest?.('input,textarea,select,[contenteditable]'))return;
    e.preventDefault();handleBack(next);
  });
  return {visit,remember,toolbar,label,move,handleBack,hideCloud,cloudOpen,needJob,clear,remove};
})();
