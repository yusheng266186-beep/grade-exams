'use strict';
const $=s=>document.querySelector(s);
const stage=$('#stage'),bar=$('#bar'),dock=$('#dock'),modal=$('#modal');
const enc=x=>String(x??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
const I=id=>icons[id]||'';
function blocked(cmd){
  if(!d()||state.page==='home')return false;
  if(d().readOnly)return /^(run:|rules$|auditRules$|history$|checkScore$)/.test(cmd);
  if(!d().needsVerification&&!d().pendingCount&&!d().teacherPending)return false;
  return /^run:/.test(cmd)&&!['run:verify','run:void'].includes(cmd)&&!(d().revision&&['run:revision','run:recalculate'].includes(cmd));
}
const supports=key=>env?.capabilities?.[key]!==false;
const services=()=>['doubao','codebuddy'].filter(k=>env.components[k]!==false);
function serviceOptions(){
  const options=services().map(k=>[k,names[k]]);
  if(options.length!==1)options.unshift(['','选择服务']);
  return options;
}
const recommendation=p=>services().includes(p?.recommendation?.engine)?p.recommendation:null;
const btn=(cmd,label,icon='',cls='',off=false,title='')=>
  (cmd.startsWith('folder:')&&!supports('folder')||cmd==='directory'&&!supports('directory'))?'':`<button data-cmd="${enc(cmd)}" class="${cls}" ${off||blocked(cmd)?'disabled':''} ${title?'data-tip="'+enc(title)+'" aria-label="'+enc(title)+'"':''}>${I(icon)}${enc(label)}</button>`;
const chip=(v,style='')=>`<span class="chip ${style}">${enc(v)}</span>`;
const actions=(...xs)=>'<div class="actions">'+xs.join('')+'</div>';
const pair=(name,v)=>`<div class="pair"><span>${enc(name)}</span><b>${enc(v)}</b></div>`;
const blank=(icon,title,desc,act='')=>`<div class="blank">${I(icon)}<h3>${enc(title)}</h3><p>${enc(desc)}</p>${act}</div>`;
const line='<div class="line"></div>',gap='<div class="gap"></div>',sm='<div class="gap-sm"></div>';
const panel=(title,body,tool='',cls='')=>`<section class="panel ${cls}">${title?`<div class="titleline"><h2>${enc(title)}</h2>${tool}</div>`:''}${body}</section>`;
const head=(cap,title,desc,tools='')=>`<div class="head"><div><div class="overline">${enc(cap)}</div><h1>${enc(title)}</h1><p class="sub">${enc(desc)}</p></div>${tools}</div>`;
const stat=(name,note,sub='',t='')=>`<div class="stat"><label>${enc(name)}</label><strong>${enc(note)}<small>${enc(t)}</small></strong><small>${enc(sub)}</small></div>`;
const tip=(title,txt)=>`<div class="inset"><h3>${enc(title)}</h3><p>${enc(txt)}</p></div>`;
const table=(headers,rows,cls='',labels=[])=>`<div class="table-wrap ${cls}"><table><thead><tr>${headers.map(x=>'<th>'+enc(x)+'</th>').join('')}</tr></thead><tbody>${rows.map(r=>'<tr>'+r.map((x,i)=>(labels[i]?'<td data-label="'+enc(labels[i])+'">':'<td>')+x+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`;
const pages=[['home','我的阅卷','clipboard-list'],['source','题目与进度','layers-3'],['rubric','评分细则','file-pen-line'],['run','批阅工作台','scan-line'],['records','成绩与复核','clipboard-check']];
const modes={trial:'试评',once:'正式一批',full:'连续批阅',audit:'抽查',teacher:'老师定分',revision:'按新标准重评',recalculate:'重算成绩',verify:'核对提交',void:'处理未提交记录',calibrate:'导出样卷',check:'测试识图',probe:'测试并发'};
const names={local:'本地答卷',istudyway:'智慧教育云',demo:'体验样卷',doubao:'豆包 CLI',codebuddy:'CodeBuddy CLI',sample:'离线演示'};
const state={page:'home',d:null,active:null,activeId:null,activity:null,dirty:false,logs:[],tab:'formal',hist:null,filter:'',queue:'complete'};
let env,toastTimer,term,dialogCleanup,filesView=[],rowsView=[],changeId=0,saveTimer,writing=Promise.resolve(),zoom=100;
const d=()=>state.d, J=()=>d().job,C=()=>d().settings;
const sample=()=>d()?.kind==='demo',online=()=>d()?.kind==='istudyway',busy=()=>!!state.active;
const currentTask=()=>busy()&&state.activeId===d()?.id;
function setActive({id,mode,activity=null,logs=[]}){
  state.pausing=false;
  state.active=mode;state.activeId=id;state.activity=activity;state.logs=logs;
}
const calm=()=>matchMedia('(prefers-reduced-motion: reduce)').matches||document.body.classList.contains('calm');
const fmt=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
async function call(op,body={}){
  const r=await desk.call(op,body);if(r.error)throw Error(r.error);return r.value;
}
const use=(op,b={})=>call(op,{id:d()?.id,...b});
function dismissToast(){
  clearTimeout(toastTimer);
  const e=$('#toast');e.hidden=true;
  if(e.parentElement!==document.body)document.body.append(e);
}
function toast(text){
  const e=$('#toast');e.textContent=text;e.hidden=false;
  if(modal.open)modal.appendChild(e);else document.body.appendChild(e);
  clearTimeout(toastTimer);
  toastTimer=setTimeout(dismissToast,Math.min(9000,Math.max(3000,Array.from(String(text)).length*135)));
}
function close(){
  if(modal.contains($('#toast')))dismissToast();
  if(modal.open)modal.close();
  if(dialogCleanup){const fn=dialogCleanup;dialogCleanup=null;fn();}
}
function typeset(root){
  if(!root||!window.renderMathInElement)return;
  // Only the read-only views are typeset. Keep editable and saved source unchanged.
  window.renderMathInElement(root,{
    delimiters:[{left:'\\(',right:'\\)',display:false},{left:'\\[',right:'\\]',display:true},
      {left:'$$',right:'$$',display:true},{left:'$',right:'$',display:false}],
    trust:false,maxSize:10,maxExpand:300,strict:'error',throwOnError:true,errorCallback:()=>{}
  });
}
function showDialog(element){
  // On mobile, start at the heading without opening the keyboard. Tab reaches the first control.
  if(matchMedia('(max-width: 820px)').matches){
    const header=element.querySelector('.dialog-head');
    header.tabIndex=-1;
    header.autofocus=true;
  }
  element.showModal();
}
function dialog(title,html,foot='',cls='',cleanup){
  close();modal.className=cls;
  modal.innerHTML=`<div class="dialog-head"><h2 id="dialogTitle">${enc(title)}</h2>${btn('close','','x','icon quiet',false,'关闭')}</div><div class="dialog-main">${html}</div>${foot?'<div class="dialog-foot">'+foot+'</div>':''}`;
  dialogCleanup=cleanup;showDialog(modal);modal.querySelector('.dialog-main').scrollTop=0;
  viewMotion.enableZoom();
}
modal.addEventListener('cancel',e=>{e.preventDefault();close()});
modal.onclick=e=>{if(e.target===modal){const r=modal.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();}};
function saveStatus(text,status){
  const badge=$('#saved');
  if(!badge)return;
  badge.dataset.status=status;badge.textContent=text;
}
function dirty(){
  state.dirty=true;changeId++;
  clearTimeout(saveTimer);saveTimer=setTimeout(()=>save().catch(e=>toast(teacherText.problem(e.message))),700);
  saveStatus('正在保存…','pending');
}
async function save(final=false,withService=false){
  clearTimeout(saveTimer);
  if(!d()||d().readOnly||sample()||busy()||!state.dirty&&!final&&!(withService&&d().defaultService))return writing;
  const version=changeId,id=d().id;
  const payload=structuredClone({id,job:J(),settings:C(),final});
  const next=writing.then(()=>call('save',payload));
  writing=next.catch(()=>{});
  let data;
  try{data=await next;}
  catch(err){
    if(d()?.id===id&&version===changeId)saveStatus(final?'请核对细则':'暂未保存','error');
    throw err;
  }
  if(d()?.id===id&&version===changeId){
    state.dirty=false;delete d().defaultService;
    if(final)state.d=data;
    else if(data.pilot?.canResume!==d().pilot?.canResume){
      state.d.pilot=data.pilot;
      updatePlan();
    }
    saveStatus(final?'细则已检查':'草稿已保存','saved');
  }
}
function get(prop){return prop.split('.').reduce((a,k)=>a?.[k],d())}
function set(prop,value){const p=prop.split('.'),last=p.pop();p.reduce((a,k)=>a[k],d())[last]=value;dirty();}
function field(name,prop,kind='text',hint='',lock=false,extra=''){
  const v=get(prop)??'',attrs=`data-bind="${prop}" ${lock||sample()||busy()?'disabled':''} ${extra}`;
  let control;
  if(Array.isArray(kind))control=`<select ${attrs}>${kind.map(x=>{const [val,t]=Array.isArray(x)?x:[x,x];return `<option value="${enc(val)}" ${String(val)===String(v)?'selected':''}>${enc(t)}</option>`}).join('')}</select>`;
  else if(kind==='area')return controls.prose(name,prop,v,hint,attrs);
  else control=`<input type="${kind}" ${attrs} value="${enc(v)}" placeholder="${enc(hint)}">`;
  if(kind==='number')return controls.quantity(name,prop,control,lock||sample()||busy());
  return `<label class="field"><span>${enc(name)}${lock||sample()||busy()?I('lock-keyhole'):''}</span>${control}</label>`;
}
const windowTools=()=>btn('portal:exitFullscreen','退出全屏','minimize-2','small quiet exit-fullscreen',false,'退出全屏（Esc）')+
  `<button class="quiet small task-shortcut" data-cmd="activeTask" data-tip="查看正在运行的作业" hidden>
    <span></span><span class="progress" aria-hidden="true"><i></i></span></button>`;
function renderBar(){
  const current=d()&&state.page!=='home';
  const topic=current?(J().exam||'未命名作业')+(J().question?' · 第 '+J().question+' 题':''):'';
  bar.innerHTML=`<button class="brand" data-cmd="home" aria-label="自动阅卷首页"><img src="assets/mark.svg" alt=""><span>自动阅卷<small>AUTO GRADING</small></span></button>
    ${deskNav.toolbar()}${current?`<button class="location quiet" data-cmd="jobs:${state.page}" data-tip="${enc(topic)} · 切换作业" aria-label="切换作业，当前为${enc(topic)}" ${busy()?'disabled':''}><span class="ellipsis">${enc(topic)}</span>${I('chevron-down')}</button>`:''}
    <div class="bar-tools">${teacherUI.button()}${windowTools()}
    <button data-cmd="assistant" class="assist-launch" aria-label="AI 阅卷大脑" data-tip="AI 阅卷大脑 · ${env.platform==='darwin'?'⌘':'Ctrl'} K"><svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M18 13v2a3 3 0 0 1-3 3H9l-6 4V7a3 3 0 0 1 3-3h5M8 10h3m-3 4h5M18 1c0 4 1 5 5 5-4 0-5 1-5 5 0-4-1-5-5-5 4 0 5-1 5-5Z"/></svg><span>AI 阅卷大脑</span></button>${btn('jobs','作业夹','folder-clock') }${btn('settings','账号与设置','sliders-horizontal')}
    </div>`;
  updateShortcut();
}
function renderDock(){
  if(!dock.innerHTML)dock.innerHTML='<div id="indicator"></div>'+pages.map(([k,l,i])=>btn('go:'+k,l,i)).join('');
  dock.hidden=false;
  const idx=pages.findIndex(([k])=>k===(deskNav.cloudOpen()?'home':state.page));
  dock.querySelectorAll('button').forEach((b,i)=>i===idx?b.setAttribute('aria-current','page'):b.removeAttribute('aria-current'));
  const mark=$('#indicator'),current=dock.querySelector('[aria-current]');
  if(current){
    mark.style.width=current.offsetWidth+'px';
    mark.style.transform='translateX('+(current.offsetLeft-mark.offsetLeft)+'px)';
  }
}
function paperCard(action=true){
  const p=state.cloud?.paper;
  if(!p)return '';
  const old=env.list.find(x=>!x.readOnly&&x.kind==='istudyway'&&x.binding===p.binding&&(!x.cloudProfileId||x.cloudProfileId===state.teachers?.activeId));
  return `<div class="linked"><div class="tile-icon">${I('scan-line')}</div><div class="grow">
    <div class="row"><h3>已识别第 ${enc(p.question)} 题</h3>${chip('满分 '+p.maxScore+' 分')+chip('题块 '+p.block)}</div>
    <p class="sub">${enc(old?.exam||p.exam||'普通单份批阅页')}　·　剩余 ${p.total-p.count} 份</p>
    ${progress(p.count,p.total)}</div>${action?btn('capture',old?'继续本题':'使用本题','arrow-right','primary',busy()):''}</div>`;
}
function onlineTable(){
  const cloud=state.cloud;
  const all=cloud.tasks||[];
  const rows=all.map((t,i)=>({t,i})).filter(({t})=>t.join(' ').toLowerCase().includes((state.taskQuery||'').trim().toLowerCase())&&(!state.undone||!['已完成','已结束','已关闭','已截止'].includes(t[3])));
  if(!rows.length)return blank('clipboard-list',all.length?'没有符合筛选条件的任务':'未读取到本学期的任务',all.length?'更改考试名称或取消未完成筛选。':'进入平台核对学期、月份、考试状态与账号权限。',all.length?btn('clearTaskFilter','清除筛选','x'):btn('cloud:tasks','打开阅卷任务','arrow-up-right'));
  return `<div class="task-list">${rows.map(({t:[title,subject,date,status],i})=>`<article class="task-tile">
    <div class="task-heading"><span class="tile-icon">${I('file-pen-line')}</span>
      <div class="grow"><h3 data-tip="${enc(title)}">${enc(title)}</h3><small>${enc(subject)}　·　${enc(date)}</small></div>
      ${chip(status,['已完成','已结束'].includes(status)?'good':'')}</div>
    <div class="task-actions">${btn('ref:task:'+i,'试卷与答案','file-text','small',busy())+btn('pick:'+i,'定位考试','arrow-up-right','small',busy())}</div>
    </article>`).join('')}</div>`;
}
function onlineDesk(){
  const cloud=state.cloud,all=cloud.tasks||[],remaining=all.filter(t=>!['已完成','已结束','已关闭','已截止'].includes(t[3])).length;
  const recent=env.list.filter(r=>r.kind==='istudyway').slice(0,4);
  const recentList=`<div class="joblist">${recent.map(r=>`<button class="job" data-cmd="open:${r.id}"><span class="grow"><span class="label ellipsis">${enc(r.exam)} · 第 ${enc(r.question)} 题</span><small>${r.readOnly?'只读复查副本 · ':''}已阅 ${r.count} / ${r.total??'—'}　·　${fmt(r.updated)}</small></span>${I('chevron-right')}</button>`).join('')}</div>`;
  return `<div class="online-head"><div class="grow"><div class="school-line">${school()}<h1>我的阅卷任务</h1></div>
    <div class="row">${chip(cloud.loading?'同步中':'平台已连接','good')}<span class="sub">${all.length?'当前页 '+all.length+' 场考试，'+(remaining?remaining+' 场未完成':'已全部结束或完成'):'请在平台选择学期和考试'}</span></div></div>
    <img alt="" src="assets/folio.svg">
    ${actions(importButton(),btn('syncTasks','同步任务','refresh-cw','',busy()),btn('cloud:tasks','选择考试与题块','arrow-up-right','primary',busy()))}</div>
    ${paperCard()}
    <section class="panel task-panel">
      <div class="task-toolbar"><h2>考试列表</h2>
        <div class="task-filter">${controls.search('taskQuery',state.taskQuery,'搜索考试或科目')}<label class="row sub"><input type="checkbox" id="undone" ${state.undone?'checked':''}>只看未完成</label></div>
        ${btn('cloud:tasks','学期与月份','sliders-horizontal','small',busy())}</div>
      <div id="tasksTable">${onlineTable()}</div>
    </section>
    ${recent.length?panel('继续批阅',recentList,btn('jobs','全部作业','folder-clock','small'),'desk-grid'):''}`;
}
function school(){
  return '<button class="school" data-cmd="about" data-tip="关于自动阅卷" aria-label="关于自动阅卷"><img src="assets/school-crest.png" width="62" height="62" alt="荣县第一中学校徽"><span>荣县第一中学<small>智慧教育云 · 教师工作台</small></span></button>';
}
function about(){
  dialog('关于自动阅卷','<div class="about"><img src="assets/school-crest-full.png" width="142" height="142" alt="荣县第一中学校徽"><h2>荣县第一中学</h2><p>自动阅卷　·　'+enc(env.version)+'</p><small>智慧教育云在线阅卷与成绩复核</small></div>',btn('settings','账号与设置','settings')+btn('close','完成','check','primary'));
}
const importButton=()=>btn('importJob','导入作业包','folder-open','archive-button',busy());
const exportButton=()=>sample()?'':btn('exportJob','导出备份包','download','archive-button',busy());
function archiveNotice(){
  if(!d()||state.page==='home')return '';
  if(d().readOnly)return '<div class="archive-notice">'+chip('只读复查副本','hot')+'可看原图和评语、导出成绩或备份。'+btn('promoteJob','设为唯一可写主本','check','small',busy())+'</div>';
  return d().needsVerification?'<div class="archive-notice">'+chip('待核对')+'请登录原教师档案，进入原题并核对提交，再继续批阅。'+btn('run:verify','核对提交','refresh-cw','small',busy())+'</div>':'';
}
function landing(){
  const cloud=state.cloud||{};
  if(cloud.connected||cloud.paper)return onlineDesk();
  const last=env.list.find(r=>r.kind==='istudyway');
  return `<section class="welcome">
    <div class="welcome-copy"><div class="archive-home">${school()}${importButton()}</div>
    <h1>在线阅卷，<br><span>逐份核对。</span></h1>
    <p>从你的阅卷任务中选择考试和题块。<br>每份独立评两次，提交后逐份核对。</p>
    ${actions(btn('cloud:'+(cloud.loading?'resume':'login'),cloud.loading?'正在恢复登录':cloud.expired?'重新登录智慧教育云':'登录智慧教育云','log-in','primary',busy()),btn('jobs','作业夹','folder-clock'))}
    <div class="hint">${cloud.expired?'平台登录已过期。':'登录后自动同步阅卷任务。'}${cloud.remembered?'本机已记住账号和密码。':'支持账号和扫码登录。'}</div></div>
    <div class="welcome-art"><img alt="" src="assets/folio.svg"></div>
    <div class="welcome-route">
    ${[['选择考试','选考试后核对题号和满分'],['准备评分细则','上传试卷和答案，核对分项分值'],['确认开评','先试评，再提交并逐份核对']].map(([a,b],i)=>`<div><b>0${i+1}</b><div><strong>${a}</strong><small>${b}</small></div></div>`).join('')}</div>
    <footer><span class="status">登录由智慧教育云处理，关联题目不会自动提交成绩</span>
    ${actions(last?btn('open:'+last.id,'继续上次阅卷','history','quiet small'):btn('guide:0','使用指南','book-open','quiet small'))}</footer>
  </section>`;
}
function source(){
  const x=d(),fixed=x.sealed,attached=!!x.binding;
  const attrs=`<div class="grid">
    <div class="wide">${field('考试名称','job.exam','text','例如 高三数学期末考试',fixed)}</div>
    ${field('题号','job.question','text','例如 18',fixed||attached)}
    ${field('题块','job.block','text','默认同题号',fixed||attached)}
    ${field('满分','job.maxScore','number','',fixed||attached,'min="0.5" step="0.5"')}
    ${field('每档分值','job.step',[[1,'1 分'],[0.5,'0.5 分']],'',fixed,'data-number="1"')}
    </div>`;
  let right;
  if(online()){
    const info=attached?`<div class="topic-content">
      <div class="topic-progress">
        <div class="spread"><h3>已阅 ${x.count} / ${x.total} 份</h3>${chip('剩余 '+Math.max(0,x.total-x.count)+' 份')}</div>
        <div class="progress"><i style="transform:scaleX(${pct(x.count,x.total)/100})"></i></div>
      </div>
      <div class="details">${pair('当前题块',J().block+'　·　第 '+J().question+' 题　·　'+J().maxScore+' 分')}</div>
      ${x.calibration?`<div class="spread"><small>参考样卷 ${x.calibration.count} 份　·　均分 ${x.calibration.avg}</small>${btn('folder:calibration','查看样卷','folder-open','small')}</div>`:''}
      ${actions(btn('capture','刷新题目','refresh-cw','',busy()),btn('history','已阅答卷','list-checks','',busy()),btn('run:calibrate','导出样卷','download','',busy()))}
      </div>`:tip('连接目标考试','登录后选择考试，进入目标题的普通单份批阅页。点「关联题目」读取题号、满分和进度。');
    right=panel('平台题目',info+`<div class="card-foot">${actions(btn('cloud:'+(attached?'resume':'tasks'),attached?'返回平台':'选择考试与题块','cloud'),
      !attached?btn('capture','读取当前题目','scan-line','primary',busy()):'')}</div>`,chip(attached?'已关联':'待关联',attached?'good':''),'topic-card');
  }else{
    filesView=x.files;
    right=panel('本地答卷',`${!fixed&&!sample()?`<div class="dropzone">${I('images')}<h3>${supports('drop')?'拖入':'导入'}答卷图片</h3><div class="sub">每份一张 PNG 或 JPG，单张不超过 5.9 MB</div>${actions(btn('select','选择图片','plus','primary',busy()),btn('directory','选择文件夹','folder-open','',busy()))}</div><p class="hint">导入时自动编号。请先遮挡图片中的姓名与考号。</p>`:tip(sample()?'离线体验':'答卷已绑定',sample()?'本作业使用八份虚构答卷和预设分项。可直接到批阅工作台体验。':'已留存原图和答卷编号。恢复批阅时会核对清单。')}
      ${x.files.length?sm+table(['编号','原文件名',''],x.files.map(({file,label},i)=>[enc(file),enc(label),actions(btn('paper:'+i,'预览','eye','small quiet'),!fixed&&!sample()?btn('remove:'+i,'','x','small quiet',busy(),'移除作业中的副本'):'')]),'compact'):''}`,chip(x.files.length+' 份'));
  }
  return head(names[x.kind],online()?'题目与进度':'答卷与题目',online()?'先核对题号和满分。批阅时，程序会从平台领取学生答卷。':'每道题单独保存，批阅记录可随时从作业夹继续。',actions(exportButton(),btn('folder:','打开目录','folder-open'),btn('rubricFile','导入细则','file-text','',busy()||sample())))+
    (attached?materials.banner():'')+`<div class="split source-grid">${panel('考试信息',attrs+'<div class="card-foot">'+actions(btn('go:rubric','查看评分细则','arrow-right',attached?'':'primary'),sample()?btn('go:run','体验批阅','play'):'')+'</div>',`<small id="saved">${sample()?'内置示例':'自动保存'}</small>`,'exam-card')}${right}</div>`+peerPanel.html();
}
function total(){
  const sum=J().criteria.reduce((n,r)=>n+(Number(r.points)||0),0);
  const left=Number((J().maxScore-sum).toFixed(4));
  const label=left>0?'还差 '+left+' 分':left<0?'超出 '+Math.abs(left)+' 分':'分值已齐';
  return `<span class="score-check ${left?'unbalanced':''}"><span>${label}</span>${chip(Number(sum.toFixed(4))+' / '+J().maxScore+' 分',left?'hot':'good')}</span>`;
}
function rubric(){
  const disabled=busy()||sample();
  return head('评分准备','评分细则','写清每一步给几分，合计要等于本题满分。',actions(btn('export:rubric','导出细则','download'),btn('rubricFile','导入细则','upload','',disabled)))+
    (online()&&d().binding?materials.reviewBar():'')+`<div class="split rubric-grid">${panel('题目与答案',`<div class="question-fields">${field('完整题干','job.prompt','area','填写条件、设问和图中信息')+field('参考答案和其他解法','job.answer','area','写出标准答案，注明其他可接受的解法')+field('补充说明（可选）','job.notes','area','例如 前一问的错误是否影响后续步骤给分')}</div>
      <div class="card-foot"><span class="sub">每项按 ${J().step} 分递增，合计需为 ${J().maxScore} 分。</span>${chip(J().criteria.length+' 个评分项')}</div>`,`<small id="saved">${sample()?'体验样卷':'自动保存'}</small>`)}
    ${panel('分项给分','<div class="criteria-list">'+J().criteria.map((r,i)=>`<div class="criterion"><div class="grid">${field('评分项 '+(i+1),'job.criteria.'+i+'.key','text','例如 关键推导')+field('分值','job.criteria.'+i+'.points','number','',false,'min="'+J().step+'" max="'+J().maxScore+'" step="'+J().step+'"')+btn('delcrit:'+i,'','trash-2','icon quiet',disabled||J().criteria.length===1,'移除评分项')}<div class="wide">${field('给分依据','job.criteria.'+i+'.rule','area','每个步骤如何给分，何时扣分')}</div></div></div>`).join('')+
      `</div><div class="card-foot">${btn('addcrit','增加评分项','plus','',disabled)}${btn('validate','检查并继续','check','primary',busy())}</div>`,'<span id="total" aria-live="polite">'+total()+'</span>')}
    </div>`;
}
function originalService(){
  const x=d(),a=x?.lastService||x?.approval;
  if(sample()||!a||(!x.checked&&!x.audit)||x.revision)return null;
  const {engine,model,effort}=a;
  if(!services().includes(engine)||!advice.info(engine,model,env.modelCatalog)||!advice.efforts(engine,model,env.modelCatalog).includes(effort))return null;
  return engine!==C().engine||model!==C().model||effort!==C().effort?{engine,model,effort}:null;
}
function serviceHint(){
  const x=d();
  if(x.checked||x.audit)return '抽查可直接换服务、模型或强度。用新配置续批前请先试评。';
  return '登录后先点「测试识图」。';
}
function serviceConfig(){
  const c=C();
  if(sample())return `<div class="sample-config">${tip('离线体验 · 预设评分','用 8 份练习卷体验评分、提交和抽查。不会连接平台。')}
    <div class="details">${pair('每批份数',c.batch+' 份')+pair('抽查比例',c.rate+'%')+pair('成绩保存','本机体验作业')}</div></div>`;
  const prior=originalService();
  const {models:modelList,efforts:effortList}=guide.pickerOptions(c);
  return `<div class="service-config">
    ${field('评分服务','settings.engine',serviceOptions())}
    ${field('模型','settings.model',modelList,'',!c.engine)+field('思考强度','settings.effort',effortList,'',!c.model)}
    </div>
    ${prior?`<div class="model-help"><small>本题此前使用 ${enc(names[prior.engine])} · ${enc(prior.model)} · ${enc(prior.effort)}。可直接用当前设置，也可一键恢复。</small>
      ${btn('restoreService','恢复上批设置','history','small',busy(),'仅恢复本题的评分服务、模型与思考强度')}</div>`:guide.modelHelp(c)}
    <p class="hint">${serviceHint()}两项测试都用练习图，会消耗额度。</p>
    ${accountsUI.cards()}
    <div class="card-foot">${actions(btn('settings','登录服务','circle-user-round','small'),btn('run:check','测试识图','scan-eye','small',busy()),btn('run:probe','测试并发','activity','small',busy()))}</div>`;
}
function preview(){return advice.batchPreview(C(),d().count,d().total,online());}
function batchSummary(p=preview()){
  if(p.error||p.range?.invalid)return chip('请核对份数','hot');
  if(p.next===null)return chip('每批最多 '+p.cap+' 份');
  return chip('下批 '+p.next+' 份 · '+(p.next?'还需批 '+p.range.remaining+' 份':d().count===d().total?'已批完':'已到目标'),p.next?'':'good');
}
function updatePlan(){
  if(!$('#batchSummary'))return;
  const p=preview();
  const badge=$('#batchSummary'),selected=batchSummary(p);
  if(badge.innerHTML!==selected){
    badge.innerHTML=selected;
    viewMotion.feedback(badge);
  }
  if($('#pilotSummary')){
    $('#pilotSummary').innerHTML=pilotSummary();
    const b=stage.querySelector('[data-cmd="run:trial"]');
    if(b)b.lastChild.textContent=advice.error(C(),['trialCount'])?'调整份数':'试评 '+trialSize()+' 份';
    b?.classList.toggle('primary',!trialReady());
    stage.querySelector('[data-cmd="run:full"]')?.classList.toggle('primary',trialReady());
    if($('#trialHint'))$('#trialHint').textContent=trialHint();
  }
  if(!$('#batchPlan'))return;
  guide.markPreset();
  viewMotion.text($('#batchPlan'),p.selected||'请检查设置');
  $('#laneHelp').textContent=p.error||p.reason;
  $('#scopeHelp').textContent=p.range?.message||'选好题目后显示本次份数。';
  const rate=advice.error(C(),['rate']);
  viewMotion.text($('#auditSummary'),rate||C().rate+'% · '+(C().auditRule?ruleEditor.summary(C().auditRule):'跟随批阅'));
}
function batchConfig(){
  const c=C(),specified=c.limit!=='all',resuming=d().recalculating;
  const levels=(k,title)=>{
    const [,min,max]=advice.limits[k];
    return field(title,'settings.'+k,'number','',false,'step="1" min="'+min+'" max="'+max+'"');
  };
  const rule=(cmd,label,desc,id='')=>`<button class="rule-button" data-cmd="${cmd}" ${busy()?'disabled':''}>
    <span><strong>${label}</strong><small ${id?'id="'+id+'"':''}>${enc(desc)}</small></span>${I('chevron-right')}</button>`;
  return guide.suggestions()+`<div class="grid three">
      ${levels('batch','每批领几份')+levels('chunk','每次看几份')+levels('lanes','并发数')}</div>
    <small id="laneHelp"></small>
    <div class="grid range-grid ${specified?'limited':''}">${field('连续阅卷何时停','settings.limit',[['all','批完剩余答卷'],['until','批到指定总数'],['leave','留下几份']])}
      ${specified?levels('quantity',c.limit==='until'?'已阅总数（份）':'留下几份'):''}
      ${levels('rate','抽查比例（%）')}</div>
    <small id="scopeHelp" role="status"></small>
    ${specified?`<label class="row sub audit-limit"><input type="checkbox" id="auditAtLimit" ${c.auditAtLimit?'checked':''} ${busy()?'disabled':''}>到达目标后抽查已阅卷，不改分</label>`:''}
    <div class="grid rule-links">${rule(resuming?'run:recalculate':'rules',resuming?'继续重算':'批阅给分规则',ruleEditor.summary(c))}
      ${rule('auditRules','抽查给分规则','','auditSummary')}</div>`;
}
const pct=(a,b)=>!b?0:a>=b?100:Math.min(99.9,Math.round(1000*a/b)/10);
const tracking=()=>currentTask()&&['trial','once','full','revision','audit','recalculate'].includes(state.active);
function updateShortcut(){
  const a=state.activity;
  const phase={audit:'抽查',revision:'回评'}[a?.phase];
  const label=phase?phase+' '+a.completed+' / '+a.total+' 份':modes[state.active]+(a?' '+a.percent+'%':'中');
  const percent=phase?pct(a.completed,a.total):a?.percent||0;
  for(const button of document.querySelectorAll('.task-shortcut')){
    button.hidden=!busy();
    if(!busy())continue;
    const live=a?.phase==='audit';
    button.dataset.tip=live?'查看实时抽查 →':'查看正在运行的作业';
    button.firstElementChild.textContent=live?label+' · 查看实时抽查 →':d()&&!currentTask()&&state.page!=='home'?'其他作业 · '+label:label;
    button.firstElementChild.dataset.compact=(phase||'进度')+' '+Math.floor(percent)+'%';
    button.lastElementChild.hidden=!a;
    button.querySelector('i').style.transform='scaleX('+percent/100+')';
  }
}
function showClock(){
  const node=$('#taskTime');if(!node)return;
  const end=state.activity?.deadline;
  node.hidden=!end;
  if(end){
    const seconds=Math.max(0,Math.ceil((end-Date.now())/1000));
    const message=state.active==='trial'?(seconds?'按正式限时估算，本批还可用 '+seconds+' 秒。':'本批已超时。继续保存试评分，不会提交。'):seconds?'本批评分还可用 '+seconds+' 秒，已留出提交时间。':'本批评分时间已到，正在核对进度。';
    if(node.textContent!==message)node.textContent=message;
  }
}
setInterval(showClock,500);
function taskMeter(){
  const {stage,detail,percent}=state.activity||{};
  return `<div class="task-meter">
    <div class="spread"><strong id="taskStage" role="status">${enc(stage||'正在核对任务')}</strong>
    <b id="taskPercent">总进度 ${percent||0}%</b></div>
    <div id="taskMeter" ${state.activity?.phase==='audit'?'data-cmd="activeTask"':''} class="progress" role="progressbar" aria-label="本次任务" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent||0}">
      <i style="transform:scaleX(${(percent||0)/100})"></i></div>
    <div class="spread"><small id="taskDetail">${enc(detail||'正在读取答卷进度')}</small>
    <small id="confirmedCount">本题已阅 ${d().count} / ${d().total??'—'} 份</small></div><small id="taskTime" hidden></small>
    <button class="live-link quiet small" data-cmd="activeTask" ${state.activity?.phase==='audit'?'':'hidden'}>查看实时抽查 →</button>
  </div>`;
}
function updateMeter(data){
  state.activity=data;
  updateShortcut();
  showClock();
  const meter=$('#taskMeter');if(!meter)return;
  if(data.phase==='audit')meter.dataset.cmd='activeTask';
  else delete meter.dataset.cmd;
  meter.parentElement.querySelector('.live-link').hidden=data.phase!=='audit';
  meter.setAttribute('aria-valuenow',data.percent);
  meter.setAttribute('aria-valuetext',data.stage+'，'+data.detail+'，'+data.percent+'%');
  meter.firstElementChild.style.transform='scaleX('+data.percent/100+')';
  viewMotion.text($('#taskStage'),data.stage);
  $('#taskDetail').textContent=data.detail;
  $('#taskPercent').textContent='总进度 '+data.percent+'%';
}
const progress=(a,b)=>`<div class="progress" aria-hidden="true"><i id="progressbar" style="transform:scaleX(${pct(a,b)/100})"></i></div><div class="spread"><small id="progressText">已阅 ${a} / ${b??'—'} 份</small><small id="percent">${pct(a,b)}%</small></div>`;
const trialSize=()=>Math.max(0,Math.min(C().trialCount??10,d().total-d().count));
const samePlan=(c,a,allowSmaller=false)=>a&&!scoring.isSingle(c)&&['engine','model','effort','chunk','lanes','trialCount','sentinel'].every(k=>c[k]===a[k])&&
  (c.batch===a.batch||allowSmaller&&Number.isInteger(c.batch)&&c.batch>0&&c.batch<a.batch)&&
  JSON.stringify(scoring.mode(c))===JSON.stringify(a.mergeMode);
function trialReady(){
  const p=d().pilot;
  return sample()||!!(p?.current&&p.passed&&Date.now()-p.time<=86400000&&samePlan(C(),p.config,p.canResume));
}
function trialHint(){
  if(d()?.pilot&&C().engine==='codebuddy'&&env.account&&(d().pilot.config.serviceRoute||'internal')!==env.account.serviceRoute)
    return '服务站点已变，请重新试评。';
  if(!trialReady())return '试评不提交。通过后，再选正式批阅方式。';
  return online()?'确认提交范围后，才会写入平台。':'正式成绩保存在本机。';
}
function pilotSummary(){
  const p=d().pilot,m=p?.metrics,ready=trialReady(),continuing=ready&&p?.canResume;
  const r=continuing?null:recommendation(p);
  const applied=samePlan(C(),r);
  const changed=p&&(!p.current||!samePlan(C(),p.config));
  const resume=!changed&&!m&&p&&d().trials.length>0;
  const label=continuing?'可继续批阅':ready?'已通过试评':resume?'可继续试评':p?.used?'需要复试':changed?'设置或进度已变':m?'需要复试':'先试评';
  const detail=continuing?'本轮已有正式成绩核对通过。每批不超过 '+p.config.batch+' 份，其他评分设置不变，确认范围后可直接续批。':
    ready?'请抽看原卷。确认后可提交一批或连续阅卷。':p?.used?'当前设置或进度不符合续批条件，请核对后重新试评。':
    resume?'上次已保存 '+d().trials.length+' 份。再次点试评可接着评。':
    changed?'请用当前题目、细则和设置重新试评。':m?p.reason:
    '共试评 '+trialSize()+' 份，成绩只保存在本机。'+(d().total-d().count<(C().trialCount??10)?'剩余不足，全部用于试评。':'通过后再确认正式阅卷。');
  const settings=r?enc((names[r.engine]||r.engine)+' · '+r.model+' / '+r.effort+' · 并发 '+r.lanes+' · 每批 '+r.batch+' 份 · 每次看 '+r.chunk+' 份'):'';
  const stats=m?'上次试评 '+m.count+' / '+m.requested+' 份 · '+(scoring.isSingle(p.config.mergeMode)?'单评':'三评 '+m.thirds+' 份')+' · 待核 '+m.held+' 份 · 较慢一批 '+m.p95+' 秒':'';
  return `<div class="pilot-note">
    <div class="spread">${chip(label,ready?'good':m?'hot':'')}${btn('pilotRules','怎么算的','circle-help','quiet small')}</div>
    <p>${enc(detail)}</p>
    ${m?'<small>'+enc(stats)+'</small>':''}
    ${r?'<div class="pilot-choice"><strong>'+(p.verified?'实测建议':'建议复试')+'</strong><span>'+settings+'</span></div>':''}
    ${r&&!applied?btn('usePilot','填入建议，再试评','sliders-horizontal','small',busy()):''}
  </div>`;
}
function pilotRules(){
  const p=d().pilot,m=p?.metrics;
  const thirdGap=m?.thirdGap??ruleEditor.thresholds().thirdGap;
  const report=m?`<div class="details">${pair('上次试评',p.config.model+' / '+p.config.effort+'，并发 '+p.config.lanes+'，每批 '+p.config.batch+' 份')}
    ${pair('试评份数',m.count+' / '+m.requested+' 份，共 '+m.batches+' 批')}
    ${pair('评分用时',m.p95+' 秒，正式每批可用约 '+Math.floor(m.budget)+' 秒，超时 '+(m.overBudget||0)+' 批')}
    ${pair('两次评分',m.disputed+' 份相差超过 '+thirdGap+' 分，平均相差 '+(m.meanGap??'—')+' 分')+
      pair('第三次评分',m.thirds+' 份，另有 '+m.held+' 份待核对')}
    ${pair('本次结果',p.reason)}</div>
    ${p.comparison?.length>1?gap+'<h3>同一组答卷的试评</h3>'+table(['模型与强度','并发 / 每批 / 每次','平均分差','三评','较慢一批','结果'],p.comparison.map(x=>[enc((names[x.engine]||x.engine)+' · '+x.model+' / '+x.effort),[x.lanes,x.batch,x.chunk].join(' / '),x.gap??'—',x.thirds+' / '+x.count,x.p95+' 秒',x.ready?'通过':'需复试']))+gap+'<h3>本次各批用时</h3>':''}
    ${m.timing?.length?table(['批次','份数','用时','三评','按正式限时'],m.timing.map((v,i)=>[i+1,v.size,v.seconds+' 秒',v.third,v.overBudget?'超时':'按时'])):''}`+gap:'';
  dialog('试评后怎么选设置',report+tip('先用同一组答卷试评','自己选 10 到 20 份。剩余不足就用剩下的答卷。每批份数决定分几批评。试评不提交，不占正式目标。')+sm+
    tip('哪些情况要再试','有失败、待定分或超时，较慢一批用掉超过八成时间，两次相差超过 '+thirdGap+' 分的超过三成，或三评超过一半，都要再试。较慢一批按用时从小到大排到 95% 的那批计算。')+sm+
    tip('如何推荐','CLI 只比较同一题、同一细则、同组答卷和相同给分规则的结果。先选分歧少的，再看速度。双评一致也可能看错，请对照原卷。')+sm+
    tip('什么时候重试','试评报告有效期为 24 小时。正式提交并核对过至少一批后，沿用原设置或只减少每批份数，可以直接续批。更换服务、模型、细则或其他评分设置，或超过试评时的每批份数，都要重新试评。'),
    btn('close','知道了','check','primary'));
}
const androidGrading=()=>env.platform==='android'&&currentTask()&&state.active==='full';
function androidMonitor(){
  if(!androidGrading())return '';
  return '<div class="android-monitor">'+btn('androidDim','暗屏省电防误触','moon','primary')+
    btn('pauseAfterBatch',state.pausing?'已请求暂停':'本批后暂停','pause','',state.pausing)+'</div>';
}
function runView(){
  const x=d(),running=currentTask(),logs=running?state.logs:x.lastRun?.logs||[],frozen=busy();
  const finished=x.total&&x.count===x.total;
  return head(names[x.kind],'批阅工作台',x.job.exam?x.job.exam+'　·　第 '+J().question+' 题　·　满分 '+J().maxScore+' 分':'先在题目与进度中填写考试信息。',actions(btn('go:rubric','查看细则','file-text'),btn('go:records','成绩与复核','arrow-right','primary')))+
  `<div class="split run-grid">
    ${panel(tracking()?'本次任务':'阅卷进度',(tracking()?taskMeter():progress(x.count,x.total))+sm+androidMonitor()+
    (!sample()&&!finished&&!tracking()?`<div class="pilot-bar"><div>${field('试评总数（份）','settings.trialCount','number','',false,'min="10" max="20" step="1"')}<small>可选 10 至 20</small></div><div id="pilotSummary" aria-live="polite">${pilotSummary()}</div></div>`+sm:'')+
    `<div class="runs">${btn('run:trial',sample()?'试评一批':'试评 '+trialSize()+' 份','flask-conical',!sample()&&!trialReady()?'primary':'',frozen||finished)+btn('run:once',online()?'提交一批':'正式一批','file-check-2','',frozen||finished)+btn('run:full',online()?'连续阅卷':'连续批阅','play',trialReady()?'primary':'',frozen||finished)}</div>
    <p class="hint">${tracking()?'进度按完成的步骤更新。等待评分时会暂时停留。':sample()?'使用虚构样卷，结果只保存在本机。':frozen?'请保持网络连接，等待任务完成。':guide.nextHint(x)}
    ${!finished&&!sample()&&!tracking()&&!x.pendingCount?'<br><span id="trialHint">'+trialHint()+'</span>':''}</p>
    ${x.legacySingle?sm+tip('历史单评成绩只读','请重新选择双评规则，再点「按新标准重评」。保留原评分，涉及改分时需另行确认。'):''}
    ${x.pendingCount?sm+tip('有 '+x.pendingCount+' 份待核对','请先点「核对提交」，程序不会自动重交。'):''}
    <div class="card-foot">${actions(btn('run:verify',x.teacherPending?'查回上次改分':'核对提交','refresh-cw','small',frozen),btn('run:audit','抽查','scan-eye','small',frozen||!x.count||x.teacherPending),
        !sample()?btn('run:revision','按新标准重评','list-restart','small',frozen||!x.checked||!!x.recalculating):'',x.pendingCount?btn('run:void','处理未提交记录','history','small',frozen):'') }</div>`,'<span id="batchSummary">'+batchSummary()+'</span>','run-progress')}
    ${panel('评分服务',serviceConfig(),(sample()?'':refreshButton('current'))+'<small id="saved">'+(sample()?'体验模式':'自动保存')+'</small>','run-service')}
    ${panel('本次进展',`${x.lastRun?.error&&!running&&!(x.lastRun.mode==='trial'&&x.pilot?.metrics&&x.pilot.time>x.lastRun.at)?'<p class="warn">'+enc(teacherText.problem(x.lastRun.error))+'</p>'+sm:''}<div id="live" role="log">${teacherText.logView(logs,x,running)}</div>`,
      running?actions('<span class="status busy">'+modes[state.active]+'中</span>',btn('stop','停止','circle-stop','small danger')):x.lastRun?chip(modes[x.lastRun.mode]+(x.lastRun.cancelled?' · 已取消':x.lastRun.ok?' · 已完成':' · 已暂停'),x.lastRun.ok?'good':'hot'):'',sample()?'run-log wide':'run-log')}
    ${sample()?'':panel('批阅设置',batchConfig(),'<div class="row plan-title"><small id="batchPlan" role="status"></small>'+btn('guide:5','','circle-help','small quiet icon',false,'怎样设置份数和并发数')+'</div>','run-controls')}
  </div>`;
}
function chart(rows){
  const vals=rows.map(x=>x.score).filter(Number.isFinite);
  if(!vals.length)return '';
  const bins={};for(const v of vals)bins[v]=(bins[v]||0)+1;
  const max=Math.max(...Object.values(bins));
  return panel('分数分布',`<div class="distribute">${Object.keys(bins).map(Number).sort((a,b)=>a-b).map(k=>`<div data-tip="${k} 分 · ${bins[k]} 份"><span>${bins[k]}</span><i style="height:${Math.max(6,bins[k]*90/max)}px"></i><span>${k}</span></div>`).join('')}</div>`,
    chip('均分 '+(vals.reduce((a,b)=>a+b,0)/vals.length).toFixed(2)+'　·　'+vals.length+' 份'));
}
const tabNames={formal:'已核对',trial:'试评',review:'抽查',difference:'有分差',issue:'待老师确认',warning:'预警',pending:'待核对'};
const queueNames={complete:'已完成',queued:'排队中',all:'全部样本'};
const cleanFilters=()=>({range:null,exact:null,level:'',queue:'complete',filter:'',unread:false});
function choice(cmd,label,chosen,cls=''){
  return `<button data-cmd="${enc(cmd)}" class="small ${cls} ${chosen?'chosen':''}" aria-pressed="${!!chosen}">${enc(label)}</button>`;
}
function distribution({pool,bins,counts}){
  const max=Math.max(1,...bins.values()),n=counts.reduce((a,b)=>a+b,0);
  const sum=[...bins].reduce((s,[v,num])=>s+v*num,0);
  const all=state.range==null&&state.exact==null;
  const options=choice('band:all','全部 '+pool.length,all)+reviewRules.bands.map((label,i)=>
    choice('band:'+i,label+' '+counts[i],state.range===i)).join('');
  const bars=[...bins].sort(([a],[b])=>a-b).map(([score,count])=>{
    const selected=state.exact===score,muted=!all&&!selected&&reviewRules.band(score,J().maxScore)!==state.range;
    const title=score+' 分 · '+count+' 份';
    return `<button data-cmd="score:${score}" data-tip="${title}" aria-label="${title}" aria-pressed="${selected}" class="${muted?'muted-bar':''}">
      <span>${count}</span><i style="height:${Math.max(6,count*62/max)}px"></i><span>${score}</span></button>`;
  }).join('');
  return panel('分数分布',`<div class="choices">${options}</div><div class="distribute">${bars||'<small>当前范围暂无分数</small>'}</div>`,
    chip(tabNames[state.tab]+' · '+n+' 份'+(n?' · 均分 '+(sum/n).toFixed(2):'')),'score-panel');
}
function auditSummary(rows){
  const n=reviewRules.auditCounts(rows);
  return `<div class="audit-summary" role="status"><b>已抽查 ${n.complete} / ${rows.length}</b>
    <span>一致 ${n.consistent}</span><span>小分差 ${n.small}</span><span>待核实 ${n.issue}</span>
    ${n.decided?'<span>已核定 '+n.decided+'</span>':''}<span>排队中 ${n.queued}</span></div>`;
}
function reviewOptions(groups){
  if(state.tab==='review')return '<div class="choices">'+Object.entries(queueNames).map(([k,v])=>
    choice('queue:'+k,v,state.queue===k)).join('')+'</div>';
  if(state.tab==='warning')return '<div class="choices">'+choice('level:','全部预警',!state.level)+
    Object.entries(reviewRules.levels).map(([k,v])=>choice('level:'+k,v+' '+groups.warning.filter(r=>r.warning===k).length,state.level===k,k)).join('')+'</div>';
  return '';
}
function filteredRecords({groups,rows}){
  const k=state.tab;
  rowsView=rows;
  const filters=[tabNames[k],k==='review'&&queueNames[state.queue],k==='warning'&&reviewRules.levels[state.level],
    reviewRules.bands[state.range],state.exact!=null&&state.exact+' 分',state.unread&&'未看过',state.filter&&'「'+state.filter+'」'].filter(Boolean);
  const tools=actions(btn('clearFilters','清除筛选','x','quiet small'),
    btn('export:filtered','导出当前筛选清单 CSV','download','small',!rows.length),
    btn('blind','逐份看原图','scan-eye','small primary',!rows.length,'按当前清单逐卷核对，先隐藏分数和评语'));
  const header=`<div class="spread filter-tools">${reviewOptions(groups)}
    ${!['trial','pending'].includes(k)?choice('unread','只看未看过',state.unread):''}</div>
    <div class="spread blind-start"><small>${enc(filters.join(' · '))}　共 ${rows.length} 份</small>${tools}</div>`;
  if(!rows.length)return header+blank('inbox',k==='review'&&state.queue==='complete'&&groups.review.length?'当前筛选下暂无已完成答卷':'暂无匹配答卷',
    k==='review'?'可切换到「排队中」查看未完成的答卷。':'可以更换页签或清除筛选。');
  const jump=rows.length>6?btn('jump:end','到页尾','chevron-down','small quiet'):'';
  const single=rows.every(r=>scoring.historical(r.mergeMode,r.result));
  return header+(k==='trial'&&d().pilot?pilotSummary()+sm:'')+jump+table(['答卷',...(single?['单评']:['第一次','第二次','第三次']),'得分','抽查','状态',''],rows.map((r,i)=>{
    const v=r.result,a=r.review,t=r.teacher;
    const status=t?t.pending?'改分待查回':'老师已定分':reviewRules.queued(a)?'排队中':reviewRules.unresolved(r)?a.status:
      reviewRules.difference(r)||a?.status||r.state;
    const warning=r.warning?chip(reviewRules.levels[r.warning],r.warning):'';
    const label=enc(r.label)+(r.reviewed?'<small class="seen">已看过</small>':'');
    return [label,v?.a?.total??'—',...(single?[]:[v?.b?.total??'—',v?.c?.total??'—']),'<b class="num">'+enc(r.score??'待核')+'</b>',a?.review?.total??'—',
      chip(teacherText.status(status),reviewRules.unresolved(r)?'hot':t?'good':'')+warning,btn('detail:'+i,'详情','eye','small')];
  }),'roll',['份号',...(single?['单评']:['一评','二评','三评']),'终分','抽查','状态']);
}
function teacherWait(x=d()){
  if(x.teacherPending)return '上次改分待查回，请点「核对提交」。';
  if(x.count!==x.total)return '可在本机已核对答卷的详情中改分。整题批完后也可逐份处理抽查争议。';
  if(x.audit?.rows.some(reviewRules.queued))return '可在详情里逐份定分。按抽查编号定分需先完成剩余抽查。';
  return '';
}
function recordHeading(x,k){
  const tools=actions(exportButton(),btn('folder:records','记录目录','folder-open'),x.audit?btn('export:report','抽查报告','file-text'):'',btn('export:'+(k==='trial'?'trial':'formal'),k==='trial'?'导出试评':'导出成绩','download','primary',k==='trial'?!x.trials.length:!x.rows.length));
  const help={difference:'两次评分、各步得分或抽查分数有差异。请对照原图，查看不会改分。',trial:'试评不提交成绩。打开答卷，先核对原图、分项和评语，再决定是否开评。',pending:'先点「核对提交」。确定平台没有收到成绩后，再处理未提交记录。',review:'抽查结果按批更新。打开详情可核对原图和每次回评依据。',issue:teacherWait(x)||'请对照原图和每次评分的依据。老师确认后才会改分。',warning:'先核实红色预警。已看过只记录本机复查进度，不改分。'};
  return head('教师终审','成绩与复核',help[k]||'点击分数段或柱子筛选，打开详情核对原图和每步得分。',tools);
}
function switchRecords(tab){
  if(tab===state.tab||!tabNames[tab])return;
  state.tab=tab;
  if(['trial','pending'].includes(tab))state.unread=false;
  refreshRecords();
  $('.records-tools .chosen')?.scrollIntoView({block:'nearest',inline:'nearest'});
}
function recordTabs(groups){
  return Object.entries(tabNames).map(([k,v])=>choice('tab:'+k,v+' '+groups[k].length,k===state.tab)).join('');
}
function recordActions(x){
  return actions(!sample()?btn('auditRules','抽查设置','sliders-horizontal','',busy()):'',
    btn('run:audit','开始或继续抽查','scan-eye','',busy()||!x.count||x.teacherPending),
    btn('run:teacher','老师定分','pen-line','',busy()||!x.issueCount||!!teacherWait(x),teacherWait(x)),
    btn('run:verify',x.teacherPending?'查回上次改分':'核对提交','check-check',x.teacherPending?'primary':'',busy()),
    online()?btn('history','平台已阅清单','list-checks','',busy()):'',btn('jump:top','回到顶部','chevron-down','quiet to-top'));
}
// Refresh only results. Keep the live meter, search field, reader and its image intact.
function refreshRecords(){
  if(state.page!=='records'||!$('#recordTable'))return;
  const scroll=viewMotion.savePosition(),x=d(),view=reviewRules.select(x,state);
  const focus=stage.contains(document.activeElement)?document.activeElement.dataset.cmd:null;
  stage.querySelector('.head').outerHTML=recordHeading(x,state.tab);
  $('#recordOverview').innerHTML=recordStats(x,state.tab);
  $('#auditTotals').innerHTML=x.audit?auditSummary(x.audit.rows):'';
  const bars=$('#recordsChart .distribute');
  const template=document.createElement('template');
  template.innerHTML=distribution(view);
  const updated=template.content.querySelector('.distribute');
  bars.replaceChildren(...updated.childNodes);
  updated.replaceWith(bars);
  $('#recordsChart').replaceChildren(template.content);
  $('.records-tools .tabs').innerHTML=recordTabs(view.groups);
  $('#recordTable').innerHTML=filteredRecords(view);
  $('#recordActions').innerHTML=recordActions(x);
  controls.matchCount($('#search'));
  if(focus)stage.querySelector('[data-cmd="'+CSS.escape(focus)+'"]')?.focus({preventScroll:true});
  viewMotion.restorePosition(scroll);
}
function recordStats(x,k){
  const ratings=(rows,hint)=>scoring.historical(rows[0]?.mergeMode,rows[0]?.result)?stat('单评',rows.length,'每份独立评一次','份'):
    stat('评了三次',rows.filter(r=>r.result?.c).length,hint,'份');
  if(k==='trial'){
    const scores=x.trials.map(x=>x.score).filter(Number.isFinite);
    const avg=scores.length?(scores.reduce((a,b)=>a+b,0)/scores.length).toFixed(1):'—';
    return stat('已试评',x.trials.length,'不计入已阅','份')+stat('试评均分',avg,'只统计已定分的答卷','分')+
      ratings(x.trials,'总分或分项有分歧')+stat('待核对',x.trials.length-scores.length,'尚未定分','份');
  }
  return stat('已核对',x.checked,'本机正式记录','份')+ratings(x.rows,'两次评分差距较大')+stat('抽查',x.audit?.rows.length||0,'从已阅卷中选取','份')+stat('待教师核实',x.issueCount,'确认前保留原分','份');
}
function records(){
  const x=d(),k=state.tab,view=reviewRules.select(x,state);
  return recordHeading(x,k)+(tracking()?taskMeter()+sm:'')+
    `<div id="recordOverview" class="boxes">${recordStats(x,k)}</div>
    <div id="recordsChart">${distribution(view)}</div>
    ${peerPanel.html()}
    <div id="auditTotals">${x.audit?auditSummary(x.audit.rows):''}</div>
    ${panel('',`<div class="spread records-tools"><div class="tabs">${recordTabs(view.groups)}</div>${controls.search('search',state.filter,'查找答卷或状态')}</div>
    <div id="recordTable">${filteredRecords(view)}</div>${sm}
    <div id="recordActions">${recordActions(x)}</div>`)}`;
}
function defaultService(){
  // A single installed service is a draft choice. Viewing records never rewrites the job.
  const installed=services();
  if(d()&&!sample()&&!d().readOnly&&installed.length===1&&!installed.includes(C().engine)){
    d().defaultService=C();
    d().settings={...C(),...advice.selection({},'engine',installed[0],env.models,env.modelCatalog)};
  }
}
function render(animate=false,dir=1){
  defaultService();
  const scroll=animate?null:viewMotion.savePosition();
  const focused=!animate&&stage.contains(document.activeElement)?document.activeElement:null;
  const focusId=focused?.id,range=focused?.type==='search'?[focused.selectionStart,focused.selectionEnd]:null;
  if(animate)dismissToast();
  if(animate)viewMotion.stop();
  renderBar();renderDock();
  stage.className=state.page==='home'?'landing':'';
  stage.innerHTML=archiveNotice()+teacherUI.warning()+({home:landing,source,rubric,run:runView,records})[state.page]();
  if(d()?.readOnly&&state.page!=='home'&&state.page!=='records'){
    for(const el of stage.querySelectorAll('input,textarea,select,button')){
      if(!/^(go:|folder:|paper:|guide:|export:|exportJob$|promoteJob$|peer:toggle$)/.test(el.dataset.cmd||''))el.disabled=true;
    }
  }
  controls.refresh(stage);showClock();accountsUI.sync();assistantUI.meter();
  viewMotion.restorePosition(scroll);
  if(animate){
    stage.focus({preventScroll:true});viewMotion.arrive(stage,dir);
  }else{
    const next=focusId&&document.getElementById(focusId);
    if(next&&stage.contains(next)){
      next.focus({preventScroll:true});
      if(range&&next.type==='search')next.setSelectionRange(...range);
    }
  }
  updatePlan();
}
let navigationId=0,liveRefresh=0;
async function go(page,id){
  const request=++navigationId;
  await save();
  if(request!==navigationId)return;
  const origin=deskNav.cloudOpen()?deskNav.visit():null;
  await deskNav.hideCloud();
  if(request!==navigationId)return;
  close();
  if(!d()&&page!=='home')id=state.activeId;
  if(id&&id!==d()?.id){
    if(state.dirty)return toast('当前作业有未保存的修改，请在任务结束后再切换。');
    const snapshot=await call('get',{id});
    if(request===navigationId)return enter(snapshot,page);
    return;
  }
  if(deskNav.needJob(page))return;
  if(page===state.page){
    if(origin?.panel){deskNav.remember(origin);renderBar();}
    stage.focus({preventScroll:true});return;
  }
  if(page==='home'){
    const list=await call('list');
    if(request!==navigationId)return;
    env.list=list;
  }else if(page==='records'&&currentTask()&&!state.dirty){
    const snapshot=await use('get');
    if(request!==navigationId)return;
    if(currentTask()&&snapshot.id===d().id)state.d=snapshot;
  }
  deskNav.remember(origin);
  const index=k=>pages.findIndex(p=>p[0]===k);
  const dir=index(page)>=index(state.page)?1:-1;
  state.page=page;render(true,dir);
}
async function enter(snapshot,page='source'){
  if(!snapshot)return;
  navigationId++;
  if(snapshot.id!==d()?.id||page!==state.page)deskNav.remember();
  close();clearTimeout(saveTimer);
  Object.assign(state,{d:snapshot,dirty:false,tab:'formal',...cleanFilters(),hist:null,page});
  if(!currentTask())state.logs=[];
  changeId++;render(true);
}

function residentOption(){
  return supports('resident')?`<label class="row"><input type="checkbox" id="resident" role="switch" ${env.resident?'checked':''}>关闭主窗口时保持后台驻留，保留登录状态</label>
  <small>开启后从菜单栏或托盘返回，选择「彻底退出」结束运行。已登录且空闲时每 10 分钟只读检查一次，登录自然过期后需手动验证。</small>`:'';
}
async function accountDialog(fromLogin){
  if(busy())return;
  const profileId=state.cloud.profileId;
  if(fromLogin)await window.portalRoute('work');
  const saved=state.cloud?.remembered;
  let form,saving=false;
  dialog(saved?'更新本机账号和密码':'记住账号和密码',
    `<form id="localAccount" class="col" autocomplete="off" novalidate>
      ${residentOption()}
  <div class="login-memory"><span class="tile-icon">${I('shield-check')}</span>
      <div><h3>智慧教育云 · 仅此设备</h3><small>由系统加密保存，仅填入 www.istudyway.com.cn 官方登录页。验证码和扫码验证仍由你完成。</small></div></div>
      <label class="field"><span>智慧教育云账号</span><input id="localName" autocomplete="off" placeholder="请输入账号" maxlength="256" spellcheck="false" required></label>
      <div class="field"><label for="localPassword">密码</label>
      <div class="password-box"><input id="localPassword" type="password" autocomplete="off" placeholder="请输入密码" maxlength="512" required>
      <button type="button" class="inside" aria-label="显示密码" aria-pressed="false" data-reveal>${I('eye')}</button></div></div>
      <small>${saved?'保存后将替换原账号和密码。':''}同一系统用户可以使用自动填入。请勿在公用电脑上保存。可在「账号与设置」中随时忘记。</small>
      <div class="warn" id="accountError" role="alert" hidden></div>
    </form>`,
    btn('close','取消')+`<button type="submit" form="localAccount" class="primary" id="storeAccount">${I('lock-keyhole')}${fromLogin?'加密保存并填入':'加密保存'}</button>`,'local-account',()=>{
      if(saving)call('cancelCloudSave',{profileId}).catch(()=>{});
      form?.reset();
      if(fromLogin&&profileId===state.cloud.profileId)call('openCloud',{key:'login',profileId}).catch(err=>toast(teacherText.problem(err.message)));
    });
  form=$('#localAccount');
  $('#localName').focus();
  form.oninput=()=>{
    form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
    if(!saving)$('#accountError').hidden=true;
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(saving||!modal.open)return;
    const submit=$('#storeAccount'),error=$('#accountError');
    const missing=!$('#localName').value.trim()?$('#localName'):!$('#localPassword').value?$('#localPassword'):null;
    if(missing){
      error.className='warn';error.hidden=false;
      error.textContent=missing.id==='localName'?'请填写智慧教育云账号。':'请填写密码后再保存。';
      missing.setAttribute('aria-invalid','true');missing.setAttribute('aria-describedby','accountError');
      missing.focus();return;
    }
    saving=true;submit.disabled=true;
    error.className='sub';error.hidden=false;
    error.textContent=env.platform==='darwin'?'正在加密保存。如果 macOS 提示访问钥匙串，请核对应用名称后授权。':'正在使用系统加密保存…';
    try{
      await call('saveCloudAccount',{profileId,account:$('#localName').value,password:$('#localPassword').value,consent:true,fill:fromLogin});
      saving=false;if(profileId!==state.cloud.profileId)return;
      state.cloud.remembered=true;
      if($('#localAccount')!==form||!modal.open)return;
      if(fromLogin)close();
      else{settings();toast('已加密保存。下次打开智慧教育云登录页时自动填入。');}
    }catch(err){
      form.querySelector('#localPassword').value='';
      error.className='warn';error.hidden=false;error.textContent=err.message;
    }finally{saving=false;submit.disabled=false;}
  };
}
let refreshingModels=false;
function refreshButton(scope){
  return btn('refreshModels:'+scope,refreshingModels?'正在刷新…':'刷新模型','refresh-cw','small',refreshingModels);
}
function updateModels({models,modelCatalog}){
  if(!env)return;
  Object.assign(env,{models,modelCatalog});
  assistantUI.syncModels();
  // Patch only these options. Keep unsaved fields, material inputs and consent intact.
  const settingsList=$('#serviceModels');
  if(settingsList)settingsList.innerHTML=guide.allModels();
  if(!d()||sample())return;
  const options=guide.pickerOptions(C());
  for(const key of ['model','effort']){
    const list=key==='model'?options.models:options.efforts;
    for(const el of document.querySelectorAll('[data-bind="settings.'+key+'"],[data-choose="'+key+'"]'))
      el.replaceChildren(...list.map(([value,label])=>new Option(label,value,false,value===C()[key])));
  }
  const help=$('.run-service .model-help');
  if(help&&!originalService())help.outerHTML=guide.modelHelp(C());
  const tips=modal.querySelector('.model-choices .model-tips,.materials .model-tips');
  if(tips)tips.outerHTML=guide.modelOptions(C(),modal.classList.contains('materials'));
}
async function refreshModels(scope){
  if(refreshingModels)return;
  const buttons=()=>document.querySelectorAll('[data-cmd^="refreshModels:"]');
  refreshingModels=true;
  for(const b of buttons()){b.disabled=true;b.textContent='正在刷新…';}
  try{
    const engine=scope==='current'&&d()&&services().includes(C().engine)&&C().engine;
    const data=await call('refreshModels',engine?{engine}:{});
    updateModels(data);
    toast(data.results.map(r=>names[r.engine]+' · '+(r.ok?r.count+' 个模型，更新于 '+fmt(r.updatedAt):r.error+' 已保留原目录。')).join('　'));
  }finally{
    refreshingModels=false;
    for(const b of buttons())b.outerHTML=refreshButton(b.dataset.cmd.split(':')[1]);
  }
}
function settings(){
  const ok=env.components;
  const fromMaterials=online()&&modal.open&&modal.classList.contains('materials');
  if(fromMaterials)state.returnToMaterials=d().id;
  dialog('账号与设置',`<div class="col account-settings">
  ${online()&&state.returnToMaterials===d().id?btn('ref:open','返回试卷与答案','arrow-left','small'):''}
  <div class="spread guide-link"><div><h3>使用指南</h3><small>选考试、定分数、看试评和核对成绩</small></div>${btn('guide:0','查看指南','book-open','primary')}</div>
  ${accountsUI.cards(true)}
  <details class="service-list"><summary>查看可选模型与思考强度</summary>
  <div class="spread"><p>只读查询可用服务，不发送答卷，不消耗积分。倍率以服务方为准。</p>${refreshButton('all')}</div>
  <div id="serviceModels">${guide.allModels()}</div></details>
  ${line}<h3>智慧教育云</h3>${teacherUI.list()}
  <div class="spread"><h3>当前档案</h3>${btn('askClear','清除登录状态','','quiet small',busy())}</div>
  ${residentOption()}
  <div class="login-memory">
    <span class="tile-icon">${I(state.cloud?.remembered?'shield-check':'lock-keyhole')}</span>
    <div class="grow"><h3>${state.cloud?.remembered?'账号和密码已在本机加密保存':'记住账号和密码'}</h3>
    <small>启动时恢复有效登录。${state.cloud?.remembered?'过期后自动填入，仍需确认登录。':'可选，仅建议在个人电脑开启。'}</small></div>
    ${actions(btn('cloudAccount:settings',state.cloud?.remembered?'更新':'设置','','small',busy()),state.cloud?.remembered?btn('askForget','忘记','','quiet small',busy()):'')}
  </div>
  <small>智慧教育云和评分服务分别管理登录。共享设备使用后请清除登录状态。</small>
  ${line}<div class="spread"><div><h3>诊断日志</h3><small>按作业清理超过 7 天或合计超出 100 MB 的旧日志。保留成绩、原图与抽查记录。</small></div>${btn('cleanLogs','清理诊断日志','trash-2','small',busy())}</div>
  ${line}<div class="spread"><h3>阅读与动效</h3><label class="row"><input id="calm" type="checkbox" role="switch" ${document.body.classList.contains('calm')?'checked':''}>静读模式</label></div>
  <small>默认跟随系统的减少动态效果设置。静读模式会关闭切页、抽屉与按钮动画。</small>
  <div class="spread">${btn('about','自动阅卷 '+env.version,'info','small quiet')}<span class="sub">${ok.node?'所需工具已安装':'运行工具缺失，请重新安装'}</span>${btn('folder:root','作业目录','folder-open','small')}</div>
  <small>答卷原图、评分依据和记录保存在本机作业目录。正式使用前请确认学生资料可以由所选服务处理。平台账户和模型额度由对应服务提供。</small></div>`,'','drawer');
}
async function auth(k,terminal=false,switching=false){
  if(k==='codebuddy'){
    dialog('CodeBuddy CLI · 微信扫码登录',`<div class="qr-login">
      <div class="qr-card" id="qrBox" data-engine="codebuddy"><span class="status busy">正在检查登录状态</span></div>
      <div aria-live="polite"><h2 id="qrTitle">用微信扫码授权</h2>
        <p id="qrInfo">正在连接 CodeBuddy 国内站。首次登录请用微信扫码并在手机上确认。</p>
        <p class="hint" id="qrAgreement">登录即表示已阅读并同意腾讯的${btn('cbTerms:service','用户服务协议','','inline-link')}和${btn('cbTerms:privacy','隐私政策','','inline-link')}。</p>
      </div></div>`,btn('settings','返回设置','arrow-left')+btn('auth:codebuddy','重新获取','refresh-cw','primary'),'qr-window',()=>{
        const box=$('#qrBox');if(box)box.replaceChildren();call('authClose');
      });
    await call('auth',{engine:k,switching});
    return;
  }
  if(k==='doubao'&&!terminal){
    dialog('豆包 CLI · 扫码登录',`<div class="qr-login">
      <div class="qr-card" id="qrBox"><span class="status busy">正在检查登录状态</span></div>
      <div><h2 id="qrTitle">用豆包扫码授权</h2><p id="qrInfo">请用手机豆包客户端扫描二维码，在手机上确认。已经登录时，无需扫码。</p>
      <p class="hint">二维码只在当前登录窗口显示。若图片没有出现，可改用备用扫码。</p></div></div>`,
      btn('settings','返回设置','arrow-left')+btn('authTerminal','备用扫码','square-arrow-out-up-right')+btn('auth:doubao','重新获取','refresh-cw','primary'),'qr-window',()=>{call('authClose');});
    await call('auth',{engine:k});
    return;
  }
  dialog(names[k]+' · 官方登录',`<p class="sub">${k==='doubao'?'按下方提示扫码，登录完成后返回设置。':'在下方选择官方登录方式。用方向键选择，回车确认。已有会话可在提示符输入 /login 切换账号。'}</p>${sm}<div id="term"></div><div class="hint" id="termStatus">登录后回到「批阅工作台」点「测试识图」。</div>`,btn('settings','返回设置','arrow-left','primary'),'large',()=>{term?.dispose();term=null;call('authClose')});
  term=new Terminal({cols:94,rows:32,fontSize:13,lineHeight:1.06,fontFamily:'Menlo,Consolas,monospace',theme:{background:'#172e40',foreground:'#e9f3fa',cursor:'#e6f3ff'},allowProposedApi:false});
  term.open($('#term'));term.focus();term.onData(key=>call('authKey',{key}));
  await call('auth',{engine:k,terminal});
}
function showJobs(destination){
  const target=destination||'source';
  const heading=destination?'选择作业 · '+deskNav.label(target):'作业夹';
  dialog(heading,`<div class="joblist">${env.list.length?env.list.map(x=>`<div class="flex"><button class="job grow" data-cmd="resumeJob:${x.id}:${target}" ${busy()?'disabled':''}><span class="tile-icon">${I(x.kind==='local'?'images':x.kind==='demo'?'book-open':'cloud')}</span><span class="grow"><span class="label ellipsis">${d()?.id===x.id?'当前 · ':''}${enc(x.exam)} ${x.question?'· '+enc(x.question)+' 题':''}</span><small>${x.readOnly?'只读复查副本 · ':''}${names[x.kind]}${teacherUI.owner(x)}　${x.count} / ${x.total??'—'} 份　·　${fmt(x.updated)}</small></span>${I('chevron-right')}</button>${destination?'':btn('trash:'+x.id,'','trash-2','quiet icon',busy(),'移走作业')}</div>`).join(''):blank('folder-clock','还没有作业','新建作业后，可在这里继续上次的批阅。')}</div>`,
  btn('create:demo','体验样卷','book-open-check','quiet',busy())+btn('create:local','本地作业','images','',busy())+btn('cloud:tasks','选择在线考试','cloud','primary',busy()),'drawer');
}
const note=(title,r)=>r?`<div class="grade-note"><h3>${title}　${r.total??'待定'} 分　</h3><div class="marks">${(r.points||[]).map((v,i)=>`<small>${enc(J().criteria[i]?.key||'第 '+(i+1)+' 项')}　${v} 分</small>`).join('')}</div><p>${enc(r.note)}</p><small>${enc(accountsUI.author(r))}</small></div>`:'';
// Freeze the sequence, never the score. A late image response cannot replace
// another paper's image or reopen a reader that was dismissed.
let sheetReader;
function historyPapers(){
  const lookup=new Map([...d().rows,...d().external].map(r=>[r.id,r]));
  return state.hist.rows.filter(h=>h.number&&(!state.onlyDiff||h.local!=null&&h.local!==h.score)).map(h=>{
    const local=lookup.get(h.id);
    return {...(local||{id:h.id,score:h.score,external:true}),platformScore:h.score,
      label:'平台第 '+h.number+' 份'+(local&&!local.external?' · '+local.label:'')};
  });
}
function directWait(r,loaded){
  if(d().readOnly)return '只读复查副本，不能改分。';
  if(d().needsVerification)return '请先回到原题核对提交。';
  if(busy())return '任务运行中，只读查看。请等任务结束后再核定分数。';
  if(r.external)return '缺少本机正式记录，请前往平台人工处理。';
  if(d().teacherPending||d().pendingCount)return '还有提交待查回。请先核对提交，切勿重交。';
  if(d().revision)return '请先完成上次回评。';
  if(!(d().count>0&&d().count<=d().total))return '请先核对已阅进度。';
  if(r.platformScore!=null&&r.platformScore!==r.score)return '平台成绩与本机不符，请先到平台人工核对。';
  if(loaded===null)return '正在读取本机原图…';
  if(!loaded||r.hasFingerprint===false)return online()?'缺少本机原图，请前往平台人工处理。':'请先恢复本机原图。';
  return '';
}
function scoreBar(row,job){
  const chips=Array.from(reviewRules.quickScores(row,job),([n,label])=>
    btn('quick:'+n,n===0?'0 分':label+' '+n,'','small')).join('');
  return '<div class="touch-scores">'+btn('scoreStep:-1','−'+job.step)+
    '<div class="choices">'+chips+'</div>'+btn('scoreStep:1','+'+job.step)+'</div>';
}
function editPanel(r,loaded){
  if(r.state!=='已核对'&&!r.external)return '';
  const reason=directWait(r,loaded),t=r.teacher;
  const entries=t?[...(t.history||[]),t]:[];
  const history=entries.map(x=>`<li>${enc(x.old??r.review?.score??r.originalScore)} → ${enc(x.score)} 分 · ${x.source==='direct'?'直改':'抽查定分'} · ${x.pending?'待查回':'已查回'} ${x.at?fmt(x.at):''}</li>`).join('');
  const {step,maxScore}=J();
  const quick=[...new Set([0,r.score-step,r.score,r.score+step,maxScore])].filter(v=>v>=0&&v<=maxScore);
  const values=quick.map(n=>btn('quick:'+n,n+' 分','','small',!!reason)).join('');
  return `<div class="edit-panel"><h3>核对 / 修改此卷分数</h3>
    <small>当前 ${enc(r.score)} 分${r.originalScore!=null?' · 原模型 '+r.originalScore+' 分':''}${r.platformScore!=null?' · 平台 '+r.platformScore+' 分':''}</small>
    ${history?'<ul class="decisions">'+history+'</ul>':''}
    ${reason?'<small class="read-only">'+enc(reason)+'</small>':'<div class="choices desktop-scores">'+values+'</div>'+scoreBar(r,J())}
    <div class="edit-score"><input aria-label="核定分数" id="newScore" type="number" min="0" max="${maxScore}" step="${step}" value="${r.score}" ${reason?'disabled':''}>
    ${btn('checkScore','核对分数','pen-line','small',!!reason)}</div>
    <div id="confirmScore" hidden></div>
    ${!d().readOnly&&!busy()&&d().teacherPending?btn('checkPending','仅查回上次改分','refresh-cw','small'):''}
    </div>`;
}
function readSheets(start,blind,history=false){
  const list=history?historyPapers():rowsView.slice(),jobId=d()?.id;
  if(!list[start])return;
  let index=start,serial=0,show=!blind,loaded=null,confirmed=null;
  zoom=100;
  const stillHere=()=>sheetReader===reader&&modal.open&&jobId===d()?.id;
  const reader={
    current:()=>list[index],
    async page(step){
      const next=index+step,r=list[next];
      if(!r||!stillHere())return;
      const version=++serial;
      index=next;show=!blind;loaded=null;
      if(blind)modal.classList.remove('notes-open');
      $('#dialogTitle').textContent=r.label||'答卷原图';
      $('#sheetCount').textContent=(index+1)+' / '+list.length;
      $('#modal [data-cmd="sheet:prev"]').disabled=index===0;
      $('#modal [data-cmd="sheet:next"]').disabled=index===list.length-1;
      const pane=$('#sheetImage');
      pane.innerHTML='<span class="sheet-loading">正在读取答卷原图…</span>';
      $('#sheetInfo').textContent='原图';
      pane.scrollTo(0,0);
      viewMotion.syncZoom();
      reader.notes();
      try{
        let images=await use('image',{row:{batch:r.batch,index:r.index,file:r.file,id:r.id}});
        if(!stillHere()||version!==serial)return;
        if(!images.length&&r.external&&online()&&!busy())images=await use('fetchImage',{paper:r.id});
        if(!stillHere()||version!==serial)return;
        loaded=images.length>0;
        $('#sheetInfo').textContent='原图 · '+images.length+' 页';
        pane.innerHTML=images.length?images.map((x,i)=>`<img alt="答卷第 ${i+1} 页" style="width:${zoom}%" src="${enc(x)}">`).join(''):blank('images','本机没有保存这份原图',r.state==='试评'?'旧版试评没有保留原图。新的试评会保存原图。':'请在平台已阅清单核对。');
      }catch(e){
        if(stillHere()&&version===serial){loaded=false;pane.textContent=e.message;}
      }finally{
        if(stillHere()&&version===serial&&$('#sheetNotes .edit-panel'))$('#sheetNotes .edit-panel').outerHTML=editPanel(r,loaded);
      }
    },
    sync(force=false,result){
      if(!stillHere())return;
      const x=d(),old=list[index];
      const lookup=new Map([...x.rows,...x.external].map(r=>[r.id,r]));
      for(const r of list){
        const fresh=lookup.get(r.id);
        if(!fresh||r.state==='试评'||r.state==='已发起待核'||r.state==='进度更新待核')continue;
        const changed=r.review?.status!==fresh.review?.status||r.score!==fresh.score||r.teacher?.pending!==fresh.teacher?.pending;
        const label=r.label;
        Object.assign(r,fresh,{label});
        if(history&&result?.ok&&['teacher','verify'].includes(result.mode)&&fresh.teacher&&!fresh.teacher.pending&&changed)
          r.platformScore=fresh.score;
        if(r===old&&changed)force=true;
      }
      if(old.external&&loaded===false&&old.review?.savedImage&&!result)return reader.page(0);
      if(force)reader.notes(true);
    },
    summary(){
      const r=list[index],button=$('#sheetSummary'),expanded=modal.classList.contains('notes-open');
      const tag=reviewRules.difference(r)||r.review?.status||r.state;
      button.innerHTML=(show?'<strong>'+enc(r.score==null?'待核':r.score+' 分')+'</strong>'+
        '<span class="ellipsis">'+enc(tag)+'</span>'+(r.warning?chip(reviewRules.levels[r.warning],r.warning):''):
        '<strong>先独立看卷</strong>')+'<span>'+(expanded?'收起看大图':'展开评语')+I('chevron-down')+'</span>';
      button.setAttribute('aria-expanded',String(expanded));
    },
    fold(){
      modal.classList.toggle('notes-open');
      if(!show)reader.toggle();else reader.summary();
    },
    notes(preserve=false){
      confirmed=null;
      const r=list[index],g=r.result,a=r.review,v=a?.graded;
      const pane=$('#sheetNotes'),toggle=$('#modal [data-cmd="sheet:toggle"]'),top=pane.scrollTop;
      reader.summary();
      toggle.innerHTML=I('eye')+(show?'隐藏评分':'显示评分');
      toggle.setAttribute('aria-expanded',String(show));
      const seen=$('#modal [data-cmd="seen"]');
      seen.hidden=r.state!=='已核对'&&(!r.external||!a);
      seen.disabled=busy()||!!d().readOnly;
      seen.textContent=r.reviewed?'已看过 ✓':'标为已看过';
      seen.setAttribute('aria-pressed',String(!!r.reviewed));
      pane.innerHTML=show?`<div class="spread"><h2>${r.state==='试评'?'试评分':'得分'}　${enc(r.score??'—')} 分</h2>${chip(r.state||'平台已阅')}</div>
        ${r.warning?chip(reviewRules.levels[r.warning],r.warning):''}${editPanel(r,loaded)}
        ${g?`<div class="source-note">${enc(ruleEditor.explain(g,J().step,r.mergeMode))}${r.warning?' 请对照原图核实。':''}</div>`+note(scoring.historical(r.mergeMode,g)?'历史单评':'一评',g.a)+note('二评',g.b)+note('三评',g.c)+`<small>${enc(r.model)} · ${enc(r.effort)}　${fmt(r.time)}</small>`:''}
        ${r.revisions?.length?`<details><summary>历次评分（${r.revisions.length}）</summary>${r.revisions.map(v=>
          `<h3>${enc(v.score)} 分 · ${fmt(v.at)}</h3><small>${enc(v.model)} · ${enc(v.effort)}</small>`+
          note(scoring.historical(v.mergeMode,v.result)?'历史单评':'一评',v.result?.a)+note('二评',v.result?.b)+note('三评',v.result?.c)).join('')}</details>`:''}
        ${a?line+`<h3>抽查　${enc(teacherText.status(a.status))}</h3><small>抽查时原分 ${enc(a.score)} · 回评 ${enc(a.review?.total??'—')} 分</small>`+note('回评一',v?.a)+note('回评二',v?.b)+note('回评三',v?.c)+(!v?note('回评',a.review):''):''}`:
        `<div class="blind-prompt">${I('scan-eye')}<h2>先独立看卷</h2><p>看完后按空格显示评分，核对每步得分。翻页后会再次隐藏评分。</p></div>`;
      if(show)typeset(pane);
      pane.scrollTop=preserve?top:0;
      if(!preserve)viewMotion.arrive(pane);
    },
    toggle(){
      show=!show;
      modal.classList.toggle('notes-open',show);
      reader.notes();
    },
    edit(){
      if(!show)reader.toggle();
      else if(!modal.classList.contains('notes-open'))reader.fold();
      const field=$('#newScore');
      if(field&&!field.disabled){field.focus();field.select();}
      else if(field)toast(directWait(list[index],loaded));
    },
    invalidate(){
      confirmed=null;
      $('#confirmScore').hidden=true;
    },
    check(){
      const field=$('#newScore'),r=list[index];
      if(directWait(r,loaded))return;
      if(!field.value||!field.checkValidity())throw Error('请按 '+J().step+' 分一档填写 0 到 '+J().maxScore+' 分。');
      const score=field.valueAsNumber;
      confirmed={paperId:r.id,score,phrase:reviewRules.phrase(r.score,score)};
      const box=$('#confirmScore');
      box.innerHTML=`<strong>${enc(r.label)}　${r.score} → ${score} 分</strong>
        <small>${score===r.score?'分数不变，记录核定并查回。':online()?'确认后将修改平台成绩并查回全部已阅成绩。':'确认后将修改本机成绩并查回全部已阅成绩。'}</small>
        <label>输入「${enc(confirmed.phrase)}」<input id="confirmPhrase" autocomplete="off" placeholder="箭头可输入 ->"></label>
        ${btn('sendScore','确认核定并查回','check','primary small',true)}`;
      box.hidden=false;$('#confirmPhrase').focus();
    },
    validate(field){
      field.value=field.value.replace('->','→');
      $('#confirmScore button').disabled=!confirmed||field.value.trim()!==confirmed.phrase;
    },
    async submit(){
      const r=list[index],proposal=confirmed;
      if(!proposal||proposal.paperId!==r.id||directWait(r,loaded)||$('#confirmPhrase').value.trim()!==proposal.phrase)return;
      confirmed=null;$('#confirmScore button').disabled=true;
      try{await use('start',{mode:'teacher',proposal});}
      catch(e){if(stillHere())reader.notes();throw e;}
    },
    async seen(){
      const r=list[index];
      if(busy())return;
      const ids=await use('reviewed',{paperId:r.id,value:!r.reviewed});
      if(d()?.id!==jobId)return;
      d().reviewedIds=ids;
      for(const item of [...d().rows,...d().external])if(item.id===r.id)item.reviewed=ids.includes(item.id);
      refreshRecords();reader.sync(true);
    }
  };
  function shortcuts(e){
    if(!stillHere()||e.altKey||e.metaKey||e.ctrlKey||e.isComposing||e.defaultPrevented||
      e.target.closest?.('input,select,textarea,form,[contenteditable],.edit-panel button'))return;
    const action={ArrowLeft:()=>reader.page(-1),ArrowRight:()=>reader.page(1),' ':reader.toggle,
      e:reader.edit,'+':()=>viewMotion.magnify(zoom+25),'-':()=>viewMotion.magnify(zoom-25)}[e.key.length===1?e.key.toLowerCase():e.key];
    if(action){e.preventDefault();if(!e.repeat||e.key!==' ')action();}
  }
  dialog('答卷原图',`<div class="sheet-grid"><section><div class="spread"><span class="sub" id="sheetInfo">原图</span>${viewMotion.zoomBar()}</div>
    <div class="paper-view" id="sheetImage" tabindex="0" aria-label="可滚动的答卷原图"></div>
    <small>← → 翻卷　空格 显隐评分　E 核定分数　+ / − 缩放</small>
    <button id="sheetSummary" data-cmd="foldNotes" aria-controls="sheetNotes"></button></section><section id="sheetNotes" tabindex="0" aria-label="评分依据"></section></div>`,
    actions(btn('sheet:prev','上一份','chevron-left','small'),'<span id="sheetCount" aria-live="polite"></span>',btn('sheet:next','下一份','chevron-right','small'))+
    actions(btn('seen','标为已看过','','small'),btn('askSheet','问助手','notebook-pen','small',false,'问大脑，带入这份答卷原图与评语'),btn('sheet:toggle','显示评分','eye','small'),
      history?btn('backHist','返回清单','arrow-left','small'):btn('close','完成','check','primary small')),'sheet-reader',()=>{
      modal.removeEventListener('keydown',shortcuts);sheetReader=null;serial++;
      modal.replaceChildren();
    });
  sheetReader=reader;
  modal.addEventListener('keydown',shortcuts);
  return reader.page(0);
}
async function inspect(r){
  zoom=100;
  const images=await use('image',{row:{file:r.file}});
  dialog(r.label,images?.length?viewMotion.zoomBar()+sm+`<div class="paper-view" tabindex="0" aria-label="可滚动的答卷原图">${images.map(x=>`<img alt="答卷原图" src="${enc(x)}">`).join('')}</div>`:'<p class="sub">当前记录未保存原图。</p>',btn('close','完成','check','primary'),'large');
}
let historyTop=0;
function histDialog(restore=false){
  const {rows,progress:p}=state.hist;
  const diffs=rows.filter(r=>r.local!==null&&r.local!==r.score).length;
  const chosen=rows.map((r,i)=>({...r,i})).filter(r=>!state.onlyDiff||r.local!==null&&r.local!==r.score);
  dialog('平台已阅清单',progress(p.count,p.total)+sm+chart(rows)+sm+`<div class="spread"><p class="sub">本机与平台分数不符或缺失 ${diffs} 份</p>${btn('diff',state.onlyDiff?'查看全部':'只看差异','list-filter','small')}</div>`+sm+table(['平台序号','平台分','本机分','状态',''],chosen.map(r=>[r.number??'—',r.score??'—',r.local??'—',r.local==null?chip('仅平台'):r.local===r.score?chip('一致','good'):chip('需核对','hot'),btn('histPaper:'+r.i,'查看原图','eye','small',!r.number)]),'roll history-roll'),btn('history','重新读取','refresh-cw')+btn('close','完成','check','primary'),'large');
  if(restore)modal.querySelector('.dialog-main').scrollTop=historyTop;
}
function questionDialog(data,job=d()){
  const audit=job.audit?.rows?.filter(x=>x.status.includes('核实')&&!x.teacher)||[];
  const list=data.prompt.includes('选择待核实')?table(['编号','位置','原分','回评'],audit.map((a,i)=>[i+1,enc(a.label),a.score,a.review?.total??'—'])):'';
  let reply=false;
  const grading=data.scorePaperId!=null;
  const paper=grading&&job.rows.find(r=>r.id===data.scorePaperId);
  const scoreInput=grading?scoreBar(paper||{},job.job):'';
  const revision=data.rows?.length?table(['答卷','原分',data.recalculate?'新分':'建议分'],data.rows.map(a=>['第 '+a.n+' 份',a.old,a.now])):data.prompt.includes('应用改分')&&job.revision?table(['序号','原分','建议分'],job.revision.map((a,i)=>[i+1,a.old,a.now])):'';
  dialog(modes[state.active]||'教师确认',list+revision+sm+`<p>${enc(data.prompt.replace(/ > $/,'').replace('，回车退出','，点取消可以退出').replace('回车仅保留建议','取消只保留建议').replace('，回车取消','，点取消可返回'))}</p>${sm}<input id="response" aria-label="教师输入" autocomplete="off" ${grading?'inputmode="decimal" max="'+job.job.maxScore+'" step="'+job.job.step+'"':''}>${scoreInput}`,
    btn('close','取消')+btn('answer','确认','check','primary'),'',
    ()=>{if(!reply)call('answer',{token:data.id,value:''})});
  const answer=()=>{
    const value=$('#response').value;
    if(data.recalculate&&value.trim()!==data.prompt.match(/「([^」]+)」/)?.[1]){
      toast('请按提示完整输入确认文字，或点「取消」保留原分。');$('#response').focus();return;
    }
    reply=true;close();call('answer',{token:data.id,value});
  };
  if(!grading||!matchMedia('(max-width: 820px)').matches)$('#response').focus();
  $('#response').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)answer()};
  $('[data-cmd="answer"]').onclick=e=>{e.stopPropagation();answer()};
}
const scoreDescription=scoring.describe;
function auditNotice(c){
  const x=d(),last=x.audit;
  if(x.teacherPending)throw Error('有老师定分待查回，请先核对提交。');
  const note='只抽查已阅卷，不领新卷，不改正式成绩。';
  if(!last)return note;
  if(last.total!==x.count)return '将归档半程抽查报告，按当前已阅清单抽查。老师定分保留，不再送评。'+note;
  const next=scoring.auditOptions(c);
  const route=c.engine==='codebuddy'?env.account?.serviceRoute||'internal':'internal';
  const cliId=advice.info(c.engine,c.model,env.modelCatalog)?.cliId??x.cliId??null;
  const same=scoring.sameAuditSource(last,{...c,jobHash:x.jobHash,serviceRoute:route,cliId})&&
    scoring.sameAudit({...last,auditRate:next.auditRate},next);
  if(!same)return '已更换抽查模型/规则，将归档旧报告并按新设置重新抽查（老师已定分的答卷会保留定分记录）。'+note;
  return (last.auditRate===next.auditRate?'沿用已完成的抽查，只继续未完成的部分。':
    '已抽查过的卷和老师定分将原样保留，仅补查新增答卷。旧报告会存档。')+note;
}
function ruleDetails(c,mode,proposal,withAudit){
  const {itemText}=ruleEditor.thresholds();
  const info=(title,rule,review)=>pair(title,scoreDescription(rule,J().step,ruleEditor.scale())+
    ' '+itemText+'时，'+(rule.sentinel==='third'?'再评一次。':review?'请老师核实。':'列入必查。'));
  const formal=mode==='audit'?'':info('批阅给分规则',proposal?{...c,...proposal}:c,false);
  if(!withAudit&&mode!=='audit')return formal;
  return formal+pair('抽查比例','零分卷和重点卷全部检查。其余卷按 '+c.rate+'% 分层随机抽取，每个有普通卷的分数段至少抽 1 份。')+
    (formal&&!c.auditRule?pair('抽查给分规则','跟随批阅给分规则。'):info('抽查给分规则',c.auditRule||c,true));
}
async function ask(mode){
  if(busy())return;
  if(blocked('run:'+mode))throw Error(d()?.readOnly?'只读复查副本不能批阅。':'请先核对提交。');
  const diagnostic=['check','probe'].includes(mode),scoring=['trial','once','full','revision','audit'].includes(mode);
  if(!diagnostic&&mode!=='calibrate'&&teacherUI.warning()){
    close();$('.teacher-warning')?.scrollIntoView({block:'center'});
    throw Error('请先核对当前教师和阅卷题目。');
  }
  if(scoring&&state.page==='rubric'&&!controls.validateRubric())return;
  if(d()?.revision&&!['verify',d().recalculating?'recalculate':'revision'].includes(mode))throw Error(d().recalculating?'请先点「继续重算」。':'请先点「按新标准重评」完成上次操作。');
  if(!sample()&&(diagnostic||scoring)&&(!C().engine||!C().model||!C().effort)){
    await go('run');throw Error('请先选择评分服务、模型和思考强度。');
  }
  if(mode==='teacher'&&teacherWait())throw Error(teacherWait());
  if(mode==='probe'&&C().lanes<2)throw Error('当前只能依次评分。要测试同时评分，请把并发数调到 2 或更高。');
  if(!['verify','void'].includes(mode))await save(!diagnostic&&!['calibrate','teacher'].includes(mode),diagnostic);
  if(!diagnostic&&online()&&!d().binding)throw Error('请先登录智慧教育云并读取当前题目。');
  if(['once','full'].includes(mode)&&d().total&&C().limit!=='all'){
    const range=advice.scope(C(),d().count,d().total);
    if(range.invalid||!range.remaining){
      await go('run');
      stage.querySelector('[data-bind="settings.quantity"]')?.focus();
      throw Error(range.message);
    }
  }
  if(!diagnostic&&!online()&&!d().total)throw Error('请先导入本地答卷。');
  const needsTrial=['once','full'].includes(mode)&&!trialReady();
  if(needsTrial)mode='trial';
  if(mode==='trial'&&!sample()&&advice.batchSize(C(),online())>trialSize()&&d().total-d().count>trialSize())
    throw Error('请把每批份数调到试评总数以内。');
  const c=C(),name=accountsUI.recipient(c.engine),formal=['once','full'].includes(mode);
  const where=online()?'提交至智慧教育云':'保存到本机作业';
  const size=advice.batchSize(c,online()),range=advice.scope(c,d().count,d().total||0),number=Math.min(size,range.remaining);
  const complete=d().count+(mode==='once'?number:range.remaining)===d().total;
  const willAudit=formal&&(complete||mode==='full'&&c.limit!=='all'&&c.auditAtLimit);
  const more=willAudit?' 达到目标后抽查已阅卷，不自动改分。':'';
  const skipped=['revision','recalculate'].includes(mode)?d().rows.filter(r=>r.teacher).length:0;
  const skipNotice=skipped?'已自动跳过 '+skipped+' 份老师已定分的答卷，保留老师原定分。':'';
  const desc={
    check:'用一张练习图检查能不能读图。会用少量额度，不领取学生答卷。',
    probe:(c.lanes>4?'先测试能否同时评 4 次，通过后再试 '+c.lanes+' 次。':'测试能否同时评 '+c.lanes+' 次。')+'使用练习图，会消耗额度，不领取学生答卷。',
    trial:sample()?'试评 '+number+' 份体验样卷。':(needsTrial?'本次正式阅卷前还需要试评。':'')+'只试评 '+trialSize()+' 份，每批最多评 '+Math.min(trialSize(),size)+' 份。原图和结果保存在本机，不提交成绩。',
    once:'只批这一次，最多 '+number+' 份。分数会'+where+'，随后逐份核对。'+more,
    full:'已阅 '+d().count+' 份，再批 '+range.remaining+' 份后停止。每批最多 '+Math.min(size,range.remaining)+' 份，分数会'+where+'。'+more,
    audit:mode==='audit'?auditNotice(c):'',
    revision:'按新标准重新看卷并评分。看到差异表后，再决定是否改分。之前已确认改分的，会继续处理剩余答卷。完成后旧抽查报告会存档。',
    verify:'查询之前的成绩是否提交成功。不会领新卷或重复提交。',
    void:'请先核实平台没有收到这些成绩。确认后只清除这批待核对的标记。',
    teacher:'请先对照原图，再选择答卷、填写分数。最后确认才会改分。',
    calibrate:'按分数高低选出最多 6 份已阅卷，保存原图和分数供你参考。不会领新卷。',
    recalculate:d().recalculating?'继续已确认的改分。会先核对已有成绩，不重复提交。':'只用原来的评分计算，不发答卷，不领新卷。下一步先核对分数，再确认是否改分。完成后旧抽查报告会存档。'
  }[mode];
  const id=sample()?'内置样卷 · 预设评分，离线运行':name+'　·　'+c.model+' / '+c.effort;
  const proposal=mode==='recalculate'?(d().recalculating?ruleEditor.currentProposal(d().proposedMode):state.ruleProposal):undefined;
  if(mode==='recalculate'&&!proposal)throw Error('先选择给分规则。');
  const review=mode==='verify'?undefined:await use('review',{mode,proposal,job:diagnostic||mode==='calibrate'?null:J(),settings:d().defaultService||C()});
  dialog('确认'+modes[mode],tip(modes[mode],skipNotice+desc)+gap+`<div class="details">${!diagnostic?pair('考试与题目',J().exam+' · '+J().question+' 题 / '+J().maxScore+' 分 · 题块 '+J().block):''}${scoring||diagnostic?pair('评分方式',id):''}
    ${!sample()&&['trial','once','full'].includes(mode)?pair('怎么批',advice.plan(c,online()).summary):''}
    ${scoring||proposal?ruleDetails(c,mode,proposal,willAudit):''}
    ${scoring?pair('题干',J().prompt)+pair('参考答案',J().answer)+pair('评分细则',J().criteria.map(x=>x.key+'　'+x.points+' 分　'+x.rule).join('\n'))+pair('补充说明',J().notes||'无'):''}</div>`,
    (scoring&&!sample()?`<label class="row start approval-check"><input type="checkbox" id="consent"><span>已核对题目、细则和操作范围，允许把本次答卷原图和评分要求发送给${enc(name)}。${formal&&online()?'同意按上述范围提交成绩。':''}</span></label>`:'')+
    (scoring&&!sample()?btn('go:run','调整批阅设置','sliders-horizontal','quiet')+'<span class="grow"></span>':'')+
    btn('close','取消')+btn('start:'+mode,formal&&online()?(mode==='full'?'确认并连续阅卷':'确认并提交一批'):'开始'+modes[mode],'play','primary',scoring&&!sample()),scoring?'grade-approval':'');
  state.review={mode,review,proposal};
  if(scoring)typeset(modal.querySelector('.details'));
}
async function start(mode){
  if(busy()||!modal.open||state.review?.mode!==mode||($('#consent')&&!$('#consent').checked))throw Error('请先核对并确认。');
  const {review,proposal}=state.review;state.review=null;
  close();if(!['verify','void'].includes(mode))await save();dismissToast();
  await use('start',{mode,ok:true,review,proposal});
  if(state.page!=='run'){deskNav.remember();state.page='run';render(true);}
}

