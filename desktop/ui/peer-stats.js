'use strict';
// Both pages share one snapshot and one cooldown per job and block attribute.
// Expanding the exam or changing the grouping never touches the platform.
const peerPanel=(()=>{
  const cooldowns=new Map();
  let jobId,view='',pending='',timer;
  const mode=['','单评','双评','仲裁','疑难卷'];
  const allocation=['','效率优先','平均分配','定量分配'];
  const score=v=>Number.isFinite(v)?v.toFixed(2):'—';
  const diff=v=>!Number.isFinite(v)?'—':Math.abs(v)<.005?'0.00':(v>0?'+':'')+score(v);
  const counts=b=>(Number.isFinite(b.completedCount)?b.completedCount:'—')+' / '+(Number.isFinite(b.totalCount)?b.totalCount:'—');
  const percent=b=>b.totalCount&&b.completedCount!==null?pct(b.completedCount,b.totalCount)+'%':'—';
  const title=b=>(b.blockName||b.nickName||'题块 '+b.blockNum)+' · '+mode[b.type];
  const name=t=>enc(t.teacherName)+(t.isMe?' '+chip('我','good'):'');
  const meter=b=>`<div class="peer-meter"><progress max="100" value="${pct(b.completedCount,b.totalCount)}" aria-label="已阅进度"></progress>${percent(b)}</div>`;
  function teachers(b,s){
    if(!b.teachers.length)return '<p class="hint">平台暂无教师明细。</p>';
    return table(['教师','进度','已阅 / 分配','平均分','与全组相差'],b.teachers.map(t=>[
      name(t),meter(t),counts(t),score(t.avgScore),diff(t.avgScore===null||s.groupAvg===null?null:t.avgScore-s.groupAvg)
    ]),'peer-table');
  }
  function byTeacher(p){
    const groups=new Map();
    for(const b of p.blocks)for(const t of b.teachers){
      if(!groups.has(t.teacherName))groups.set(t.teacherName,[]);
      groups.get(t.teacherName).push({b,t});
    }
    if(!groups.size)return '<p class="hint">平台暂无教师明细。</p>';
    return '<p class="hint">按姓名汇总，同名教师会合并显示。未查询的均分显示为 —。</p>'+
      table(['教师','负责题块','进度','已阅 / 分配','平均分'],[...groups.values()].flatMap(list=>list.map(({b,t},i)=>[
        i===0?name(t):t.isMe?chip('我','good'):'',enc(title(b)),meter(t),counts(t),score(t.avgScore)
      ])),'peer-table peer-roster');
  }
  function key(i){
    const p=d().peerStats;
    const attr=p?.blocks[i==='refresh'?p.currentIndex:i]?.markingBlockAttrId;
    return JSON.stringify([d().id,String(attr??'')]);
  }
  function buttonState(i){
    const main=i==='refresh',k=key(i);
    const seconds=Math.ceil(((cooldowns.get(k)||0)-Date.now())/1000);
    const text=seconds>0?seconds+' 秒后可刷新':k===pending?'正在同步…':main?'刷新同组进度与均分':'查看均分';
    return {text,disabled:!!d().readOnly||busy()||!!pending||seconds>0};
  }
  function button(i){
    const {text,disabled}=buttonState(i);
    return btn('peer:'+i,text,i==='refresh'?'refresh-cw':'','small peer-refresh',disabled);
  }
  function tick(){
    clearTimeout(timer);
    for(const [k,until] of cooldowns)if(until<=Date.now())cooldowns.delete(k);
    for(const el of stage.querySelectorAll('.peer-refresh')){
      const {text,disabled}=buttonState(el.dataset.cmd.split(':')[1]);
      if(el.lastChild.textContent!==text)el.lastChild.textContent=text;
      el.disabled=disabled;
    }
    if(cooldowns.size)timer=setTimeout(tick,250);
  }
  function byBlock(p){
    return p.blocks.map((b,i)=>{
      const s=p.summaries[i],current=i===p.currentIndex;
      const average=s.fetchedAt?'参考均分 '+score(s.groupAvg)+' · 有效 '+s.sampleCount+' 人':current?'暂无均分统计':'均分尚未查询';
      return `<section class="peer-block">
        <div class="spread"><h3>${enc(title(b))} ${current?chip('当前题块','good'):''}</h3>
          ${actions('<small>'+enc(allocation[b.distributeWay])+'</small>',current?'':button(i))}</div>
        <div class="peer-block-meta">${meter(b)}<span>已阅 ${counts(b)}</span><span>${enc(average)}</span>
          ${s.fetchedAt?'<small>均分同步于 '+fmt(s.fetchedAt)+'</small>':''}</div>
        ${teachers(b,s)}</section>`;
    }).join('');
  }
  function exam(p){
    const toggle=`<button class="quiet small peer-toggle" aria-expanded="${!!view}" data-cmd="peer:toggle">整场考试监控 · 按题块 / 按老师 ${I('chevron-down')}</button>`;
    const tabs=`<div class="tabs">${btn('peer:blocks','按题块查看','',view==='blocks'?'chosen':'')}${btn('peer:teachers','按老师查看','',view==='teachers'?'chosen':'')}</div>`;
    return '<div class="spread peer-exam">'+toggle+(view?tabs:'')+'</div>'+
      (view==='blocks'?byBlock(p):view==='teachers'?byTeacher(p):'');
  }
  function current(p){
    const b=p.blocks[p.currentIndex],s=p.summaries[p.currentIndex];
    const metric=(label,value,detail)=>`<div><small>${enc(label)}</small><strong>${enc(value)}</strong><small>${enc(detail)}</small></div>`;
    return `<div class="peer-overview">
      ${metric('全组总进度',counts(b)+' · '+percent(b),title(b))}
      ${metric('全组参考均分',score(s.groupAvg),'按已阅份数加权 · 有效 '+s.sampleCount+' 人')}
      ${metric('我的均分',score(s.myAvg),'与全组相差 '+diff(s.delta))}
      ${metric('上次同步',fmt(p.fetchedAt),'进度和均分仅供参考')}
      </div>`+
      (Math.abs(s.delta)>=.8?'<p class="peer-note">与全组参考均分相差 '+score(Math.abs(s.delta))+' 分。建议抽看临界分答卷，留意给分尺度。</p>':'')+
      teachers(b,s)+exam(p);
  }
  function html(){
    if(!online())return '';
    if(jobId!==d().id){jobId=d().id;view='';}
    const p=d().peerStats;
    return '<div id="peerPanel">'+panel('同组教师进度与均分',
      (busy()?'<p class="sub">任务运行中，仅可查看已同步的数据。</p>':'')+
      (p?current(p):'<p class="sub">还没有同组统计。进入本题阅卷页后刷新，即可查看全组进度和本人均分差异。</p>'),
      button('refresh'),'peer-card')+'</div>';
  }
  function redraw(){
    const card=$('#peerPanel');
    if(!card)return;
    const scrolls=[...card.querySelectorAll('.peer-table')].map(el=>el.scrollTop);
    card.outerHTML=html();
    stage.querySelectorAll('.peer-table').forEach((el,i)=>{el.scrollTop=scrolls[i]||0;});
  }
  async function action(arg){
    if(!online())return;
    if(['toggle','blocks','teachers'].includes(arg)){
      view=arg==='toggle'?(view?'':'blocks'):arg;
      redraw();
      stage.querySelector('[data-cmd="peer:'+arg+'"]')?.focus({preventScroll:true});
      return;
    }
    if(pending||busy())return;
    const id=d().id,k=key(arg),b=arg!=='refresh'&&d().peerStats?.blocks[arg];
    if((cooldowns.get(k)||0)>Date.now())return;
    if(!d().binding||state.cloud?.paper?.binding!==d().binding)return toast('请先进入本题阅卷页，再刷新同组进度。');
    pending=k;
    cooldowns.set(k,Date.now()+5000);
    tick();
    try{
      const r=await use('peerStats',b?{blockAttrId:b.markingBlockAttrId,markingType:b.type}:{});
      if(r.cooldownUntil)cooldowns.set(k,r.cooldownUntil);
      if(d()?.id!==id)return;
      if(r.peerStats){
        d().peerStats=r.peerStats;
        if(r.cooldownUntil)cooldowns.set(key(arg),r.cooldownUntil);
        redraw();
      }
      if(r.message)toast(r.message);
    }finally{pending='';tick();}
  }
  return {html,action};
})();
