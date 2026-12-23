'use strict';
// Teacher reference material stays in memory. Only pass the current job's materials to a chat turn.
const materials=(()=>{
  let editor=null,pending=null,current=null,lastSet=null;
  const sides=['question','answer'];
  const blankSide=()=>({text:'',images:[],names:[],range:''});
  const newSet=()=>({question:blankSide(),answer:blankSide(),mode:'original'});
  const editable=()=>online()&&d().binding&&!d().checked&&!d().pendingCount&&!d().audit&&!d().revision;
  const ready=s=>s.text.trim().length>0||s.images.length>0;
  const available=x=>sides.every(k=>ready(x[k]));
  const blocked=()=>!editable()||busy();
  const match=(a,b)=>a.trim().normalize('NFKC')===b.trim().normalize('NFKC');
  const title=(p)=>p.task?p.task.slice(0,3).join('　·　'):[J().exam||'请填写考试名称','第 '+J().question+' 题','题块 '+J().block,'满分 '+J().maxScore+' 分'].join('　·　');
  const modeLabel=mode=>mode==='original'?'沿用答案标准':'请模型拟定';
  function banner(){
    return `<section class="ref-bar"><span class="tile-icon">${I('book-open')}</span><div class="grow"><h3>${J().prompt?'题目与参考答案已保存':'用试卷与答案准备评分细则'}</h3>
      <small>${editable()?'上传原题和参考答案，核对每个给分点。学生答卷从智慧教育云获取。':'已有正式成绩。只想改怎么算分，请到「批阅工作台 → 批阅给分规则」。'}</small></div>
      ${editable()?btn('ref:open','试卷与答案','upload','primary',busy()):btn('go:rubric','核对细则','file-text')}</section>`;
  }
  function reviewBar(){
    const finished=busy()||d().count>=d().total||!!d().pendingCount;
    return `<section class="ref-bar"><div class="grow"><h3>第 ${enc(J().question)} 题　·　${J().maxScore} 分</h3><small>${C().model?enc(C().model)+' · '+enc(C().effort)+'　·　'+batchSummary():'先到「批阅设置」选择已登录的服务和模型。'}</small></div>
      ${actions(editable()?btn('ref:open','试卷与答案','upload','',busy()):'',btn('go:run','批阅设置','sliders-horizontal'),btn('run:trial','试评 '+trialSize()+' 份','flask-conical',trialReady()?'':'primary',finished),trialReady()?btn('run:full','确认并开评','play','primary',finished):'')}</section>`;
  }
  function reset(){
    if(editor&&modal.open&&modal.classList.contains('materials'))close();
    current=pending=editor=lastSet=null;
  }
  function captured(){
    if(!editable())return;
    if(pending?.link){
      const material=pending;
      if(J().exam&&!match(J().exam,material.task[0])){
        toast('当前题块的考试名称与所选考试不同，已保留原材料，请返回选择对应考试。');return;
      }
      if(!J().exam)set('job.exam',material.task[0]);
      current={...material,origin:material.task.slice(0,3).join(' · '),task:null,id:d().id};
      pending=null;
      open();return;
    }
    if(!J().prompt&&!J().answer)open();
  }
  function open(){
    if(blocked())throw Error('请先关联未开始正式批阅的在线题块。');
    if(current?.id!==d().id)current={id:d().id,...newSet()};
    if(current.result&&current.stamp!==JSON.stringify(J()))current.result=null;
    show(current);
  }
  function show(p){
    state.returnToMaterials=null;
    dialog('试卷与答案','',' ','materials',()=>{
      p.view=null;
      if(p.working){p.cancelled=true;call('cancelMaterials').catch(()=>{});}
      if(editor===p)editor=null;
    });
    editor=p;draw();
  }
  function body(html,foot){
    const target=modal.querySelector('.dialog-main');
    target.innerHTML=html;
    modal.querySelector('.dialog-foot').innerHTML=foot;
    target.scrollTop=0;
    viewMotion.arrive(target);
  }
  function uploadBox(key,s){
    const exam=key==='question',label=exam?'考试原题':'参考答案';
    const filled=ready(s)||s.names.length;
    return `<section class="ref-slot" data-slot="${key}">
      <div class="spread"><h3><em>${exam?'01':'02'}</em>${label}</h3>
      ${filled?btn('ref:clear:'+key,'清空','trash-2','small quiet'):chip(exam?'含题号与设问':'含解法或分值')}</div>
      <input type="file" hidden multiple id="ref-${key}" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp,.txt,.md">
      <button class="ref-drop" data-cmd="ref:choose:${key}">${I(exam?'file-text':'notebook-pen')}<span>${filled?'继续添加':supports('drop')?'选择文件或拖放到这里':'选择文件'}<small>${filled?enc(s.names.join('、')||'也可补充图表'):'PDF、Word、图片、TXT 或 Markdown'}</small></span>${I('plus')}</button>
      ${s.images.length?`<div class="ref-images">${s.images.map(({src,label},i)=>`<div><button data-cmd="ref:view:${key}:${i}" data-tip="${enc(label)}"><img src="${src}" alt="${enc(label)}"><small>${i+1}</small></button>${btn('ref:remove:'+key+':'+i,'','x','quiet icon',false,'移除第 '+(i+1)+' 张')}</div>`).join('')}</div>`:''}
      <label class="ref-range">PDF 页码<input data-range="${key}" placeholder="留空选全部，如 1,3-5" value="${enc(s.range)}" maxlength="60"></label>
      <textarea id="text-${key}" data-text="${key}" rows="2" aria-label="${label}文字" placeholder="粘贴${label}或补充图片信息">${enc(s.text)}</textarea>
      <div class="ref-text-tools"><small data-length>${s.text.length?s.text.length.toLocaleString('zh-CN')+' 字':''}</small>
        <button type="button" data-expand="text-${key}" class="expand" data-tip="放大编辑" aria-label="放大编辑${label}">${I('maximize-2')}</button></div>
      ${s.warning?'<small class="warn">'+enc(s.warning)+'</small>':''}
    </section>`;
  }
  function picker(c){
    const select=(k,label,opts)=>`<label class="field"><span>${label}</span><select data-choose="${k}" ${k==='model'&&!c.engine||k==='effort'&&!c.model?'disabled':''}>${opts.map(([val,t])=>`<option value="${enc(val)}" ${c[k]===val?'selected':''}>${enc(t)}</option>`).join('')}</select></label>`;
    const {models,efforts}=guide.pickerOptions(c);
    return `<div class="ref-models">
      ${select('engine','评分服务',serviceOptions())}
      ${select('model','模型',models)}
      ${select('effort','思考强度',efforts)}
      ${select('step','每档分值',[[1,'1 分'],[0.5,'0.5 分']])}
      ${btn('settings','登录服务','circle-user-round','quiet')}</div>${guide.modelHelp(c,true)}`;
  }
  function refresh(){
    const p=editor;
    if(!p||p.working||p.result||p.view)return;
    const go=modal.querySelector('[data-cmd="ref:next"]');
    if(!go)return;
    const hint=$('#ref-next-hint');
    if(hint)hint.textContent=!ready(p.question)?'请添加本题原题，可选文件或粘贴文字。':!ready(p.answer)?'请添加对应参考答案，有分值时可沿用答案标准。':
      p.task?'请在平台打开本场考试的单份批阅页，再点「使用本题」。':!J().exam.trim()?'请先填写考试名称。':!C().engine||!C().model||!C().effort?'选择已登录的评分服务、模型和思考强度。':
      !$('#ref-allow')?.checked?'核对材料和评分服务后，勾选允许发送教师材料。':'下一步生成草稿，不领取学生答卷。';
    go.disabled=!available(p)||!p.task&&(!$('#ref-allow')?.checked||!C().engine||!C().model||!C().effort||!J().exam.trim());
  }
  function draw(){
    const p=editor;
    if(!p)return;
    const heading=`<div class="ref-heading">${I('cloud-check')}<b>${enc(title(p))}</b>${chip(p.task?'待选择题块':'已关联','good')}</div>`;
    if(p.working){
      body(heading+`<div class="ref-working" role="status"><img src="assets/mark.svg" alt=""><h2>${p.working==='parse'?'正在本机读取材料':'正在核对题干与给分点'}</h2>
      <p class="sub">${p.working==='parse'?'材料还未发送给模型。':enc(C().model)+' · '+modeLabel(p.mode)+'，完成后请核对草稿。'}</p><span class="status busy">未领取学生答卷 · 未提交成绩</span></div>`,btn('ref:cancel','取消处理','circle-stop'));
      return;
    }
    if(p.view){
      const im=p[p.view.key].images[p.view.index];
      body(heading+`<div class="paper-view ref-preview"><img src="${im.src}" alt="${enc(im.label)}"></div>`,
        `<span class="grow sub">${enc(im.label)}</span>`+btn('shrink','缩小','zoom-out')+btn('grow','放大','zoom-in')+btn('ref:back','返回','arrow-left','primary'));return;
    }
    if(p.result){review(p,heading);return;}
    const option=(mode,icon,detail)=>`<button class="ref-mode" aria-pressed="${p.mode===mode}" data-cmd="ref:mode:${mode}">${I(icon)}<span>${modeLabel(mode)}<small>${detail}</small></span>${I(p.mode===mode?'circle-check':'square')}</button>`;
    const reuse=!p.task&&d().examKey&&lastSet?.examKey===d().examKey&&lastSet.id!==d().id&&
      !ready(p.question)&&!ready(p.answer);
    const bodyText=heading+(reuse?'<div class="spread ref-reuse"><span>这场考试已用过一套材料。请核对本题是否在所选页内。</span>'+btn('ref:reuse','载入本场材料','history','small')+'</div>':'')+
      (p.origin?`<p class="sub ref-tip">材料来自 ${enc(p.origin)}，请核对是否对应当前题块。</p>`:'')+
      (!p.task&&!J().exam?`<label class="field">考试名称<input data-refexam placeholder="平台未提供名称，请补充考试名称"></label>`:'')+
      `<div class="grid ref-cols">${sides.map(key=>uploadBox(key,p[key])).join('')}</div>
      <div class="ref-limits"><small>每个文件最多 40 MB，两栏合计最多 16 张图。只选部分页时，请先填页码。</small></div>
      <div class="grid ref-cols">${option('original','file-check-2','答案已写明每一步给几分')+option('draft','pen-line','答案没写分值，请模型建议')}</div>
      ${p.task?'<p class="sub ref-tip">材料暂存在本次窗口中。进入智慧教育云，选择对应题块后再生成细则。</p>':
        picker({...C(),step:J().step})+`<label class="row ref-agree"><input type="checkbox" id="ref-allow"><span>我已核对考试与材料，允许将以上内容发送给${enc(accountsUI.recipient(C().engine)||'所选服务')}生成草稿。仅上传教师材料，学生答卷由平台提供。</span></label>`}
      <div role="alert" class="warn" id="ref-error">${enc(p.error)}</div>`;
    body(bodyText,`<small id="ref-next-hint" class="grow" role="status"></small>`+
      btn(p.task?'close':'ref:manual',p.task?'稍后继续':'手动填写')+btn('ref:next',p.task?'前往选择题块':'生成评分细则','arrow-right','primary',true));
    bind(p);refresh();
  }
  function bind(p){
    for(const el of modal.querySelectorAll('[data-slot]')){
      const key=el.dataset.slot,s=p[key],file=el.querySelector('input[type=file]');
      file.onchange=()=>readFiles(key,[...file.files]);
      if(supports('drop')){
        el.ondragover=e=>{e.preventDefault();el.classList.add('hover');};
        el.ondragleave=e=>{if(!el.contains(e.relatedTarget))el.classList.remove('hover');};
        el.ondrop=e=>{e.preventDefault();e.stopPropagation();el.classList.remove('hover');readFiles(key,[...e.dataTransfer.files]);};
      }
      el.querySelector('[data-range]').oninput=e=>{s.range=e.target.value;};
      el.querySelector('[data-text]').oninput=e=>{s.text=e.target.value;if($('#ref-allow'))$('#ref-allow').checked=false;refresh();};
    }
    if(p.task)return;
    $('#ref-allow').oninput=refresh;
    if($('[data-refexam]'))$('[data-refexam]').oninput=e=>{set('job.exam',e.target.value);refresh();};
    for(const el of modal.querySelectorAll('[data-choose]'))el.onchange=()=>{
      const k=el.dataset.choose;
      if(k==='step')set('job.step',Number(el.value));
      else guide.pick(k,el.value);
      redrawPicker(k);
    };
  }
  function redrawPicker(key){
    const top=modal.querySelector('.dialog-main').scrollTop;
    render();draw();
    modal.querySelector('.dialog-main').scrollTop=top;
    modal.querySelector('[data-choose="'+key+'"]')?.focus({preventScroll:true});
  }
  async function normalized(blob){
    const image=await createImageBitmap(blob);
    try{
      if(image.width*image.height>80000000)throw Error('图片分辨率过大，请裁剪到本题范围。');
      const s=Math.min(1,2200/Math.max(image.width,image.height));
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(image.width*s));canvas.height=Math.max(1,Math.round(image.height*s));
      const ctx=canvas.getContext('2d',{alpha:false});
      ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
      return canvas.toDataURL('image/jpeg',.94);
    }finally{image.close();}
  }
  const dataUrl=file=>new Promise((resolve,reject)=>{
    const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('无法读取文件。'));r.readAsDataURL(file);
  });
  async function readFiles(key,files,p=editor,chat=false){
    if(!p||p.working||!files.length)return;
    p.working='parse';p.error='';if(!chat)draw();
    const s=structuredClone(p[key]);
    try{
      if(files.length+s.names.length>16)throw Error('请精简文件，最多 16 个。');
      for(const file of files){
        if(!chat&&editor!==p||p.cancelled)return;
        const ext=file.name.split('.').pop().toLowerCase();
        if(!file.size||file.size>40*1024*1024)throw Error('文件为空或超过 40 MB。');
        let part={};
        if(['jpg','jpeg','png','webp'].includes(ext)){
          s.images.push({src:await normalized(file),label:file.name});
        }else if(['txt','md'].includes(ext)){
          if(file.size>1000000)throw Error('文本过长，请只粘贴本题相关段落。');
          part.text=await file.text();
          if(part.text.includes('\uFFFD')||part.text.includes('\0'))throw Error('无法识别文本编码，请另存为 UTF-8 或直接粘贴文字。');
        }else if(['pdf','docx'].includes(ext)){
          part=await call('parseReference',{ext,base64:(await dataUrl(file)).split(',')[1],range:s.range});
          for(const {label,src} of part.images){
            const bytes=Uint8Array.fromBase64(src.split(',')[1]);
            s.images.push({label:file.name+' · '+label,src:await normalized(new Blob([bytes],{type:src.slice(5,src.indexOf(';'))}))});
          }
        }else throw Error('不支持该格式，请使用 PDF、DOCX、PNG、JPG、WebP、TXT 或 MD。');
        if(part.text)s.text=[s.text,part.text].filter(Boolean).join('\n');
        if(part.warning)s.warning=part.warning;
        if(s.images.length+p[key==='question'?'answer':'question'].images.length>16)throw Error('两栏合计最多 16 张图片，请填写 PDF 页码后重新选择。');
        s.names.push(file.name);
      }
      if(!p.cancelled)p[key]=s;
    }catch(e){p.error=teacherText.problem(e.message);}
    finally{p.working=null;p.cancelled=false;if(editor===p){draw();if(p.error)$('#ref-error')?.scrollIntoView({block:'nearest'});}}
  }

  function review(p,heading){
    const {job,evidence,mode}=p.result;
    const quote=(v)=>{
      if(!v)return '';
      const index=Number(v.source.slice(1))-1;
      return `<div class="ref-quote"><small>${v.cumulative?'累计分':'原文'}　${enc(v.quote)}</small>
        ${index>=0?btn('ref:view:answer:'+index,'对照答案图 '+(index+1),'eye','quiet small'):''}</div>`;
    };
    body(heading+`<div class="ref-heading"><h3>${modeLabel(mode)} · 待核对</h3>${chip(job.criteria.length+' 项　合计 '+job.maxScore+' 分','good')}</div>
      <div class="grid ref-cols ref-review"><div>
      <h3>题干</h3><p>${enc(job.prompt)}</p><h3>参考答案</h3><p>${enc(job.answer)}</p>
      ${job.notes?'<h3>补充说明</h3><p>'+enc(job.notes)+'</p>':''}
      ${sides.map(k=>p[k].images.map((v,i)=>btn('ref:view:'+k+':'+i,(k==='question'?'试卷':'答案')+'图 '+(i+1),'eye','small')).join(' ')).join(' ')}
      </div><div>${job.criteria.map((x,i)=>`<article><div class="spread"><h3>${enc(x.key)}</h3>${chip(x.points+' 分')}</div><p>${enc(x.rule)}</p>${quote(evidence[i])}</article>`).join('')}</div></div>
      <p class="sub ref-tip">${mode==='original'?'请对照原答案逐项核对分数，注意累计分。':'请检查其他正确解法能否得分，以及每一步给几分。'}采用后会替换本题草稿。正式提交前还需确认。</p>`,
      btn('ref:again','调整材料','arrow-left')+btn('ref:apply','采用并编辑','pen-line')+
      (d().count<d().total?btn('ref:trial','采用并试评 '+trialSize()+' 份','flask-conical','primary'):''));
    typeset(modal.querySelector('.ref-review'));
  }
  async function generate(p){
    if(!available(p)||p.working)return;
    if(p.task){
      const index=state.cloud.tasks?.findIndex(t=>t.slice(0,3).join('\n')===p.task.slice(0,3).join('\n'));
      if(!(index>=0))throw Error('当前任务列表已变化，请重新同步考试。');
      p.link=true;close();
      if(!await call('pickTask',{index,calm:calm()}))toast('请在平台核对考试，选择目标题块，再点「使用本题」。');
      return;
    }
    if(!$('#ref-allow')?.checked||blocked()||p.id!==d().id)throw Error('请核对材料和当前题块。');
    p.working='agent';p.error='';draw();
    try{
      await save(false,true);
      if(editor!==p||p.cancelled)return;
      const input={mode:p.mode};
      for(const key of sides)input[key]={text:p[key].text,images:p[key].images.map(v=>v.src)};
      const result=await use('generateRubric',{input,binding:d().binding,allowed:true});
      if(!p.cancelled&&editor===p&&d().id===p.id){
        p.result=result;p.stamp=JSON.stringify(J());
        lastSet={id:p.id,examKey:d().examKey,material:structuredClone({question:p.question,answer:p.answer,mode:p.mode})};
      }
    }catch(e){p.error=teacherText.problem(e.message);}
    finally{
      p.working=null;p.cancelled=false;
      if(editor===p){draw();if(p.error)$('#ref-error')?.scrollIntoView({block:'nearest'});}
    }
  }
  async function action(op,key,value){
    if(op==='task'){
      const task=state.cloud.tasks[Number(key)];
      if(!task)throw Error('请重新同步考试。');
      if(pending?.task.slice(0,3).join('\n')!==task.slice(0,3).join('\n'))pending={task:[...task],...newSet()};
      return show(pending);
    }
    if(op==='open')return open();
    const p=editor;
    if(!p)return;
    if(op==='cancel'){p.cancelled=true;return call('cancelMaterials');}
    if(p.working)return;
    switch(op){
      case 'recommend':guide.recommend(key);return redrawPicker('effort');
      case 'mode':p.mode=key;break;
      case 'clear':p[key]=blankSide();break;
      case 'remove':p[key].images.splice(+value,1);if(!ready(p[key]))p[key]=blankSide();break;
      case 'reuse':
        if(lastSet&&d().examKey&&lastSet.examKey===d().examKey)Object.assign(p,structuredClone(lastSet.material));
        break;
      case 'choose':return $('#ref-'+key).click();
      case 'view':p.view={key,index:+value};zoom=100;break;
      case 'back':p.view=null;break;
      case 'again':p.result=null;break;
      case 'next':return generate(p);
      case 'manual':return go('rubric');
      case 'apply':case 'trial':{
        if(!p.result||p.id!==d()?.id||blocked()||p.stamp!==JSON.stringify(J()))throw Error('关联题块已变化，请重新核对。');
        state.d.job=p.result.job;
        dirty();
        await save();
        p.result=null;await go('rubric');
        if(op==='trial')await ask('trial');
        return;
      }
    }
    p.error='';draw();
  }
  async function forAssistant(key,files,range=''){
    if(files){
      const p=newSet();p.question.range=range;
      await readFiles('question',files,p,true);
      if(p.error)throw Error(p.error);
      return p.question;
    }
    if(!sides.includes(key)||!d())throw Error('请先打开作业。');
    if(current?.id===d().id&&ready(current[key]))return current[key];
    const text=key==='question'?J().prompt:J().answer;
    return {...blankSide(),text:text||''};
  }
  function linked(){
    if(!current||current.id!==d()?.id)return;
    return {id:current.id,sides:sides.filter(k=>ready(current[k])).map(kind=>({
      kind,text:current[kind].text,images:current[kind].images
    }))};
  }
  return {action,banner,reviewBar,captured,reset,forAssistant,linked};
})();
