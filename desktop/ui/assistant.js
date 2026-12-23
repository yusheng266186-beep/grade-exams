'use strict';
// Only the fixed tags below become HTML. Protect code and math before splitting table cells or emphasis.
function brainMarkdown(source){
  const tokens=[];
  const keep=html=>'\0'+(tokens.push(html)-1)+'\0';
  const text=enc(source).replace(/\0/g,'').replace(/\r\n?/g,'\n')
    .replace(/^ *\x60{3}[^\n]*\n([\s\S]*?)(?:^ *\x60{3} *$|(?![\s\S]))/gm,(_,code)=>keep('<pre><code>'+code+'</code></pre>'))
    .replace(/\x60([^\x60\n]+)\x60|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$\n]+\$|\\\|/g,
      (v,code)=>keep(code!==undefined?'<code>'+code+'</code>':v==='\\|'?'|':v));
  const inline=s=>s.replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>').replace(/\*([^*\n]+)\*/g,'<em>$1</em>')
    .replace(/(^|[\s(（])_([^_\n]+)_(?=$|[\s)），。])/g,'$1<em>$2</em>');
  const cells=line=>line.trim().replace(/^\||\|$/g,'').split('|').map(v=>v.trim());
  const lines=text.split('\n'),out=[];
  let list='',paragraph=[];
  function flush(){
    if(paragraph.length)out.push('<p>'+paragraph.join('\n')+'</p>');
    paragraph=[];
    if(list)out.push('</'+list+'>');
    list='';
  }
  for(let i=0;i<lines.length;i++){
    const line=lines[i],title=/^ *(#{1,4})\s+(.+)/.exec(line),item=/^\s*(?:([-+*])|\d+[.)])\s+(.+)/.exec(line);
    if(!line.trim()){flush();continue;}
    const token=/^\0(\d+)\0$/.exec(line);
    if(token&&tokens[token[1]].startsWith('<pre>')){flush();out.push(line);continue;}
    if(title){
      flush();const h='h'+title[1].length;
      out.push('<'+h+'>'+inline(title[2])+'</'+h+'>');continue;
    }
    if(item){
      const tag=item[1]?'ul':'ol';
      if(list!==tag){flush();list=tag;out.push('<'+tag+'>');}
      out.push('<li>'+inline(item[2])+'</li>');continue;
    }
    if(line.includes('|')&&lines[i+1]?.includes('|')&&cells(lines[i+1]).every(c=>/^:?-+:?$/.test(c))){
      flush();
      const row=(str,tag)=>'<tr>'+cells(str).map(c=>'<'+tag+'>'+inline(c)+'</'+tag+'>').join('')+'</tr>';
      out.push('<div class="brain-table"><table><thead>'+row(line,'th')+'</thead><tbody>');
      i++;
      while(lines[i+1]?.includes('|'))out.push(row(lines[++i],'td'));
      out.push('</tbody></table></div>');continue;
    }
    if(list)flush();
    paragraph.push(inline(line));
  }
  flush();
  return out.join('').replace(/\0(\d+)\0/g,(_,i)=>tokens[i]);
}
const assistantUI=(()=>{
  const narrow=()=>matchMedia('(max-width: 820px)').matches;
  const core=assistantCore,lib=assistantLibrary;
  const routes={...lib.routes,tasks:'syncTasks',login:'cloud:login',guide:'guide:0',settings:'settings',run:'go:run',rubric:'go:rubric',source:'go:source',
    material:'ref:open',capture:'capture',rules:'rules',auditRules:'auditRules',history:'history',stop:'stop',
    exportTrial:'export:trial',exportScores:'export:formal',exportReport:'export:report'};
  const modesAllowed=['calibrate','void','trial','once','full','audit','teacher','revision','recalculate','verify','check','probe'];
  const tabs={pending:'pending',issues:'issue',results:'trial',records:'formal',difference:'difference',review:'review'};
  const common=['paper','status','recommend','reference','recovery','more'];
  const intents={
    solutions:['深化一题多解','请读取本题材料，补充等价解法、合理跳步和前置错步的给分边界，核对各分项和满分。'],
    gaps:['分析高分差卷','请统计本题分数分布，找出初评分差最大的答卷。逐页看原图和评语，说明争议点与复核建议。'],
    speed:['测最优并发','请实测本题带图并发，给出安全并发数和每批份数建议。']
  };
  const welcome=['file','tasks','jobs','login','service','more'];
  const newRoom=id=>({id,items:[],draft:'',sources:[]});
  let room=newRoom();
  let session=null,serial=0,config={},reply,frame;
  const visible=s=>s&&s===session&&modal.open&&modal.classList.contains('assistant');
  const taskName=()=>!d()?'还没有选择作业':(J().exam||'未命名作业')+(J().question?' · 第 '+J().question+' 题':'');
  const choice=k=>core.actions[k]||({more:'全部操作',writeDraft:'写入细则草稿',clearPages:'移除材料',clear:'清空对话',doubao:'登录豆包',codebuddy:'登录 CodeBuddy',retry:'重新提问',apply:'确认应用',write:'替换参考答案草稿',connect:'重新连接平台',local:'在本机处理',open:'打开作业夹'})[k];
  const available=k=>lib.available(k,env)&&(k!=='restoreService'||services().length===2||!!originalService());
  function setup(){
    const engine=[config.engine,d()?.settings.engine,...services()].find(k=>services().includes(k)&&env.models[k]?.length);
    if(!engine)return null;
    const preferred=config.engine?config:d()?.settings||{};
    return advice.selection(preferred,'engine',engine,env.models,env.modelCatalog);
  }
  const version=()=>JSON.stringify([d()?.id,d()?.updated,d()?.count,d()?.pendingCount,d()?.pilot?.id,changeId,state.active,state.activeId]);
  function quick(){
    const keys=!d()?welcome:busy()||!setup()?common:['solutions','gaps','speed','status','paper','more'];
    return keys.map(k=>btn('assistant:quick:'+k,intents[k]?.[0]||choice(k),'','small',!!reply)).join('');
  }
  function resizeInput(){
    const box=$('#assistText');
    if(!box)return;
    const before=box.offsetHeight;
    box.style.height='0px';
    box.style.height=box.scrollHeight+'px';
    if(!box.value&&before>box.offsetHeight&&!calm())box.animate([{height:before+'px'},{height:box.offsetHeight+'px'}],{duration:150,easing:'ease-out'});
  }
  function restore(id,messages){
    const images=new Map(room.items.filter(q=>q.images?.length).map(q=>[q.turnId,q.images]));
    if(room.id!==id)room=newRoom(id);
    const user=m=>({key:++serial,me:true,text:m.text,tag:m.attachments?.join(' · '),turnId:m.turnId,images:images.get(m.turnId)});
    const bot=m=>({key:++serial,text:m.text,tools:Object.fromEntries((m.steps||[]).map((v,i)=>[v.toolId??i,v])),cards:[]});
    room.items=(messages||[]).map(m=>m.role==='user'?user(m):bot(m));
    if(!config.busy)reply=null;
    else if(config.current&&config.current.id===id){
      if(reply?.turnId!==config.turnId){
        reply={...bot(config.current),turnId:config.turnId,cards:config.confirmations||[],user:user(config.current.user)};
      }
      room.items.push(reply.user,reply);
    }
  }
  async function switchRoom(s,id){
    const revision=++s.revision;
    s.loading=true;
    try{
      const [messages,cfg]=await Promise.all([call('brainHistory',{id}),call('brainState')]);
      if(!visible(s)||s.revision!==revision||d()?.id!==id)return;
      config=cfg||{};
      restore(id,messages);
      s.room=room;s.sources=room.sources;
      $('#assistText').value=room.draft;resizeInput();
      $('.assist-quick').innerHTML=quick();
      if(room.items.length)draw();else intro();
    }finally{if(s.revision===revision)s.loading=false;}
  }
  function syncModels(){
    if(!visible(session))return;
    const cfg=setup();
    const select=(key,title,list,label=k=>k)=>'<select aria-label="'+title+'" data-brain="'+key+'" '+(reply||!cfg?'disabled':'')+'>'+
      list.map(k=>'<option value="'+enc(k)+'" '+(cfg?.[key]===k?'selected':'')+'>'+enc(label(k))+'</option>').join('')+'</select>';
    const el=$('#brainControls');
    const engines=services().filter(k=>env.models[k]?.length);
    el.classList.toggle('single-service',engines.length===1);
    el.innerHTML=cfg?select('engine','服务',engines,k=>narrow()?names[k].replace(' CLI',''):names[k])+
      select('model','模型',env.models[cfg.engine])+select('effort','思考档位',advice.efforts(cfg.engine,cfg.model,env.modelCatalog)):'<small>离线模式 · 仍可使用本机指令</small>';
    el.onchange=async e=>{
      const next=advice.selection(cfg,e.target.dataset.brain,e.target.value,env.models,env.modelCatalog);
      try{config=await call('brainConfig',next);}
      catch(e){toast(e.message);}
      syncModels();
    };
    $('#brainAuto').checked=!!config.autoApprove;
    $('#brainFold').textContent=modal.classList.contains('brain-compact')?(config.autoApprove?'全自动 · 设置':'设置'):'收起设置';
    $('.assist-privacy').textContent=cfg?'消息、附件和按需读取的作业资料将发送给 '+accountsUI.recipient(cfg.engine)+'。'+(config.autoApprove?'云端提交和改分将自动执行。':'云端提交和改分前会请你确认。'):'可查进度、查看答卷或打开作业夹。';
    $('#brainSubmit').innerHTML=reply?btn('assistant:cancel','停止','','small'):cfg?btn('assistant:ask','发送','','small primary',session.processing):'';
  }
  function meter(){
    if(!session||!visible(session))return;
    if(session.busy!==busy()){
      session.busy=busy();
      $('.assist-quick').innerHTML=quick();
    }
    if(session.id!==d()?.id){
      session.id=d()?.id;
      switchRoom(session,session.id).catch(e=>toast(e.message));
    }
    $('#brainTopic').textContent=taskName();
    const x=d(),a=state.activity;
    const el=$('#assistMeter');
    if(!el)return;
    el.textContent=!x?'选择考试或打开作业夹后，就能查看进度。':
      (currentTask()?(modes[state.active]||'运行中')+' · '+(a?.stage||'准备中')+' '+(a?.percent||0)+'%':'已阅 '+(x.count||0)+' / '+(x.total??'—')+' 份')+
      '　·　已试评 '+x.trials.length+' 份'+(x.pendingCount?'　·　待核对 '+x.pendingCount+' 份':'');
  }
  function fitChat(box){
    const viewport=env.platform==='android'?window:window.visualViewport,log=modal.querySelector('.dialog-main');
    function follow(){log.scrollTop=log.scrollHeight;}
    function resize(){
      if(!narrow()||!viewport)return;
      if(viewport!==window){
        modal.style.setProperty('--chat-height',viewport.height+'px');
        modal.style.setProperty('--chat-top',viewport.offsetTop+'px');
      }
      modal.classList.toggle('short-chat',(viewport===window?innerHeight:viewport.height)<530);
    }
    function fold(compact){
      modal.classList.toggle('brain-compact',compact);
      $('#brainFold').setAttribute('aria-expanded',String(!compact));
      syncModels();
    }
    $('#brainFold').onclick=()=>{
      const compact=!modal.classList.contains('brain-compact');
      fold(compact);
      if(!compact)log.scrollTop=0;
    };
    box.onfocus=()=>{
      if(!narrow())return;
      fold(true);follow();
    };
    const observer=new ResizeObserver(()=>{if(narrow()&&document.activeElement===box)follow();});
    observer.observe(log);
    viewport?.addEventListener('resize',resize);
    viewport?.addEventListener('scroll',resize);
    resize();
    return ()=>{
      observer.disconnect();
      viewport?.removeEventListener('resize',resize);
      viewport?.removeEventListener('scroll',resize);
      modal.style.removeProperty('--chat-height');
      modal.style.removeProperty('--chat-top');
    };
  }
  async function open(){
    const id=d()?.id;
    const [cfg,messages]=await Promise.all([call('brainState'),call('brainHistory',{id})]);
    if(d()?.id!==id)return open();
    config=cfg||{};
    restore(id,messages);
    const mobile=env.platform==='android';
    const foot=`<div class="assist-quick">${quick()}</div>
      <div id="assistFiles" hidden></div><div class="assist-entry">
      <textarea id="assistText" spellcheck="false" aria-label="消息" placeholder="拖入试题、答案或手写解析，告诉我怎么批…"></textarea>
      <input type="file" hidden multiple id="brainFile" accept="image/png,image/jpeg,image/webp,.pdf,.docx,.txt,.md">
      <input type="file" hidden id="brainCamera" accept="image/*" capture="environment">
      <div class="assist-actions"><div class="actions">${btn('assistant:upload',mobile?'选文件/相册':'附件',mobile?'folder-open':'paperclip','small')+
        (mobile?btn('assistant:camera','拍照发题/答案','camera','small'):'')}</div>
      <div class="actions">${btn('assistant:send','本机处理','','small')}<span id="brainSubmit"></span></div></div>
      </div><small class="assist-privacy"></small>`;
    let cleanup;
    dialog('AI 阅卷大脑',`<div class="assist-topic" id="brainSettings"><div id="brainControls"></div>
      <div class="spread"><span class="ellipsis" id="brainTopic"></span><label class="row"><input type="checkbox" id="brainAuto">全自动执行</label></div>
      <small id="assistMeter" role="status"></small></div><div id="assistLog" role="log" aria-label="对话"></div>`,foot,'drawer assistant',()=>{
      cleanup?.();assistantReader.close();session=null;modal.ondrop=modal.ondragover=modal.onpaste=null;
    });
    const s=session={room,id,busy:busy(),revision:0,sources:room.sources};
    const box=$('#assistText');box.value=room.draft;
    if(mobile)box.placeholder='输入问题，或拍照添加试题和答案…';
    box.oninput=()=>{room.draft=box.value;resizeInput();};
    box.onkeydown=e=>{
      if(e.key!=='Enter'||e.shiftKey||e.isComposing||e.keyCode===229)return;
      e.preventDefault();if(!reply)action(setup()&&!e.ctrlKey&&!e.metaKey?'ask':'send');
    };
    $('#brainAuto').onchange=async e=>{
      try{config=await call('brainConfig',{autoApprove:e.target.checked});}
      catch(e){toast(e.message);}
      syncModels();
    };
    function attachFiles(files){
      if(reply||s.processing)return;
      for(const file of files){
        if(!/\.(?:png|jpe?g|webp|pdf|docx|txt|md)$/i.test(file.name)||file.size>40*1024*1024){toast('请选择 40 MB 以内的图片、PDF、DOCX、TXT 或 MD。');continue;}
        const source={file,title:file.name,pages:[]};
        room.sources.push(source);
        if(/\.(?:png|jpe?g|webp)$/i.test(file.name))source.preview=preview(source).catch(()=>{});
      }
      draw();box.focus();
    }
    $('#brainCamera').onchange=$('#brainFile').onchange=e=>{attachFiles(e.target.files);e.target.value='';};
    modal.ondragover=e=>e.preventDefault();
    modal.ondrop=e=>{e.preventDefault();e.stopPropagation();attachFiles(e.dataTransfer.files);};
    modal.onpaste=e=>{
      const data=e.clipboardData;
      const files=data?.files?.length?Array.from(data.files):Array.from(data?.items||[],item=>item.getAsFile());
      const images=files.filter(file=>file&&/^image\/(png|jpe?g|webp)$/i.test(file.type));
      if(!images.length)return;
      e.preventDefault();
      attachFiles(images.map((file,i)=>/\.(png|jpe?g|webp)$/i.test(file.name)?file:
        new File([file],'截图-'+(room.sources.length+i+1)+'.'+file.type.split('/')[1],{type:file.type})));
    };
    modal.querySelector('.dialog-head').lastElementChild.insertAdjacentHTML('beforebegin',
      '<button id="brainFold" class="small" aria-controls="brainSettings" aria-expanded="true">收起设置</button>'+btn('assistant:clear','新建对话','','quiet small'));
    cleanup=fitChat(box);
    resizeInput();
    if(!room.items.length)intro();else draw();
    if(!narrow())box.focus({preventScroll:true});
  }
  function intro(){
    const hint=env.platform==='android'?'可以直接拍照或从相册选图。':'回车发送，Shift + 回车换行。';
    add('上传试题和答案，我可以整理多种解法、编写评分细则，也能查看原卷、试评或调整批阅设置。'+hint,d()?['trial','results','jobs']:['open','tasks']);
  }
  const labels={get_app_state:'查看服务与任务',list_jobs:'查看作业夹',get_job_detail:'读取作业详情',list_cloud_tasks:'同步云任务',
    pick_cloud_task:'定位云任务',capture_cloud_paper:'关联题目',list_accounts:'查询额度',switch_codebuddy_account:'切换账号',
    parse_material_files:'解析材料',update_rubric:'更新评分细则',update_settings:'更新批阅设置',query_papers:'查询答卷',
    get_paper_image_paths:'读取原图',get_peer_stats:'对比同组均分',run_probe_concurrency:'测试并发',start_job_mode:'启动任务',
    set_teacher_score:'教师定分',control_running_task:'控制批阅任务',select_or_create_job:'切换作业',cloud_manage:'查看云端页面与入口',
    get_cloud_history:'核对平台成绩',get_score_distribution:'统计分数分布',mark_paper_reviewed:'标记人工复核',
    get_run_logs:'读取运行日志',refresh_models:'刷新模型目录',manage_codebuddy_accounts:'管理 CodeBuddy 账号',
    read_job_materials:'读取题目与样卷',batch_teacher_scores:'批量教师定分',export_workspace_file:'导出作业文件'};
  function steps(q){
    const list=Object.values(q.tools||{});
    if(!list.length&&!q.thought)return '';
    const done=list.filter(t=>t.status==='completed').length,failed=list.filter(t=>t.status==='failed').length;
    const status=failed?'失败 '+failed+' 项':done<list.length?'执行中':list.length?'已完成':'思考过程';
    const summary=narrow()?(list.length?'工具 · '+done+'/'+list.length+' '+status:status):'工作步骤 · '+list.length;
    return '<details class="brain-steps" '+(q.expanded?'open':'')+'><summary>'+summary+'</summary>'+
      (q.thought?'<p>'+enc(q.thought)+'</p>':'')+list.map(v=>{
        const key=v.name?.split(/__|[.:/]/).at(-1);
        let title=labels[key]||v.name||'调用工具';
        if(key==='get_paper_image_paths'&&v.number)title='查看第 '+v.number+' 份原图';
        if(key==='start_job_mode'&&modes[v.mode])title=modes[v.mode];
        return '<div>'+(v.status==='completed'?'✓ ':v.status==='failed'?'✗ ':'⏳ ')+enc(title)+
          '<small>'+enc(v.summary)+'</small></div>';
      }).join('')+'</details>';
  }
  function cards(q){
    return (q.cards||[]).map(c=>'<section class="brain-confirm"><strong>'+enc(c.title)+'</strong><p>'+enc(c.detail)+'</p>'+
      (c.answer?enc(c.answer):actions(btn('assistant:allow:'+c.confirmId,'允许执行','','small primary'),btn('assistant:deny:'+c.confirmId,'取消','','small')))+'</section>').join('');
  }
  function answer(q){
    return steps(q)+'<div class="brain-text">'+brainMarkdown(q.text)+'</div>'+cards(q)+(q===reply?'<small class="brain-live">'+(q.cards.some(c=>!c.answer)?'等待确认':'正在处理…')+'</small>':'');
  }
  function paint(q){
    const el=$('#brain-'+q.key);
    if(!el)return;
    el.innerHTML=answer(q);
    const details=el.querySelector('details');
    if(details)details.ontoggle=()=>q.expanded=details.open;
    if(q!==reply||/[\$]|\\[)\]]/.test(q.text))typeset(el.querySelector('.brain-text'));
  }
  function draw(){
    if(!visible(session))return;
    const pending=!!reply;
    $('#assistFiles').hidden=!room.sources.length;
    $('#assistFiles').innerHTML=room.sources.map((v,i)=>'<div>'+
      (v.thumbnail?'<img alt="" src="'+enc(v.thumbnail)+'">':'')+'<span class="ellipsis">'+enc(v.file?v.title:assistantReader.describe(v))+'</span>'+btn('assistant:detach:'+i,'','x','quiet icon small',pending,'移除此项')+'</div>').join('');
    $('#assistLog').innerHTML=room.items.map(q=>{
      if(q.tools)return '<article class="assist-msg" id="brain-'+q.key+'"></article>';
      const list=q.changes?.length?'<div class="assist-diff">'+q.changes.map(([k,a,b])=>'<div><span>'+enc(k)+'</span><del>'+enc(a)+'</del><strong>→　'+enc(b)+'</strong></div>').join('')+'</div>':'';
      const buttons=q.steps?.map((k,i)=>btn('assistant:act:'+q.key+':'+i,q.titles?.[i]||choice(k),'','small'+(i===0?' primary':''),pending||q.done)).join('')||'';
      const images=q.images?.map((v,i)=>'<button class="brain-thumb" aria-label="放大第 '+(i+1)+' 张图片" data-cmd="assistant:zoom:'+q.key+':'+i+'"><img src="'+enc(v.thumbnail||v.src)+'" alt="附件预览"></button>').join('')||'';
      return `<article class="assist-msg ${q.me?'mine':''}">${q.tag?'<small>'+enc(q.tag)+'</small>':''}${images?'<div class="brain-images">'+images+'</div>':''}<p>${enc(q.text)}</p>${list}${q.directory?mapHtml():''}${buttons?'<div class="actions">'+buttons+'</div>':''}</article>`;
    }).join('');
    room.items.filter(q=>q.tools).forEach(paint);
    const el=modal.querySelector('.dialog-main');el.scrollTop=el.scrollHeight;
    for(const el of modal.querySelectorAll('.assist-quick button,[data-cmd="assistant:send"],[data-cmd="assistant:upload"],[data-cmd="assistant:camera"]'))el.disabled=pending;
    syncModels();meter();
  }
  function event(e){
    const q=reply;
    if(!q||q.turnId&&q.turnId!==e.turnId)return;
    q.turnId=e.turnId;
    if(e.type==='chunk')q.text+=e.text;
    if(e.type==='thought')q.thought=(q.thought||'')+e.text;
    if(e.type==='tool'){q.tools[e.toolId]=e;if(q.expanded===undefined)q.expanded=!narrow();}
    if(e.type==='confirm'){q.cards.push(e);if(!visible(session)||!room.items.includes(q))toast('阅卷大脑正在等待你的确认。');}
    if(['done','error'].includes(e.type)){
      for(const card of q.cards)card.answer||='已取消';
      if(e.message||e.cancelled)q.text+='\n'+(e.message||'已停止。');
      reply=null;draw();return;
    }
    if(!frame)frame=requestAnimationFrame(()=>{
      frame=null;
      if(!visible(session)||reply!==q)return;
      const el=modal.querySelector('.dialog-main'),follow=el.scrollHeight-el.scrollTop-el.clientHeight<65;
      paint(q);if(follow||q.cards.some(c=>!c.answer))el.scrollTop=el.scrollHeight;
    });
  }
  function add(text,steps=[],extra={}){
    const item={key:++serial,text,steps,stamp:version(),...extra};
    const {items}=session.room;
    items.push(item);if(items.length>60)items.shift();
    draw();return item;
  }
  function progress(){
    if(busy()&&!currentTask())return add('其他作业正在运行。请点窗口顶部的进度查看该作业。');
    const x=d(),a=state.activity;
    const lines=[busy()?(modes[state.active]+'中，'+(a?.stage||'准备中')+' '+(a?.percent||0)+'%。'+(a?.detail||'')):'按最近一次同步的记录，'+(x.total!=null?'已阅 '+x.count+' / '+x.total+' 份，还剩 '+Math.max(0,x.total-x.count)+' 份。':'暂未读取总份数。'),
      '试评记录 '+x.trials.length+' 份，不计入正式成绩。'+(x.pendingCount?'有 '+x.pendingCount+' 份提交待核对。':'没有待核对的提交。')+(x.issueCount?'另有 '+x.issueCount+' 份需老师查看。':'')];
    if(!busy()&&x.lastRun)lines.push('上次'+(modes[x.lastRun.mode]||'任务')+(x.lastRun.cancelled?'已停止。':x.lastRun.ok?'已完成。':'未完成，请查看「处理失败」。'));
    add(lines.join('\n'),busy()?['stop']:x.pendingCount?['verify','records']:[...(online()?['refresh']:[]),x.trials.length?'results':'run',x.count?'records':'recommend']);
  }
  function suggest(){
    const p=d().pilot,m=p?.metrics;
    if(sample())return add('体验样卷使用固定评分。请在真实题目中试评后查看建议。',['jobs','results']);
    if(!p){
      const model=env.models[C().engine]?.[0]||advice.recommended;
      return add('本题还没有实测结果。先用 '+model+' 试评。长解答可用 max，每次只看 1 份，并发 2。试评后再根据分差和用时调整。',['run','trial','check']);
    }
    const reasons=[];
    if(m)reasons.push('试评 '+m.count+' 份，'+m.thirds+' 份评了第三次，两次初评平均相差 '+m.meanGap+' 分。'+(m.budget?'共 '+m.batches+' 批，'+m.overBudget+' 批超过 '+m.budget+' 秒的评分时间。':''));
    if(p.canResume&&trialReady()){
      reasons.push('本轮已有正式成绩核对通过。每批不超过 '+p.config.batch+' 份，其他评分设置不变，可以直接续批。');
      return add(reasons.join('\n'),['results','full','run']);
    }
    reasons.push(trialReady()?'这套设置通过了试评。请先抽看原卷，再决定是否正式批阅。':!p.current||!samePlan(C(),p.config)?'本题信息、设置、进度或有效期已变化，请重新试评。':m?p.reason:'可以继续上次的试评。');
    const r=recommendation(p);
    if(r)reasons.push((p.verified?'通过实测的建议':'建议复试，尚未验证')+'　'+names[r.engine]+' · '+r.model+' / '+r.effort+'，并发 '+r.lanes+'，每批 '+r.batch+' 份，每次看 '+r.chunk+' 份。');
    if(r&&!sample()&&!busy()&&!d().pendingCount){
      const values=Object.fromEntries(['engine','model','effort','lanes','batch','chunk','trialCount'].map(k=>[k,r[k]]));
      if(Object.keys(values).some(k=>C()[k]!==values[k]))return change(values,reasons.join('\n'));
    }
    add(reasons.join('\n'),[...(d().trials.length?['results']:[]),trialReady()?'once':'trial','run']);
  }
  function change(patch,text=''){
    const x=d();
    if(busy()||sample()||x.pendingCount||x.revision)return add('当前不能改设置。请先退出体验作业、完成当前任务或核对未确认的提交。',x.pendingCount?['verify']:['run']);
    const v=core.proposal(C(),patch,env.models,x.checked||x.audit,env.modelCatalog);
    if(!v.changes.length)return add('这些设置与当前一致。',['run','trial']);
    if(x.total&&advice.scope(v.next,x.count,x.total).invalid)throw Error('目标份数超出本题总数，请重新填写。');
    const plan=advice.plan(v.next,online());
    add((text?text+'\n':'')+'确认后只保存设置，不会立即领卷。'+(v.next.batch>plan.size?'按当前并发，每批实际最多 '+plan.size+' 份。':''),
      ['apply','run',...(x.trials.length?['results']:[])],v);
  }
  async function jobs(question){
    const s=session,list=await call('list');
    if(!visible(s))return;
    const matches=list.filter(x=>!question||String(x.question)===question).slice(0,7);
    const label=j=>(j.exam||'未命名作业')+' · 第 '+(j.question||'—')+' 题 · '+j.count+'/'+(j.total??'—');
    add(matches.length?'选择接下来处理的作业。已提交的成绩会保留在原题。':'还没找到这道题。可以同步当前账号的考试。',matches.map(()=>'job').concat('tasks','open'),
      {titles:matches.map(label),jobs:matches.map(j=>j.id)});
  }
  function mapHtml(){
    return '<div class="assist-map">'+lib.areas.map(([title,keys])=>'<details><summary>'+enc(title)+'</summary><div class="actions">'+keys.split(' ').filter(available).map(k=>btn('assistant:feature:'+k,choice(k),'','small')).join('')+'</div></details>').join('')+'</div>';
  }
  function directory(){add('点开一个环节，选择要做的事。发卷、提交和改分仍要核对确认。',[],{directory:true});}
  async function attach(s,plan){
    if(reply)return;
    const input=$('#assistText');
    const v=await assistantReader.choose({...plan,notes:/分差|差.{0,3}分|一评|二评|三评|两次评分|评语|扣分依据/.test(input.value)},s.sources);
    if(!v||!visible(s))return;
    s.sources.push(v);
    if(!input.value.trim()){
      input.value=s.room.draft=v.notes?'请逐页看原卷，对照所附评分，指出分歧和需要老师核实的地方。':v.teacher||['question','answer'].includes(v.kind)?'请读出题目要点和给分要求，标注对应页码。':'请逐页解读这份原卷，列出关键内容和看不清的地方。';
    }
    resizeInput();draw();input.focus({preventScroll:true});
  }
  function information(key,plan){
    const x=d();
    if(key==='log'){
      const lines=(currentTask()?state.logs:x.lastRun?.logs||[]).map(v=>teacherText.line(v)).filter(Boolean).slice(-18);
      return add(lines.join('\n')||'暂无可显示的运行记录。',['status','recovery']);
    }
    if(key==='overview'){
      const lines=['trial','formal','audit'].flatMap(k=>{
        const stats=lib.summary(lib.rows(x,k));
        if(!stats.count)return [];
        const spread=stats.diffs.filter(r=>r.gap>0).map(r=>'第 '+r.number+' 份差 '+r.gap+' 分').join('、');
        return [lib.groups[k]+' '+stats.count+' 份'+(stats.scored?'，平均 '+stats.mean+' 分，最低 '+stats.min+' 分，最高 '+stats.max+' 分。':'，暂无已定分记录。')+(spread?'\n初评分差较大的有 '+spread+'。':'')];
      });
      return add(lines.join('\n\n')||'还没有已保存的成绩。',['paper','results','records']);
    }
    const group=plan.group||(x.trials.length&&!x.rows.length?'trial':'formal'),number=plan.number;
    const r=lib.rows(x,group)[number-1];
    if(!r)return add('输入「试评第 3 份评分详情」或「已阅第 2 份评分明细」来指定答卷。',['paper','overview']);
    return add(lib.groups[group]+'第 '+number+' 份\n'+lib.evidence(r,true),['paper'],{target:{number,group}});
  }
  function localAction(key,plan={}){
    const x=d();
    if(!available(key))return;
    if(key==='jobs')return jobs(plan.question);
    if(['paper','file'].includes(key))return attach(session,key==='file'?{group:'upload'}:plan);
    if(key==='workflow'||key==='more')return directory();
    if(key==='draft'&&!x)return add('请先选择一道题，核对题号和满分。',['jobs','tasks']);
    if(key==='draft'&&plan.draft){
      const v=plan.draft;
      return add('题干　'+v.prompt+'\n参考答案　'+v.answer+'\n'+v.criteria.map(c=>c.key+' · '+c.points+' 分\n'+c.rule).join('\n'),
        ['writeDraft','rubric'],{tag:'模型拟定 · 确认后替换当前草稿',draft:v});
    }
    if(key==='draft'){
      $('#assistText').value=session.room.draft='请按本题材料拟定完整评分细则并列出每项分值与依据。';
      return add('添加试卷和答案后点「发送」。',['file','reference']);
    }
    if(['overview','details','log'].includes(key)&&x)return information(key,plan);
    if(key==='service')return add('请在服务自己的窗口里完成登录。无需在这里输入密码。',services());
    if(!x&&key==='reference')return add('请先选择一道题，再读取参考材料。',['jobs','tasks']);
    if(!x&&!welcome.includes(key)&&!['settings','capture','guide','local','sample','about','home','account','cbSwitch','back','forward'].includes(key))return add('请先选择考试和题目。',welcome);
    if(key==='status')return progress();
    if(key==='peerStats'){
      if(!online())return add('同组监控仅适用于智慧教育云在线作业。',['jobs']);
      const p=core.peerSummary(x.peerStats);
      if(!p)return add('还没有同组统计。请进入本题阅卷页，在「题目与进度」刷新同组进度与均分。',['source']);
      const score=n=>n===null?'暂无数据':n.toFixed(2)+' 分';
      const diff=p.delta===null||p.sampleCount<2?'有效样本不足，暂时无法比较。':
        (Math.abs(p.delta)<.005?'你的均分与全组基本一致。':'你的均分比全组参考均分'+(p.delta>0?'高':'低')+score(Math.abs(p.delta))+'。')+
        '试卷难度和分配可能不同，仅凭均分不能判断偏松或偏严。'+(Math.abs(p.delta)>=.8?'建议抽看临界分答卷，核对给分尺度。':'');
      return add('本题全组已阅 '+(p.completedCount??'—')+' / '+(p.totalCount??'—')+' 份，按已阅份数加权的参考均分为'+score(p.groupAvg)+
        '（有效样本 '+p.sampleCount+' 人），你的均分为'+score(p.myAvg)+'。\n'+diff+'\n上次同步 '+fmt(p.fetchedAt),['source']);
    }
    if(key==='recommend')return suggest();
    if(key==='configure'&&plan.settings)return change(plan.settings,plan.reply);
    if(key==='configure')return add('告诉我希望调整的数字，例如「试评 12 份，每批 2 份，并发 4」。',['run','rules','auditRules']);
    if(key==='recovery'){
      const r=core.recovery(x,busy());
      if(!busy()&&!x.pendingCount&&!x.revision&&!x.lastRun?.ok&&/超时|timeout/i.test(x.lastRun?.error||'')){
        r.text='上次任务超时。先核对已提交的成绩，避免多交一次。'+(x.pilot?.canResume&&trialReady()?'可沿用原设置或只减少每批份数，确认范围后继续。':C().batch>1?'可以减少每批份数后重新试评。':'先检查服务登录和识图速度，再试评。');
        r.steps=['refresh','recommend','check','run'];
      }
      const steps=r.steps.filter(k=>k!=='refresh'||online());
      if(!busy())steps.push(...(online()?['connect']:[]),'service','jobs');
      return add(r.text,steps);
    }
    if(key==='reference'){
      if(plan.reference){
        const canWrite=!x.checked&&!x.pendingCount&&!x.audit&&!x.revision&&!sample();
        return add(plan.reference,canWrite?['write','rubric']:['rubric'],{tag:'模型参考答案 · 请老师核对',reference:plan.reference});
      }
      if(!J().prompt?.trim())return add('本题还没有题干，请先准备试卷和答案。',online()?['material','rubric']:['rubric']);
      $('#assistText').value=session.room.draft='请给本题写一份参考答案，并简要说明得分依据。';
      return add((J().answer?'当前参考答案\n'+J().answer+'\n\n':'')+'点「发送」让大脑拟定参考答案。',['rubric']);
    }
    if(key==='none')return;
    add(({stop:'停止后，已发出的提交仍需核对。',trial:'只试评并保存结果，不会提交。',full:'正式批阅前要通过试评。下一步会显示份数和提交范围。',once:'先核对试评是否通过，再确认本批份数和提交范围。',
      refresh:'只读取当前题目的平台进度，不领卷、不交分。',revision:'重评前请核对评分标准，改分时还要再次确认。'})[key]||'下一步可以'+choice(key)+'。',[key]);
  }
  async function refresh(s){
    if(busy())return progress();
    if(!online()||!d()?.binding)return add('请先打开当前在线题目。',['tasks','capture']);
    try{
      await save();
      try{await use('history');}
      catch(e){
        if(!/timeout|timed out|network|connection|超时|网络|连接中断|ECONNRESET/i.test(e.message))throw e;
        if(!visible(s))return;
        add('连接中断，正在重新查询一次。不会提交成绩。');
        await new Promise(resolve=>setTimeout(resolve,800));
        if(!visible(s)||busy())return;
        await use('history');
      }
      if(!visible(s))return;
      const snap=await use('get');
      if(!visible(s))return;
      state.d=snap;render();progress();
    }catch{
      if(visible(s))add('未能读到这道题。请重新连接平台，确认选中原来的考试、账号和题目后再查。',['connect','login','refresh']);
    }
  }
  async function apply(q,reference,writeDraft=false){
    if(sample()||busy()||d().pendingCount||d().revision||q.stamp!==version())throw Error('任务或设置已变化，请重新提问。');
    if(reference&&(d().checked||d().audit||!(writeDraft?q.draft:q.reference)))throw Error('本题已经有正式成绩，请先核对给分规则。');
    const s=session,id=d().id;
    const settings=reference?C():core.proposal(C(),q.patch,env.models,d().checked||d().audit,env.modelCatalog).next;
    const job=writeDraft?{...J(),...q.draft}:reference?{...J(),answer:q.reference}:J();
    await save();
    if(!visible(s)||q.stamp!==version())return;
    const data=await call('save',{id,job,settings,final:false});
    if(d()?.id!==id)return;
    state.d=data;changeId++;q.done=true;
    if(!visible(s)){render();return;}
    add(reference?'评分草稿已更新。请检查各项给分点后重新试评。':'已保存新设置。尚未领卷或提交成绩。',reference?['rubric']:['trial','run']);
    await go(reference?'rubric':'run');render();
    toast(reference?'已写入草稿，请核对题干、答案和评分项。':'已保存设置，尚未领卷。');
  }
  async function execute(q,i){
    if(!q||q.done)return;
    const k=q.steps[i];
    if(!k||!available(k))return;
    if(k==='writeDraft')return apply(q,true,true);
    if(['status','peerStats','recommend','reference','recovery','jobs','service','more','configure','paper','file','workflow','overview','log','details','draft'].includes(k))return localAction(k,q.target||{});
    if(k==='retry'){$('#assistText').value=session.room.draft=q.question;$('#assistText').focus();return;}
    if(k==='refresh')return refresh(session);
    if(k==='write'||k==='apply')return apply(q,k==='write');
    if(k==='stop'&&(!currentTask()||q.stamp!==version()))return add('当前任务已经变化，请重新查进度。',['status']);
    if(busy()&&k!=='stop')return add('任务还在运行，结束或停止后再操作。',['status','stop']);
    if(k==='open'){close();return command('jobs:run');}
    if(k==='job'){close();return command('resumeJob:'+q.jobs[i]+':run');}
    if(services().includes(k)){close();return command('auth:'+k);}
    if(k==='connect'){close();return command('cloud:'+(state.cloud?.connected?'tasks':'login'));}
    if(!d()&&!['settings','guide','tasks','login','capture','local','sample','about','home','account','cbSwitch','back','forward'].includes(k))return jobs();
    if(['history','capture','material'].includes(k)&&d()&&!online())return add('这项操作用于智慧教育云。请选择在线作业。',['jobs','tasks']);
    if(k==='material'&&(d().pendingCount||d().checked||d().audit||d().revision||!d().binding))return add('请使用已关联且还没有正式成绩的题目。',['rubric','jobs']);
    if(k==='validate'){await go('rubric');return command('validate');}
    if(k==='blind'){
      await go('records');Object.assign(state,cleanFilters());state.tab=d().trials.length&&!d().rows.length?'trial':'formal';render();
      if(!rowsView.length)throw Error('本题还没有可以查看的答卷。');
      return command('blind');
    }
    if(['select','directory'].includes(k)&&(d()?.kind!=='local'||d().sealed))return add('请先新建本地作业，再选择要导入的答卷。',['local']);
    if(k==='pilotRules'&&!d().pilot)return add('先试评，完成后可以查看本轮数据和通过条件。',['trial']);
    if(k==='restoreService'&&!originalService())return add('当前无需恢复模型。',['run']);
    if(k==='rubricFile'&&sample())return add('体验样卷使用固定细则。',['jobs']);
    if(Object.hasOwn(tabs,k)){
      await go('records');state.tab=tabs[k];Object.assign(state,cleanFilters());render();return;
    }
    if(modesAllowed.includes(k)){
      if(k==='void'&&!d().pendingCount)return add('本题没有待核对的提交。',['status']);
      if((d().teacherPending&&k!=='verify')||(d().pendingCount&&!['verify','void'].includes(k)))return localAction('recovery');
      if(d().revision&&k!==(d().recalculating?'recalculate':'revision')&&k!=='verify')return localAction('recovery');
      if(['once','trial','full'].includes(k)&&(!d().total||d().count>=d().total))return add('没有可批的剩余答卷。请先核对题目和进度。',['source','status']);
      if(['teacher','audit','revision','recalculate'].includes(k)&&!d().count)return add('还没有正式成绩，可以先查看试评记录。',['results','run']);
      if(k==='recalculate'&&!d().recalculating)return add('请先选择要重算的给分规则。',['rules']);
      await go('run');return ask(k);
    }
    if(!Object.hasOwn(routes,k))return;
    close();if(k==='restoreService')await go('run');return command(routes[k]);
  }
  async function preview(source){
    const bitmap=await createImageBitmap(source.file,{resizeWidth:240});
    const canvas=document.createElement('canvas');
    canvas.width=bitmap.width;canvas.height=bitmap.height;
    canvas.getContext('2d').drawImage(bitmap,0,0);
    bitmap.close();
    source.thumbnail=canvas.toDataURL('image/jpeg');
    if(room.sources.includes(source))draw();
  }
  async function zoomImage(key,index){
    const image=room.items.find(q=>q.key===Number(key))?.images?.[index];
    if(!image)return;
    const src=image.file?await readFile(image.file):image.src;
    if(!visible(session))return;
    const viewer=document.createElement('dialog');
    viewer.className='brain-image';
    viewer.innerHTML='<div class="dialog-head"><h2>附件原图</h2><button class="small">关闭</button></div><div class="dialog-main"><img alt="附件原图"></div>';
    const img=viewer.querySelector('img');
    img.src=src;
    img.onclick=()=>img.classList.toggle('actual');
    viewer.querySelector('button').onclick=()=>viewer.close();
    viewer.onclose=()=>viewer.remove();
    document.body.append(viewer);showDialog(viewer);
  }
  function readFile(file){
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result);
      reader.onerror=()=>reject(Error('读取附件失败。'));
      reader.readAsDataURL(file);
    });
  }
  async function process(s,remote){
    const box=$('#assistText'),question=box.value.trim();
    if(!question&&!s.sources.length)return box.focus();
    if(!remote){
      if(s.sources.length)return add('请点发送，将材料交给阅卷大脑。');
      const plan=core.local(question);
      box.value=room.draft='';add(question,[],{me:true});
      if(/^(?:重新连接|重连)(?:平台|本题)?$/.test(question)&&!busy()&&online()&&d().binding)return refresh(s);
      const job=/^(?:切换|打开|去|切换到|查看)?第?\s*(\d+)\s*题$/.exec(question);
      if(job)return jobs(job[1]);
      if(plan)return localAction(plan.action,plan);
      box.value=room.draft=question;
      return add('可在本机输入「查进度」或「每批 2 份，并发 4」。',['more']);
    }
    const target=setup(),id=s.id;
    if(!target)return add('请先选择可用的服务。',['service']);
    await save(false,true);
    config=await call('brainConfig',target);
    const attachments=[],images=[],text=[question];
    async function upload(name,src){
      const {fileId}=await call('brainUpload',{id,name,base64:src.split(',')[1]});
      attachments.push(fileId);
    }
    for(const v of s.sources){
      if(v.file){
        const src=await readFile(v.file);
        await upload(v.title,src);
        if(v.preview){
          await v.preview;
          images.push({file:v.file,thumbnail:v.thumbnail||src});
        }
      }
      else{
        text.push(assistantReader.describe(v),v.text,v.notes);
        for(const p of v.pages){
          const ext=p.src.startsWith('data:image/png')?'.png':p.src.startsWith('data:image/webp')?'.webp':'.jpg';
          await upload(v.title+'-'+p.page+ext,p.src);
          images.push(p);
        }
      }
    }
    if(!visible(s)||id!==d()?.id)return;
    const user=add(question,[],{me:true,images,tag:s.sources.map(v=>v.title).join(' · ')});
    box.value=room.draft='';resizeInput();s.sources.length=0;
    reply=add('',[],{tools:{},cards:[],user});draw();
    try{
      const started=await call('brainSend',{id,message:text.filter(Boolean).join('\n'),attachments,materials:materials.linked()});
      user.turnId=started?.turnId;
      if(reply?.user===user)reply.turnId=user.turnId;
    }
    catch(e){reply=null;draw();throw e;}
  }
  async function action(op,arg,index){
    if(!op){
      if(modal.open)return;
      if(deskNav.cloudOpen())await deskNav.hideCloud();
      return open();
    }
    const s=session;if(!s||!visible(s))return;
    if(op==='zoom')return zoomImage(arg,index);
    if(op==='cancel')return call('brainCancel');
    if(op==='allow'||op==='deny'){
      const card=reply?.cards.find(c=>c.confirmId===arg);
      if(!card||card.answer)return;
      card.answer=op==='allow'?'已允许执行':'已取消';paint(reply);
      try{await call('brainConfirm',{confirmId:arg,approved:op==='allow'});}
      catch(e){card.answer='';draw();throw e;}
      return;
    }
    if(s.processing||s.loading||reply&&op!=='clear')return;
    s.processing=true;
    try{
      if(op==='camera')return $('#brainCamera').click();
      if(op==='upload')return $('#brainFile').click();
      if(op==='feature'&&Object.hasOwn(core.actions,arg))return await execute({steps:[arg],stamp:version()},0);
      if(op==='detach'){s.sources.splice(Number(arg),1);return draw();}
      if(op==='read')return await attach(s,{group:arg,number:Number(index)});
      if(op==='clear'){
        await use('brainReset');reply=null;
        s.sources.length=0;s.room.items=[];s.room.draft=$('#assistText').value='';return intro();
      }
      if(op==='quick'){
        if(intents[arg]){
          const input=$('#assistText');
          input.value=room.draft=[input.value.trim(),intents[arg][1]].filter(Boolean).join('\n');
          input.focus();return;
        }
        add(choice(arg),[],{me:true});return await localAction(arg);
      }
      if(op==='act')return await execute(s.room.items.find(q=>q.key===Number(arg)),Number(index));
      if(op==='send'||op==='ask')return await process(s,op==='ask');
    }catch(e){if(!visible(s))throw e;add(teacherText.problem(e.message),busy()?['status']:['run','jobs']);}
    finally{s.processing=false;if(visible(s))resizeInput();syncModels();}
  }
  async function currentSheet(){
    const r=sheetReader?.current();
    if(!r||!d())return;
    const pages=Array.from(modal.querySelectorAll('#sheetImage img'),(img,i)=>({src:img.src,page:i+1}));
    if(!pages.length)throw Error('请等原图加载完成，或先核对本机是否已保存原图。');
    const id=d().id;
    close();await open();
    if(d()?.id!==id)return;
    room.sources.push({kind:'paper',title:r.label||'当前答卷',pages,thumbnail:pages[0].src,notes:lib.evidence(r,true)});
    if(!room.draft)$('#assistText').value=room.draft='请逐页看原图，结合各次评分和评语，指出给分依据、评分分歧和需要核实的地方。';
    resizeInput();draw();
  }
  return {action,meter,currentSheet,syncModels,event};
})();
