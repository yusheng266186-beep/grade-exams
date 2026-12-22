'use strict';
// Keep ordinary wheel, touch and momentum scrolling on Chromium's compositor.
// Only explicit navigation commands and gestures on the original image need JS.
const viewMotion=(()=>{
  // Keep one interruptible transition per surface. Never wait for a tween
  // before changing a score, focus, tab selection, or navigation history.
  const active=new Map(),reduced=matchMedia('(prefers-reduced-motion: reduce)');
  function stop(){
    for(const animation of active.values())animation.cancel();
    active.clear();
  }
  reduced.addEventListener('change',()=>{if(reduced.matches)stop();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
  function cancel(el){
    active.get(el)?.cancel();
    active.delete(el);
  }
  function move(el,from,to,duration=180,options={}){
    if(!el||!el.isConnected||calm()||document.hidden)return;
    active.get(el)?.cancel();
    const a=el.animate([from,to],{duration,easing:'cubic-bezier(.18,.78,.2,1)',...options});
    active.set(el,a);
    a.oncancel=a.onfinish=()=>{if(active.get(el)===a)active.delete(el);};
  }
  function arrive(el,dir=0){
    const page=el===stage;
    const offset=dir?dir*(page?12:7)+'px 0':'0 5px';
    move(el,{opacity:page ? .65 : .74,translate:offset},{opacity:1,translate:'0 0'},page?238:184);
  }
  function feedback(el,dir=1){
    if(active.has(el))return;
    move(el,{opacity:.68,translate:'0 '+dir*3+'px'},{opacity:1,translate:'0 0'},154);
  }
  function text(el,value){
    if(el.textContent===value)return;
    const changed=!!el.textContent;
    el.textContent=value;
    if(changed)feedback(el);
  }
  // A small selection indicator travels while the labels stay clickable.
  function select(group,next){
    const old=group.querySelector('.chosen');
    if(old===next)return;
    const x=old&&next&&!calm()?old.offsetLeft-next.offsetLeft:0;
    old?.classList.remove('chosen');old?.setAttribute('aria-pressed','false');
    next?.classList.add('chosen');next?.setAttribute('aria-pressed','true');
    if(x)move(next,{translate:x+'px 0',opacity:.38},{translate:'0 0',opacity:1},210,{pseudoElement:'::after'});
  }
  function replace(el,content,dir=0){
    el.innerHTML=content;
    // One short cue per burst. Do not repeatedly fade a list while typing.
    if(!active.has(el))arrive(el,dir);
  }
  const nested=['.criteria-list','#live','.desk-grid .joblist','.table-wrap.compact','.tabs','.distribute','#recordsChart .choices','#recordTable .choices','.blind-start .actions','#recordActions .actions'];
  function savePosition(){
    const panes=new Map();
    for(const selector of nested){
      const el=stage.querySelector(selector);
      if(!el)continue;
      const tail=el.id==='live'&&el.scrollHeight-el.clientHeight-el.scrollTop<25;
      panes.set(selector,{top:el.scrollTop,left:el.scrollLeft,tail});
    }
    return {inside:stage.scrollTop,y:window.scrollY,panes};
  }
  function restorePosition(saved){
    for(const selector of nested){
      const el=stage.querySelector(selector);
      if(!el)continue;
      const old=saved?.panes.get(selector);
      if(el.id==='live'&&(!old||old.tail))el.scrollTop=el.scrollHeight;
      else if(old)el.scrollTo(old.left,old.top);
    }
    stage.scrollTop=saved?.inside||0;
    window.scrollTo(0,saved?.y||0);
  }
  function jump(where){
    const page=dock.hidden?document.scrollingElement:stage;
    const end=where==='end';
    const target=end?$('.to-top'):$('#search');
    target?.focus({preventScroll:true});
    page.scrollTo({top:end?page.scrollHeight:0,behavior:calm()?'instant':'smooth'});
  }

  // Handle paging from the toolbar or empty space, but never take a text
  // editor's caret keys or let a modal page the document behind it.
  document.addEventListener('keydown',e=>{
    const keys=['Home','End','PageDown','PageUp'];
    if(e.defaultPrevented||e.isComposing||e.altKey||e.shiftKey||e.ctrlKey||e.metaKey||
      !keys.includes(e.key)||!$('#embedded').hidden||$('#writingDesk').open)return;
    if(e.target.isContentEditable||e.target.closest?.('input,textarea,select,[role="textbox"],#term'))return;
    let pane;
    if(modal.open){
      pane=e.target.closest?.('#sheetNotes,.paper-view,.guide-wrap aside')||
        modal.querySelector('#sheetImage,.guide-wrap section,.dialog-main');
    }else{
      pane=e.target.closest?.('.criteria-list,#live,.table-wrap.compact,.desk-grid .joblist')||
        (dock.hidden?document.scrollingElement:stage);
    }
    if(!pane)return;
    const next=pane.scrollTop+(e.key==='PageDown'?1:-1)*Math.max(32,pane.clientHeight-64);
    const top=e.key==='Home'?0:e.key==='End'?pane.scrollHeight:next;
    // At a nested pane's edge let Chromium continue with the parent.
    if(pane.scrollHeight<=pane.clientHeight||
      (top<=0&&pane.scrollTop<=0)||(top>=pane.scrollHeight-pane.clientHeight&&
       pane.scrollTop+pane.clientHeight>=pane.scrollHeight-1))return;
    e.preventDefault();
    pane.scrollTo({top,behavior:calm()||e.repeat?'instant':'smooth'});
  });

  const zoomBar=()=>actions(
    btn('shrink','','zoom-out','small',false,'缩小'),
    btn('fit','100%','','small zoom-reset',false,'恢复适宽 · 双击原图放大或还原，拖动查看'),
    btn('grow','','zoom-in','small',false,'放大'));
  function syncZoom(){
    const b=modal.querySelector('[data-cmd="fit"]');
    if(!b)return;
    b.textContent=zoom+'%';
    b.setAttribute('aria-label','当前 '+zoom+'%，恢复适宽');
    modal.querySelector('[data-cmd="grow"]').disabled=zoom>=350;
    modal.querySelector('[data-cmd="shrink"]').disabled=zoom<=55;
  }
  function magnify(value,event){
    const pane=modal.querySelector('.paper-view:not(.ref-preview)');
    if(!pane)return;
    const next=Math.min(350,Math.max(55,Math.round(value)));
    if(next===zoom)return;
    const images=Array.from(pane.querySelectorAll('img'));
    // A wheel gesture owns the image directly. A discrete zoom uses the
    // new scroll position immediately, animating just the painted pixels.
    for(const img of images)cancel(img);
    const bounds=pane.getBoundingClientRect();
    const x=event?event.clientX-bounds.left-pane.clientLeft:pane.clientWidth/2;
    const y=event?event.clientY-bounds.top-pane.clientTop:pane.clientHeight/2;
    const mid=event?.clientY??(y+bounds.top+pane.clientTop);
    const anchor=images.find(i=>i.getBoundingClientRect().bottom>=mid)||images.at(-1);
    const before=anchor?.getBoundingClientRect();
    const start=event?.type==='wheel'||event?.type==='pinch'||calm()?null:images.map(img=>img.getBoundingClientRect());
    zoom=next;
    for(const img of images)img.style.width=zoom+'%';
    if(before?.height&&before.width){
      const after=anchor.getBoundingClientRect();
      const px=bounds.left+pane.clientLeft+x,py=bounds.top+pane.clientTop+y;
      pane.scrollBy(after.left-px+(px-before.left)*after.width/before.width,
                    after.top-py+(py-before.top)*after.height/before.height);
    }
    if(start){
      const end=images.map(img=>img.getBoundingClientRect());
      for(const [i,img] of images.entries()){
        const a=start[i],b=end[i];
        if(!a.width||!b.width||b.bottom<bounds.top||b.top>bounds.bottom)continue;
        const from='translate('+(a.x-b.x)+'px,'+(a.y-b.y)+'px) scale('+a.width/b.width+')';
        move(img,{transform:from},{transform:'none'},175);
      }
    }
    syncZoom();
  }
  const dialog=document.getElementById('modal');
  const imageAt=e=>e.target.closest?.('.paper-view:not(.ref-preview) img');
  dialog.addEventListener('dblclick',e=>{
    if(e.sourceCapabilities?.firesTouchEvents||e.button!==0||!imageAt(e))return;
    e.preventDefault();magnify(zoom===100?175:100,e);
  });
  // Scope the cancelable listener to the image itself while its dialog is open.
  function enableZoom(){
    const pane=dialog.querySelector('.paper-view:not(.ref-preview)');
    if(!pane)return;
    const touches=new Map();
    let origin,tap,lastTap;
    const near=(point,e,limit)=>Math.hypot(point.x-e.clientX,point.y-e.clientY)<=limit;
    function finish(e){
      if(!touches.delete(e.pointerId))return;
      begin();
      const start=tap;
      tap=null;
      if(e.type!=='pointerup'||!start||e.timeStamp-start.time>270||!near(start,e,10)){
        lastTap=null;
        return;
      }
      if(lastTap?.img===start.img&&e.timeStamp-lastTap.time<=320&&near(lastTap,e,30)){
        lastTap=null;
        magnify(zoom===100?220:100,e);
      }else lastTap={...start,time:e.timeStamp};
    }
    function gesture(){
      const [a,b=a]=touches.values();
      return {type:'pinch',clientX:(a.x+b.x)/2,clientY:(a.y+b.y)/2,distance:Math.hypot(a.x-b.x,a.y-b.y)};
    }
    function begin(){
      origin=touches.size?{...gesture(),zoom}:null;
    }
    pane.addEventListener('pointerdown',e=>{
      if(e.pointerType!=='touch')return;
      pane.querySelectorAll('img').forEach(cancel);
      const img=e.target&&imageAt(e);
      tap=!touches.size&&img?{img,x:e.clientX,y:e.clientY,time:e.timeStamp}:null;
      if(!tap)lastTap=null;
      touches.set(e.pointerId,{x:e.clientX,y:e.clientY});
      pane.setPointerCapture(e.pointerId);
      begin();
    });
    pane.addEventListener('pointermove',e=>{
      if(!touches.has(e.pointerId))return;
      if(tap&&!near(tap,e,10))tap=lastTap=null;
      const previous=gesture();
      touches.set(e.pointerId,{x:e.clientX,y:e.clientY});
      const next=gesture();
      if(origin.distance)magnify(origin.zoom*next.distance/origin.distance,previous);
      pane.scrollBy(previous.clientX-next.clientX,previous.clientY-next.clientY);
    });
    for(const type of ['pointerup','pointercancel','lostpointercapture']){
      pane.addEventListener(type,finish);
    }
    pane.addEventListener('wheel',e=>{
      if(!e.ctrlKey||!e.cancelable||!e.deltaY)return;
      e.preventDefault();
      const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?pane.clientHeight:1);
      magnify(zoom*Math.exp(-Math.max(-70,Math.min(70,dy))*.004),e);
    },{passive:false});
  }
  let drag;
  dialog.addEventListener('pointerdown',e=>{
    const img=imageAt(e);
    if(!img||!e.isPrimary||e.pointerType==='touch'||e.button!==0||e.ctrlKey)return;
    const pane=img.closest('.paper-view');
    pane.querySelectorAll('img').forEach(cancel);
    pane.focus({preventScroll:true});
    drag={pane,id:e.pointerId,x:e.clientX,y:e.clientY,left:pane.scrollLeft,top:pane.scrollTop};
    img.setPointerCapture(e.pointerId);
  });
  dialog.addEventListener('pointermove',e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const {x,y,left,top,pane}=drag;
    if(!pane.classList.contains('is-panning')&&Math.hypot(e.clientX-x,e.clientY-y)<3)return;
    pane.classList.add('is-panning');
    pane.scrollTo(left+x-e.clientX,top+y-e.clientY);
  });
  function release(e){
    if(!drag||(e.pointerId!=null&&e.pointerId!==drag.id))return;
    drag.pane.classList.remove('is-panning');drag=null;
  }
  for(const event of ['pointerup','pointercancel','lostpointercapture','close'])dialog.addEventListener(event,release);
  window.addEventListener('blur',release);
  return {stop,arrive,feedback,text,select,replace,move,jump,savePosition,restorePosition,zoomBar,syncZoom,magnify,enableZoom};
})();