async function command(cmd){
  const [action,arg]=cmd.split(':');
  switch(action){
    case 'importJob':case 'exportJob':case 'promoteJob':{
      if(busy())return;
      await save();
      const result=action==='importJob'?await call(action):await use(action);
      if(!result)return;
      if(action==='exportJob')return dialog('备份包已导出','<p class="archive-path">'+enc(result)+'</p><p>文件名和文本已通过敏感信息自检。作业包未加密，请核对原图中是否有个人信息，妥善保管。</p>',btn('close','完成','check','primary'));
      env.list=await call('list');
      return enter(result,'records');
    }
    case 'teacher':return teacherUI.action(...cmd.split(':').slice(1));
    case 'peer':return peerPanel.action(arg);
    case 'askSheet':return assistantUI.currentSheet();
    case 'assistant':return assistantUI.action(...cmd.split(':').slice(1));
    case 'portal':return window.portalRoute(arg,arg==='viewportMode'?{mode:cmd.split(':')[2]}:{id:Number(cmd.split(':')[2])});
    case 'ref':return materials.action(...cmd.split(':').slice(1));
    case 'close':return close();
    case 'go':return go(arg);
    case 'activeTask':{
      if(state.activity?.phase!=='audit')return go('run',state.activeId);
      const id=state.activeId;
      await go('records',id);
      if(d()?.id!==id||state.page!=='records')return;
      if(state.tab!=='review')Object.assign(state,cleanFilters(),{tab:'review'});
      refreshRecords();
      const anchor=stage.clientHeight<675||$('#peerPanel')?$('#auditTotals'):$('#recordsChart');
      anchor.scrollIntoView({block:'start',behavior:'instant'});
      return;
    }
    case 'back':case 'forward':return deskNav.move(action==='forward');
    case 'resumeJob':{
      if(busy())return;
      const target=cmd.split(':')[2];
      if(arg===d()?.id&&target===state.page)return close();
      await save();return enter(await call('get',{id:arg}),target);
    }
    case 'home':return go('home');
    case 'open':if(busy())throw Error('请先完成或停止当前批阅。');await save();return enter(await call('get',{id:arg}));
    case 'jobs':await save();env.list=await call('list');return showJobs(arg);
    case 'trash':if(await call('trash',{id:arg})){deskNav.remove(arg);if(arg===d()?.id){state.d=null;state.page='home';}env.list=await call('list');render();showJobs()}return;
    case 'new':await save();return call('openCloud',{key:state.cloud?.connected?'tasks':'login'});
    case 'create':await save();return enter(await call('create',{kind:arg}));
    case 'band':state.exact=null;state.range=arg==='all'?null:Number(arg);return refreshRecords();
    case 'score':{
      const n=Number(arg);
      if(state.range!==reviewRules.band(n,J().maxScore))state.range=null;
      state.exact=state.exact===n?null:n;
      return refreshRecords();
    }
    case 'level':state.level=arg;return refreshRecords();
    case 'queue':state.queue=arg;return refreshRecords();
    case 'unread':state.unread=!state.unread;return refreshRecords();
    case 'clearFilters':
      Object.assign(state,cleanFilters());$('#search').value='';
      $('#search').dispatchEvent(new Event('input',{bubbles:true}));return;
    case 'cleanLogs':return toast('已清理 '+await call('cleanLogs')+' 个诊断日志文件。成绩、原图与抽查记录均保留。');
    case 'clearTaskFilter':
      $('#undone').checked=false;$('#taskQuery').value='';
      $('#taskQuery').dispatchEvent(new Event('input',{bubbles:true}));$('#taskQuery').focus();return;
    case 'about':return about();
    case 'acct':return accountsUI.action(...cmd.split(':').slice(1));
    case 'refreshModels':return refreshModels(arg);
    case 'settings':return settings();
    case 'auth':return auth(arg);
    case 'cbTerms':return call('cbTerms',{privacy:arg==='privacy'});
    case 'cbSwitch':return auth('codebuddy',false,true);
    case 'authTerminal':return auth('doubao',true);
    case 'guide':return guide.entry(Number(arg));
    case 'rules':return ruleEditor.open();
    case 'auditRules':return ruleEditor.open(true);
    case 'preset':return guide.choose(arg);
    case 'modelHelp':return dialog('模型与思考强度'+(C().engine?' · '+names[C().engine]:''),guide.modelOptions(C()),btn('close','返回批阅设置','arrow-left','primary'),'model-choices');
    case 'restoreService':{
      const prior=originalService();
      if(!prior||busy())return;
      Object.assign(C(),prior);dirty();render();
      viewMotion.feedback($('.service-config'));
      return toast('已恢复本题的评分服务、模型和强度。抽查设置不变。');
    }
    case 'recommend':guide.recommend(arg);close();return render();
    case 'cloudAccount':return accountDialog(arg==='login');
    case 'askForget':return dialog('忘记本机保存的账号和密码',tip('当前登录仍然有效','移除自动阅卷保存的账号和密码，下次不再自动填入。如需同时退出智慧教育云，请选择「清除登录状态」。'),btn('settings','取消')+btn('forgetAccount','确认忘记','','danger'));
    case 'forgetAccount':await call('forgetCloudAccount',{profileId:state.cloud.profileId});state.cloud.remembered=false;settings();return toast('已忘记本机保存的账号和密码。');
    case 'askClear':return dialog('清除平台登录状态',tip('智慧教育云','仅清除当前教师的登录、网页数据和保存的账号密码。其他教师不受影响。已保存的作业和两个评分服务的登录状态不受影响。'),btn('settings','取消')+btn('clear','确认清除','','danger'));
    case 'clear':{
      const profileId=state.cloud.profileId;
      await save();await call('clearCloud',{profileId});
      deskNav.clear();
      if(online()){state.d=null;state.page='home';}
      state.taskQuery='';state.hist=null;close();render();
      return toast('已清除此教师的登录状态和本机保存的账号密码。');
    }
    case 'syncTasks':
      try{
        const tasks=await call('cloudList');
        if(env.platform==='android')return toast(tasks===null?'正在读取阅卷任务，加载后会自动同步。':
          tasks.length?'已同步 '+tasks.length+' 场考试。':'当前筛选下暂无考试，请核对学期和月份。');
        toast('已同步平台当前页的阅卷任务。');
      }catch(e){
        if(env.platform==='android')return toast(e.message);
        await call('openCloud',{key:'tasks'});
      }
      return;
    case 'pick':if(!await call('pickTask',{profileId:state.cloud.profileId,index:Number(arg),calm:calm()}))toast('当前页没有唯一匹配的考试，请在平台核对学期、月份和名称。');return;
    case 'cloud':{const profileId=state.cloud.profileId;await save();close();return call('openCloud',{key:arg,profileId});}
    case 'usePaper':case 'capture':{
      const profileId=state.cloud.profileId;
      await save();
      const id=action==='capture'&&online()&&state.page==='source'?d().id:undefined;
      const snap=await call('capture',{id,profileId});
      await enter(snap);
      if(!id)materials.captured();
      return;
    }
    case 'history':await save();state.hist=await use('history');state.onlyDiff=false;state.d=await use('get');render();return histDialog();
    case 'backHist':return state.hist?histDialog(true):close();
    case 'diff':state.onlyDiff=!state.onlyDiff;return histDialog();
    case 'histPaper':{
      if(!state.hist)throw Error('平台已断开，请重新登录。');
      historyTop=modal.querySelector('.dialog-main').scrollTop;
      return readSheets(historyPapers().findIndex(x=>x.id===state.hist.rows[arg].id),false,true);
    }
    case 'pilotRules':return pilotRules();
    case 'usePilot':{
      const r=recommendation(d().pilot);
      if(!r||busy()||!env.models[r.engine]?.includes(r.model)||!advice.efforts(r.engine,r.model,env.modelCatalog).includes(r.effort))return;
      const {engine,model,effort,batch,chunk,lanes,trialCount}=r;
      Object.assign(C(),{engine,model,effort,batch,chunk,lanes,trialCount});
      dirty();await save();await go('run');render();
      toast('已填入建议。核对后点「试评」，尚未发卷。');return;
    }
    case 'folder':return call('folder',{id:arg==='root'?undefined:d()?.id,what:arg});
    case 'select':case 'directory':{
      await save();const snap=await use(action);if(snap)await enter(snap);return;
    }
    case 'remove':await save();state.d=await use('remove',{file:filesView[arg].file});render();return;
    case 'paper':return inspect(filesView[arg]);
    case 'detail':return readSheets(Number(arg),false);
    case 'blind':return readSheets(0,true);
    case 'seen':return sheetReader?.seen();
    case 'foldNotes':return sheetReader?.fold();
    case 'quick':case 'scoreStep':{
      const field=$('#newScore')||$('#response');
      field.value=action==='quick'?arg:reviewRules.adjustScore(Number(field.value),Number(arg),{maxScore:Number(field.max),step:Number(field.step)});
      field.dispatchEvent(new Event('input',{bubbles:true}));return;
    }
    case 'checkScore':return sheetReader?.check();
    case 'checkPending':return use('start',{mode:'verify'});
    case 'sendScore':return sheetReader?.submit();
    case 'sheet':return arg==='toggle'?sheetReader?.toggle():sheetReader?.page(arg==='prev'?-1:1);
    case 'fit':case 'grow':case 'shrink':return viewMotion.magnify(action==='fit'?100:zoom+(action==='grow'?25:-25));
    case 'rubricFile':{
      const doc=await use('importRubric');if(!doc)return;
      state.pendingDoc=doc;
      return dialog('导入评分细则',tip(doc.exam+' · '+doc.question+' 题','共 '+doc.criteria.length+' 个评分项，满分 '+doc.maxScore+' 分。将替换当前题干、参考答案和评分细则。已绑定的题目信息会保留。'),btn('close','取消')+btn('applyDoc','导入','check','primary'));
    }
    case 'applyDoc':{
      const v=state.pendingDoc;close();
      if((d().sealed||d().binding)&&J().maxScore!==v.maxScore)throw Error('已绑定题目的满分与细则不一致。');
      const fixed=d().sealed||d().binding;
      state.d.job={...v,source:J().source,...(fixed?{exam:J().exam||v.exam,block:J().block,question:J().question,step:J().step,maxScore:J().maxScore}:{})};
      dirty();await go('rubric');return;
    }
    case 'addcrit':J().criteria.push({key:'',points:0,rule:''});dirty();render();[...stage.querySelectorAll('.criterion')].at(-1).querySelector('input').focus();return;
    case 'delcrit':J().criteria.splice(+arg,1);dirty();return render();
    case 'validate':if(!controls.validateRubric())return;await save(true);await go('run');toast('分值已核对。请先试评，核对给分和用时。');return;
    case 'run':return ask(arg);
    case 'start':return start(arg);
    case 'androidDim':case 'pauseAfterBatch':
      if(!androidGrading())return;
      await call(action);
      if(action==='pauseAfterBatch'){
        state.pausing=true;
        const button=$('[data-cmd="pauseAfterBatch"]');
        if(button){button.disabled=true;button.textContent='已请求暂停';}
        toast('本批完成并核对后暂停。');
      }
      return;
    case 'stop':await call('stop');toast('正在停止，已发出的提交仍需核对。');return;
    case 'jump':return viewMotion.jump(arg);
    case 'tab':return switchRecords(arg);
    case 'export':{
      const data=arg==='filtered'?{selection:rowsView.map(({id,batch,index})=>({id,batch,index})),trial:state.tab==='trial'}:{};
      await save();if(await use('export',{kind:arg,...data}))toast('文件已导出。');return;
    }
  }
}
document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-cmd]');if(!el||el.disabled||el.dataset.wait)return;
  el.dataset.wait='1';
  try{await command(el.dataset.cmd);}catch(err){toast(teacherText.problem(err.message));}
  finally{delete el.dataset.wait;}
});
document.addEventListener('input',e=>{
  const el=e.target,prop=el.dataset.bind;
  if(prop){
    const value=el.type==='number'||el.dataset.number?Number(el.value):el.value;
    if(['settings.engine','settings.model','settings.effort'].includes(prop)){
      guide.pick(prop.split('.')[1],value);render();
      stage.querySelector('[data-bind="'+prop+'"]')?.focus({preventScroll:true});return;
    }
    set(prop,value);
    if($('#total')&&prop.endsWith('.points'))$('#total').innerHTML=total();
    if(prop.startsWith('settings.'))updatePlan();
    if(prop==='settings.limit'){render();viewMotion.arrive($('.range-grid'));}
  }
  if(el.id==='newScore')sheetReader?.invalidate();
  if(el.id==='confirmPhrase')sheetReader?.validate(el);
  if(el.id==='auditAtLimit')set('settings.auditAtLimit',el.checked);
  if(el.id==='consent')modal.querySelector('[data-cmd^="start:"]').disabled=!el.checked;
  if(el.id==='taskQuery'||el.id==='undone'){state.taskQuery=$('#taskQuery').value;state.undone=$('#undone').checked;viewMotion.replace($('#tasksTable'),onlineTable());}
  if(el.id==='search'){state.filter=el.value;return refreshRecords();}
  if(el.id==='taskQuery')controls.matchCount(el);
  if(el.id==='undone')controls.matchCount($('#taskQuery'));
  if(el.id==='resident'){
    el.disabled=true;
    call('resident',{enabled:el.checked}).then(enabled=>{env.resident=enabled;}).catch(err=>{
      el.checked=!!env.resident;toast(err.message);
    }).finally(()=>{el.disabled=false;});
  }
  if(el.id==='calm'){
    document.body.classList.toggle('calm',el.checked);
    if(el.checked)viewMotion.stop();
    localStorage.setItem('calm',el.checked?'1':'0');}
});
document.addEventListener('keydown',e=>{
  if(modal.open||$('#writingDesk').open||e.defaultPrevented||e.isComposing)return;
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&!e.target.closest('input,textarea,[contenteditable="true"]')){
    e.preventDefault();command('assistant').catch(e=>toast(teacherText.problem(e.message)));return;
  }
  if(!$('#embedded').hidden){if(e.key==='Escape')window.portalRoute('work');return;}
  if(e.metaKey||e.ctrlKey){
    if(e.key==='s'){e.preventDefault();save().then(()=>toast('已保存到本机。')).catch(e=>toast(teacherText.problem(e.message)));}
    if(e.key==='o'||e.key==='n'&&!busy()){e.preventDefault();command(e.key==='o'?'jobs':'new').catch(e=>toast(teacherText.problem(e.message)));}
  }
});
const canDrop=()=>supports('drop')&&!busy()&&!modal.open&&!$('#writingDesk').open&&(state.page==='source'&&d()?.kind==='local'&&!d().sealed);
document.ondragover=e=>{e.preventDefault();if(canDrop())$('#drop').hidden=false};
document.ondragleave=e=>{if(!e.relatedTarget)$('#drop').hidden=true;};
document.ondrop=async e=>{
  e.preventDefault();$('#drop').hidden=true;
  if(modal.open&&modal.classList.contains('materials'))return;
  if(!canDrop())return;
  const files=[...e.dataTransfer.files];
  try{
    await save();const r=await desk.drop(d()?.id,files);if(r.error)throw Error(r.error);await enter(r.value);
  }catch(err){toast(teacherText.problem(err.message));}
};
let artFrame;
stage.addEventListener('pointermove',e=>{
  if(calm()||state.page!=='home'||modal.open)return;
  cancelAnimationFrame(artFrame);
  artFrame=requestAnimationFrame(()=>{
    const art=$('.welcome-art img');if(!art||calm())return;
    art.style.setProperty('--x',(e.clientX/innerWidth-.5)*10+'px');
    art.style.setProperty('--y',(e.clientY/innerHeight-.5)*7+'px');
  });
},{passive:true});
stage.addEventListener('pointerleave',()=>{
  cancelAnimationFrame(artFrame);
  const art=$('.welcome-art img');
  if(art){art.style.removeProperty('--x');art.style.removeProperty('--y');}
});
new ResizeObserver(()=>{
  document.documentElement.style.setProperty('--dock-space',(dock.offsetHeight+parseFloat(getComputedStyle(dock).marginBottom))+'px');
  if(!dock.hidden)renderDock();
}).observe(dock);
let brainRefresh=0,brainFocus;
async function onDeskEvent({type,data}){
  if(type==='brain')return assistantUI.event(data);
  if(type==='jobUpdated'){
    const request=++brainRefresh;
    // A tool may save the new job before the renderer has finished selecting it.
    if(data.select)brainFocus=data.id;
    const id=brainFocus||data.id;
    const [list,snapshot]=await Promise.all([call('list'),call('get',{id})]);
    if(request!==brainRefresh)return;
    env.list=list;
    if(!state.dirty&&(brainFocus||id===d()?.id)){
      if(id!==d()?.id)Object.assign(state,{page:'source',hist:null,tab:'formal',...cleanFilters()});
      state.d=snapshot;changeId++;
      sheetReader?.sync();
    }
    brainFocus=null;
    render();return;
  }
  if(type==='modelsUpdated')return updateModels(data);
  if(type==='showProgress')return state.activeId?command('activeTask'):go(d()?'run':'home');
  if(type==='usageChanged'){
    await accountsUI.refresh();
    return assistantUI.syncModels();
  }
  if(type==='navigateHistory')return deskNav.handleBack(data==='forward');
  if(type==='windowFullscreen'){document.body.classList.toggle('fullscreen',!!data);return;}
  if(type==='cloud'){integratedCloud.update(data);updateShortcut();return;}
  if(type==='showCloud'&&!busy()&&!modal.open&&!$('#writingDesk').open)return command('cloud:resume');
  if(type==='terminal'){term?.write(data);return;}
  if(type==='loginQr'&&modal.open&&$('#qrBox')){
    const cb=$('#qrBox').dataset.engine==='codebuddy';
    $('#qrBox').innerHTML=cb?'<img alt="CodeBuddy 官方微信授权二维码" draggable="false">':'<img alt="豆包官方登录二维码">';
    if(cb)$('#qrInfo').textContent='请用微信扫一扫，在手机上核对并确认授权给 CodeBuddy CLI。二维码失效时可重新获取。';
    $('#qrBox img').src=data;
    return;
  }
  if(type==='authEnd'){
    if(modal.open&&$('#qrBox')){
      $('#qrBox').innerHTML=I(data===0?'circle-check':'circle-alert');
      const cb=$('#qrBox').dataset.engine==='codebuddy';
      if(cb){
        $('#qrAgreement').hidden=true;
        if(data===0)modal.querySelector('.dialog-foot').innerHTML=(env.account?.active?.mode==='api'?btn('acct:use:qr','启用扫码账号','','primary'):'')+btn('cbSwitch','切换账号','refresh-cw')+btn('settings','返回设置','arrow-left','primary');
      }
      viewMotion.arrive($('#qrBox'));
      $('#qrTitle').textContent=data===0?(cb?'CodeBuddy':'豆包')+' 已登录':'登录未完成';
      $('#qrInfo').textContent=data===0&&cb&&env.account?.active?.mode==='api'?'当前仍使用 API 档案。要使用微信登录，请点「启用扫码账号」。':data===0?'请回到「批阅工作台」，选好模型后点「测试识图」。':cb?'授权未完成或二维码已失效。请检查网络后重新获取。':'请检查网络和授权状态，再次获取二维码或使用备用扫码。';
      return;
    }
    if($('#termStatus'))$('#termStatus').textContent=data===0?'登录窗口已结束，可进行测试识图。':'官方登录已结束，请核对账号状态或重试。';
    return;
  }
  if(type==='notice')return toast(data);
  if(type==='cloudLinked'){
    if(d()?.id===data.id)d().cloudProfileId=data.profileId;
    teacherUI.sync();return;
  }
  if(type==='cloudProfiles'){
    state.teachers=data;
    teacherUI.sync();return;
  }
  if(type==='online'){
    const switched=state.cloud?.profileId!==data.profileId;
    const prior=state.cloud?.paper;
    if(data.syncMessage&&!data.loading&&data.syncMessage!==state.cloud?.syncMessage&&!deskNav.cloudOpen())toast(data.syncMessage);
    state.cloud=data;
    integratedCloud.online();
    if(switched){
      if(modal.open&&!modal.classList.contains('assistant'))close();
      state.taskQuery='';state.undone=false;
    }
    teacherUI.sync();
    if(switched||!data.connected){state.hist=null;materials.reset();}
    if(state.page==='home'&&!busy())render();
    if(!switched&&data.paper && data.paper.binding!==prior?.binding&&!busy()&&
       !(deskNav.cloudOpen()&&env.platform==='android')){
      if(d()&&!modal.open&&!$('#writingDesk').open){
        await save();
        if(state.cloud!==data)return;
        const match=online()&&d().binding===data.paper.binding&&d().cloudProfileId===data.profileId;
        dialog('已识别在线题块',paperCard(false)+sm+'<p class="sub">关联后将核对考试、题号与进度，不会自动领卷或提交。</p>',btn('close','稍后处理')+btn('usePaper',match?'继续批阅':'关联并查看','check','primary'));
      }
    }
    return;
  }
  if(type==='capture'){if(data!==state.cloud.profileId||$('#writingDesk').open)return;
    if(modal.open&&modal.classList.contains('materials'))return toast('请先完成或关闭当前材料窗口。');return command('usePaper');}
  if(type==='started'){
    setActive(data);
    render();sheetReader?.sync(true);
    assistantUI.meter();
    return;
  }
  if(type==='line'){
    state.logs.push(data);if(state.logs.length>160)state.logs.shift();
    const box=$('#live');if(!currentTask()||!box)return;
    data=teacherText.line(data);if(!data)return;
    box.querySelector('.empty-log')?.remove();
    const follow=box.scrollHeight-box.scrollTop-box.clientHeight<25;
    const el=document.createElement('div');el.textContent=data;box.append(el);
    if(box.children.length>160)box.firstChild.remove();
    if(follow){box.scrollTop=box.scrollHeight;viewMotion.feedback(el);}
  }
  if(type==='activity'&&busy()){
    const saved=data.phase==='audit'&&(state.activity?.phase!=='audit'||data.completed!==state.activity.completed);
    updateMeter(data);assistantUI.meter();
    // Refresh the visible results only at saved batch boundaries, never per rating.
    if(saved&&state.page==='records'&&currentTask()&&!state.dirty){
      const version=++liveRefresh;
      const snapshot=await use('get');
      if(version===liveRefresh&&state.page==='records'&&currentTask()&&snapshot.id===d().id&&!state.dirty){
        state.d=snapshot;refreshRecords();sheetReader?.sync();
      }
    }
    return;
  }
  if(type==='progress'&&currentTask()){
    Object.assign(d(),data);assistantUI.meter();
    updatePlan();
    if($('#confirmedCount'))$('#confirmedCount').textContent='本题已阅 '+data.count+' / '+data.total+' 份';
    const n=pct(data.count,data.total);
    if(state.page==='run'&&stage.querySelector('#percent')){$('#percent').textContent=n+'%';$('#progressbar').style.transform='scaleX('+n/100+')';$('#progressText').textContent='已阅 '+data.count+' / '+data.total+' 份';}
  }
  if(type==='question'){
    const job=await call('get',{id:state.activeId});
    if(currentTask()&&!state.dirty)state.d=job;
    questionDialog(data,job);
  }
  if(type==='finished'){
    if(data.id!==state.activeId)return;
    if(data.ok&&!data.paused&&!data.cancelled&&tracking()&&state.activity&&$('#taskMeter')){
      const complete={...state.activity,percent:100,stage:modes[data.mode]+'完成',detail:data.mode==='trial'?'已保存试评，未提交成绩':'结果已保存'};
      updateMeter(complete);
      // Let the last real event paint before moving to the results screen.
      if(!calm())await new Promise(resolve=>setTimeout(resolve,420));
      if(state.activity!==complete)return; // The bridge may have started another task.
    }
    liveRefresh++;
    state.active=null;state.activeId=null;state.activity=null;
    if($('#response'))close();
    env.list=await call('list');
    if(data.id===d()?.id&&!state.dirty){
      const snapshot=await use('get');
      if(data.id===d()?.id&&!state.dirty)state.d=snapshot;
    }
    if(busy())return;
    assistantUI.meter();
    if(data.id===d()?.id&&data.ok&&state.hist&&['teacher','verify'].includes(data.mode)){
      const local=new Map(d().rows.map(r=>[r.id,r]));
      for(const h of state.hist.rows){
        const r=local.get(h.id);
        if(r?.teacher&&!r.teacher.pending)h.score=h.local=r.score;
      }
      if(modal.open&&modal.querySelector('.history-roll')){
        historyTop=modal.querySelector('.dialog-main').scrollTop;
        histDialog(true);
      }
    }
    sheetReader?.sync(true,data);
    if(data.id===d()?.id&&state.page==='run'&&data.ok&&!data.cancelled&&['trial','once','full','audit','teacher','recalculate'].includes(data.mode)){
      deskNav.remember();state.page='records';state.tab=data.mode==='trial'?'trial':data.mode==='audit'||data.mode==='teacher'?'review':'formal';Object.assign(state,cleanFilters());render(true);
    }else render();
    state.ruleProposal=null;
    if(data.interruption&&data.id===d()?.id)return accountsUI.interruption(data);
    toast(data.paused?'已暂停阅卷。':data.cancelled?'已取消，原规则和成绩不变。':data.ok?modes[data.mode]+'已完成'+(data.mode==='trial'?'，未提交成绩。':'。'):teacherText.problem(data.error));
  }
}
(async()=>{
  state.cloud=await call('online');env=await call('init');state.teachers=await call('cloudProfiles');
  if(env.active)setActive(env.active);
  desk.listen(e=>onDeskEvent(e).catch(err=>toast(teacherText.problem(err.message))));
  document.body.classList.toggle('mac',env.platform==='darwin');
  document.body.classList.toggle('fullscreen',!!env.fullscreen);
  document.body.classList.toggle('calm',localStorage.getItem('calm')==='1');
  if(env.active){state.d=await call('get',{id:env.active.id});state.page='run';}
  render();
  viewMotion.arrive(stage,0);
  if(currentTask()&&env.active?.question)questionDialog(env.active.question);else guide.first();
})().catch(e=>{stage.textContent=e.message;});
