'use strict';
const assistantUI=(()=>{
  const core=assistantCore,lib=assistantLibrary;
  const routes={...lib.routes,tasks:'syncTasks',login:'cloud:login',guide:'guide:0',settings:'settings',run:'go:run',rubric:'go:rubric',source:'go:source',
    material:'ref:open',capture:'capture',rules:'rules',auditRules:'auditRules',history:'history',stop:'stop',
    exportTrial:'export:trial',exportScores:'export:formal',exportReport:'export:report'};
  const modesAllowed=['calibrate','void','trial','once','full','audit','teacher','revision','recalculate','verify','check','probe'];
  const tabs={pending:'pending',issues:'issue',results:'trial',records:'formal',difference:'difference',review:'review'};
  const common=['paper','status','recommend','reference','recovery','more'];
  const welcome=['file','tasks','jobs','login','service','more'];
  const chats=new Map();
  let session=null,serial=0,chatService='';
  const visible=s=>s===session&&modal.open&&modal.classList.contains('assistant')&&s.id===d()?.id;
  const taskName=()=>!d()?'还没有选择作业':(J().exam||'未命名作业')+(J().question?' · 第 '+J().question+' 题':'');
  const choice=k=>core.actions[k]||({more:'全部操作',writeDraft:'写入细则草稿',clearPages:'移除材料',clear:'清空对话',doubao:'登录豆包',codebuddy:'登录 CodeBuddy',retry:'重新提问',apply:'确认应用',write:'替换参考答案草稿',connect:'重新连接平台',local:'在本机处理',open:'打开作业夹'})[k];
  const available=k=>lib.available(k,env)&&(k!=='restoreService'||services().length===2||!!originalService());
  function setup(){
    const c=d()?.settings;
    if(c&&services().includes(c.engine)&&env.models[c.engine]?.includes(c.model)&&advice.efforts(c.engine,c.model,env.modelCatalog).includes(c.effort))return {engine:c.engine,model:c.model,effort:c.effort};
    const engine=services().length===1?services()[0]:chatService;
    if(engine&&!sample())return advice.selection({},'engine',engine,env.models,env.modelCatalog);
    return null;
  }
  const version=()=>JSON.stringify([d()?.id,d()?.updated,d()?.count,d()?.pendingCount,d()?.pilot?.id,changeId,state.active,state.activeId]);
  function syncModels(){
    if(!session||!visible(session))return;
    const cfg=setup();
    if(JSON.stringify(cfg)===session.room.channel)return;
    session.room.prior=[];
    session.room.channel=JSON.stringify(cfg);
    const el=modal.querySelector('.assist-privacy');
    el.textContent=cfg?'目录已更新。提问前请核对接收服务和模型，'+accountsUI.recipient(cfg.engine)+' · '+cfg.model+' / '+cfg.effort+'。原图需另行确认。':'目录已更新，请到工作台核对评分服务和模型。';
    modal.querySelector('[data-cmd="assistant:ask"]').disabled=!!session.pending||busy()||!cfg;
    $('#assistAttach').checked=false;
    $('#assistAttach').disabled=!d()||!cfg||busy();
  }
  function meter(){
    if(!session||!visible(session))return;
    const x=d(),a=state.activity;
    const el=$('#assistMeter');
    if(!el)return;
    el.textContent=!x?'选择考试或打开作业夹后，就能查看进度。':
      (currentTask()?(modes[state.active]||'运行中')+' · '+(a?.stage||'准备中')+' '+(a?.percent||0)+'%':'已阅 '+(x.count||0)+' / '+(x.total??'—')+' 份')+
      '　·　已试评 '+x.trials.length+' 份'+(x.pendingCount?'　·　待核对 '+x.pendingCount+' 份':'');
  }
  function open(){
    const id=d()?.id,key=id||'home',cfg=setup();
    if(!chats.has(key))chats.set(key,{items:[],prior:[],draft:''});
    const room=chats.get(key);
    const channel=JSON.stringify(cfg);
    if(channel!==room.channel){room.prior=[];room.channel=channel;}
    const choose=!sample()&&!busy()&&!env.models[d()?.settings?.engine]?.includes(d()?.settings?.model);
    const foot=`<div class="assist-quick">${(d()?common:welcome).map(k=>btn('assistant:quick:'+k,choice(k),'','small')).join('')}</div>
      ${choose?'<div class="assist-choose"><small>对话服务</small>'+services().map(k=>btn('assistant:service:'+k,names[k],'',cfg?.engine===k?'small primary':'small')).join('')+'</div>':''}
      <div id="assistFiles" hidden></div><div class="assist-entry"><textarea id="assistText" maxlength="1800" spellcheck="false" aria-label="输入指令或问题" placeholder="${d()?'例如，试评 12 份，每批 2 份，并发 4':'例如，查看任务'}"></textarea>
        <div class="assist-actions"><label class="row"><input id="assistAttach" type="checkbox" ${!d()||!cfg||busy()?'disabled':''}>附本题题干、答案和细则</label>
        <div class="actions">${btn('assistant:send','本机处理','','small')+btn('assistant:ask','问模型','arrow-up-right','small primary',!cfg||busy())}</div></div>
      </div><small class="assist-privacy">${busy()?'正在阅卷，可在本机查询进度或停止任务。':cfg?'问模型会把问题、近期模型对话和统计发给 '+enc(accountsUI.recipient(cfg.engine)+' · '+cfg.model+' / '+cfg.effort)+'。'+(d()?.peerStats?'同组只附本题汇总。':'')+'原图需另行确认。':sample()?'体验样卷只支持本机指令，不调用模型。':'本机处理不耗模型额度。选择已登录的对话服务后可以问模型。'}</small>`;
    dialog('阅卷助手',`<div class="assist-topic"><div class="ellipsis">${enc(taskName())}</div><small id="assistMeter" role="status"></small></div>
      <div id="assistLog" role="log" aria-label="本题对话"></div>`,foot,'drawer assistant',()=>{
      assistantReader.close();
      if(session?.pending)call('cancelAssist').catch(()=>{});
      session=null;
    });
    const s=session={id,room,sources:[]};
    const box=$('#assistText');box.value=room.draft;
    box.oninput=()=>{room.draft=box.value};
    box.onkeydown=e=>{
      if(e.key!=='Enter'||e.shiftKey||e.isComposing||e.keyCode===229)return;
      e.preventDefault();modal.querySelector('[data-cmd="assistant:'+(e.ctrlKey||e.metaKey?'ask':'send')+'"]')?.click();
    };
    const head=modal.querySelector('.dialog-head');
    head.lastElementChild.insertAdjacentHTML('beforebegin',btn('assistant:clear','清空对话','','quiet small'));
    meter();if(!room.items.length)intro();else draw();
    box.focus({preventScroll:true});
  }
  function intro(){
    add(d()?'输入「读试评第 3 份」看原卷，或点「读取试卷」上传文件。回车在本机处理，需要解读原图或拟定细则时点「问模型」。':
      '先选择要批阅的题目。我可以帮你找到考试、登录服务，或接着上次的进度批阅。',d()?['trial','results','jobs']:['open','tasks']);
  }
  function draw(){
    if(!session||!visible(session))return;
    const {room,pending,sources}=session;
    $('#assistFiles').hidden=!sources.length;
    $('#assistFiles').innerHTML=sources.map((v,i)=>'<div><span>'+enc(assistantReader.describe(v))+'</span>'+btn('assistant:detach:'+i,'','x','quiet icon small',pending,'移除此项')+'</div>').join('');
    $('#assistLog').innerHTML=room.items.map(q=>{
      const list=q.changes?.length?'<div class="assist-diff">'+q.changes.map(([k,a,b])=>'<div><span>'+enc(k)+'</span><del>'+enc(a)+'</del><strong>→　'+enc(b)+'</strong></div>').join('')+'</div>':'';
      const buttons=q.steps?.map((k,i)=>btn('assistant:act:'+q.key+':'+i,q.titles?.[i]||choice(k),'','small'+(i===0?' primary':''),!!pending||q.done)).join('')||'';
      return `<article class="assist-msg ${q.me?'mine':''}">${q.tag?'<small>'+enc(q.tag)+'</small>':''}<p>${enc(q.text)}</p>${list}${q.directory?mapHtml():''}${buttons?'<div class="actions">'+buttons+'</div>':''}</article>`;
    }).join('')+(pending?'<div class="spread assist-wait"><span class="status busy">正在等模型回答，服务繁忙时将重试一次…</span>'+btn('assistant:cancel','取消提问','','small')+'</div>':'');
    const el=modal.querySelector('.dialog-main');el.scrollTop=el.scrollHeight;
    for(const el of modal.querySelectorAll('.assist-quick button,.assist-choose button,[data-cmd="assistant:send"],[data-cmd="assistant:clear"]'))el.disabled=!!pending;
    modal.querySelector('[data-cmd="assistant:ask"]').disabled=!!pending||busy()||!setup();
    meter();
  }
  function add(text,steps=[],extra={}){
    const item={key:++serial,text,steps,stamp:version(),...extra};
    const {items}=session.room;
    items.push(item);if(items.length>40)items.shift();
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
    if(s.pending||s.sources.length>=16)return;
    const input=$('#assistText');
    const v=await assistantReader.choose({...plan,notes:/分差|差.{0,3}分|一评|二评|三评|两次评分|评语|扣分依据/.test(input.value)},s.sources);
    if(!v||!visible(s))return;
    s.sources.push(v);
    if(!input.value.trim()){
      input.value=s.room.draft=v.notes?'请逐页看原卷，对照所附评分，指出分歧和需要老师核实的地方。':v.teacher||['question','answer'].includes(v.kind)?'请读出题目要点和给分要求，标注对应页码。':'请逐页解读这份原卷，列出关键内容和看不清的地方。';
    }
    draw();input.focus({preventScroll:true});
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
      return add('选择教师试卷和答案，或勾选附本题题干、答案和细则。准备好后点「问模型」。',['file','reference']);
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
      return add((J().answer?'当前参考答案\n'+J().answer+'\n\n':'')+'需要模型另拟答案时，勾选下方「附本题题干、答案和细则」，再点「问模型」。',['rubric']);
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
  async function process(s,remote){
    const box=$('#assistText'),question=box.value.trim(),include=$('#assistAttach').checked;
    if(!question)return box.focus();
    const withFiles=s.sources.length>0;
    const read=lib.match(question);
    if(!withFiles&&read&&['paper','file'].includes(read.action))return localAction(read.action,read);
    if(remote&&/(?:密码|验证码|password|(?:access|refresh)[_-]?token|cookie)\s*[:：=是为]\s*\S+/i.test(question))return add('请删掉账号密钥或验证码，只在官方登录窗口输入。',['service','login']);
    const target=setup();
    if(remote&&(!target||busy()))return add('请先选好模型，在任务结束后再提问。',['run']);
    if(withFiles&&!remote)return add('材料已选好。点「问模型」核对页码和接收模型，确认后再发送。');
    if(withFiles&&(!await assistantReader.confirm(s.sources,target,include)||!visible(s)))return;
    box.value=s.room.draft='';add(question,[],{me:true,tag:withFiles?s.sources.map(assistantReader.describe).join('　'):''});
    if(!remote){
      const plan=core.local(question);
      if(/^(?:重新连接|重连)(?:平台|本题)?$/.test(question)&&!busy()&&online()&&d().binding)return refresh(s);
      const job=/^(?:切换|打开|去|切换到|查看)?第?\s*(\d+)\s*题$/.exec(question);
      if(job)return jobs(job[1]);
      if(plan)return localAction(plan.action,plan);
      box.value=s.room.draft=question;
      return add('暂时没能识别这条本机指令。可以试试「查进度」或「每批 2 份，并发 4」。需要模型理解整句话时，请点「问模型」。',['more']);
    }
    s.pending=true;draw();
    const stamp=version(),history=withFiles?[]:s.room.prior.filter(m=>include||!m.attached).slice(-4);
    try{
      await save(false,true);if(!visible(s))return;
      const res=await use('assist',{...target,question,include,history,sources:s.sources,authorizePages:withFiles});
      if(!visible(s)||s.cancelled)return;
      if(stamp!==version())return add('本题信息有变，请重新提问。',['status']);
      s.pending=false;
      if(withFiles){s.sources=[];s.room.prior=[];}
      else s.room.prior=[...history,{me:true,text:question,attached:include},{me:false,text:res.reply,attached:include}].slice(-4);
      if(res.action!=='configure')add(res.reply,[],{tag:target.model+(withFiles?(res.pagesRead?' · 已读取 '+res.pagesRead+' 页':' · 已读取文字'):' · 建议，尚未执行')});
      if(res.action!=='none')await localAction(res.action,res);
    }catch(e){
      if(visible(s)&&!s.cancelled)add(teacherText.problem(e.message),['retry','service'],{question});
    }finally{
      s.pending=false;
      if(visible(s)){
        if(s.cancelled){s.cancelled=false;add('已取消提问。',['retry'],{question});}
        $('#assistAttach').checked=false;draw();
      }
    }
  }
  async function action(op,arg,index){
    if(!op){
      if(modal.open)return;
      if(deskNav.cloudOpen())await deskNav.hideCloud();
      return open();
    }
    const s=session;if(!s||!visible(s))return;
    if(op==='cancel'){s.cancelled=true;return call('cancelAssist');}
    if(s.pending||s.processing)return;
    s.processing=true;
    try{
      if(op==='service'&&services().includes(arg)){chatService=arg;close();open();session.sources=s.sources;draw();return;}
      if(op==='feature'&&Object.hasOwn(core.actions,arg))return await execute({steps:[arg],stamp:version()},0);
      if(op==='detach'){s.sources.splice(Number(arg),1);return draw();}
      if(op==='read')return await attach(s,{group:arg,number:Number(index)});
      if(op==='clear'){
        s.sources=[];s.room.items=[];s.room.prior=[];s.room.draft=$('#assistText').value='';$('#assistAttach').checked=false;return intro();
      }
      if(op==='quick'){add(choice(arg),[],{me:true});return await localAction(arg);}
      if(op==='act')return await execute(s.room.items.find(q=>q.key===Number(arg)),Number(index));
      if(op==='send'||op==='ask')return await process(s,op==='ask');
    }catch(e){if(!visible(s))throw e;add(teacherText.problem(e.message),busy()?['status']:['run','jobs']);}
    finally{s.processing=false;}
  }
  async function currentSheet(){
    const r=sheetReader?.current();
    if(!r||!d())return;
    for(const group of ['trial','formal','pending','audit']){
      const i=lib.rows(d(),group).findIndex(v=>v===r||v.id===r.id&&v.batch===r.batch&&v.index===r.index);
      if(i<0)continue;
      close();open();return action('read',group,i+1);
    }
    throw Error('答卷清单有变，请重新选择。');
  }
  return {action,meter,currentSheet,syncModels};
})();
