'use strict';
const assistantReader=(()=>{
  const lib=assistantLibrary;
  let cancel=null;
  function choose(plan={},existing=[]){
    const x=d(),id=x?.id;
    const counts=lib.counts(x);
    const options=Object.keys(lib.groups).filter(k=>k==='upload'||!!x&&(k==='question'||k==='answer'||(k==='history'?online()&&x.binding:counts[k])));
    const used=existing.reduce((n,r)=>n+r.pages.length,0);
    const fallback=options.find(k=>counts[k])||'upload';
    const initial=options.includes(plan.group)?plan.group:plan.group?'upload':fallback;
    const ordinal=plan.number||1;
    return new Promise(resolve=>{
      const reader=document.createElement('dialog');
      reader.id='assistantReader';reader.className='large';reader.setAttribute('aria-label','选卷与看原图');
      reader.innerHTML=`<div class="dialog-head"><h2>选卷与看原图</h2><button data-read="cancel" class="icon quiet" aria-label="取消选卷">${I('x')}</button></div>
        <div class="dialog-main">
          <div class="reader-pick">
          <label class="field"><span>材料来源</span><select id="readerKind">${options.map(k=>'<option value="'+k+'" '+(initial===k?'selected':'')+'>'+lib.groups[k]+(counts[k]?' · '+counts[k]+' 份':'')+'</option>').join('')}</select></label>
          <label class="field" id="indexField"><span>第几份（按原始顺序）</span><input id="readerNumber" inputmode="numeric" value="${ordinal}"></label>
          <label class="field" id="rangeField" hidden><span>PDF 页码（可选）</span><input id="readerRange" placeholder="例如 2,4-6"></label>
          <button data-read="load">读取原图</button>
          <input id="readerFile" type="file" multiple hidden accept=".pdf,.docx,.png,.jpg,.jpeg,.webp,.txt,.md">
          </div>
          <div id="readerStatus" role="status"></div>
          <div id="readerContent"></div>
        </div>
        <div class="dialog-foot"><small class="grow">仅在本机预览。加入对话后，确认发送才会交给模型。</small>
          <button data-read="cancel">返回</button><button class="primary" data-read="attach" disabled>加入对话</button></div>`;
      document.body.append(reader);
      const get=sel=>reader.querySelector(sel),kind=get('#readerKind'),number=get('#readerNumber'),file=get('#readerFile'),content=get('#readerContent'),submit=get('[data-read="attach"]'),load=get('[data-read="load"]');
      let data,serial=0,closed=false,waiting=false;
      const finish=value=>{
        if(closed)return;
        closed=true;serial++;cancel=null;
        if(waiting&&kind.value==='upload')call('cancelMaterials').catch(()=>{});
        reader.close();reader.remove();resolve(value);
      };
      const status=(text,err=false)=>{const el=get('#readerStatus');el.textContent=text;el.className=err?'warn':'sub';};
      function reset(){
        data=null;serial++;content.replaceChildren();submit.disabled=true;
        const k=kind.value;
        get('#indexField').hidden=!['trial','formal','audit','pending','local','history'].includes(k);
        get('#rangeField').hidden=k!=='upload';load.textContent=k==='upload'?'选择文件':k==='history'?'从平台读取':'读取材料';
        status(k==='upload'?'支持 PDF、Word、图片或文本。最多 16 张图片。文件名不会发给模型。':k==='history'?'只查询本题已阅清单和所选原卷，不重新领卷。':'序号按此来源中原始顺序计算，不随筛选或排序改变。');
      }
      const selected=()=>Array.from(reader.querySelectorAll('[data-page]:checked')).map(el=>data.pages[+el.dataset.page]);
      function update(){
        const n=selected().length;
        submit.disabled=waiting||!data||(!n&&!data.text)||used+n>16;
        submit.textContent=n?'加入 '+n+' 页':'加入对话';
        if(n+used>16)status('两次选择合计超过 16 页，请减少勾选。',true);
        else if(data)status(data.title+'　·　'+(data.pages.length?'共 '+data.pages.length+' 页，已选 '+n+' 页':'已读取文字')+'　·　点图片放大');
      }
      function display(v,page){
        data=v;
        if(!v.pages.length&&!v.text)throw Error('本机没有这份原图。可选「平台已阅」或直接上传文件。');
        const hasPage=page&&v.pages.some(p=>p.page===page);
        if(page&&!hasPage)throw Error('这份答卷没有第 '+page+' 页。');
        const notes=v.row?.result||v.row?.review;
        content.innerHTML=`<div class="reader-checks">
          ${v.kind==='upload'?'<label class="row"><input type="checkbox" id="readerTeacher">这是教师原题或参考答案，可用于拟定细则</label>':''}
          ${notes?'<label class="row"><input id="readerNotes" type="checkbox" '+(plan.notes?'checked':'')+'>附上各次评分和评语</label>':''}
          ${v.pages.length>1?'<button data-read="all" class="small">全选页面</button><button data-read="none" class="small">取消全选</button>':''}</div>
          ${v.text?'<p class="reader-text">'+enc(v.text)+'</p>':''}
          ${notes?'<details><summary>查看本机评分和评语</summary><p class="reader-text">'+enc(lib.evidence(v.row,true))+'</p></details>':''}
          <div class="reader-grid">${v.pages.map((p,i)=>`<section>
            <label class="row"><input type="checkbox" data-page="${i}" ${!hasPage||p.page===page?'checked':''}>${enc(p.label||'第 '+p.page+' 页')}</label>
            <button data-read="zoom" type="button" aria-label="查看第 ${p.page} 页"><img src="${p.src}" alt="第 ${p.page} 页原图"></button></section>`).join('')}</div>`;
      }
      async function read(files,page){
        if(waiting||closed)return;
        reset();const nonce=serial,k=kind.value,n=Number(number.value);
        if(k==='upload'&&!files){file.value='';file.click();return;}
        waiting=true;load.disabled=kind.disabled=number.disabled=true;
        status(k==='history'?'正在核对平台已阅记录…':'正在本机读取材料…');
        try{
          if(['upload','question','answer'].includes(k)){
            const part=await materials.forAssistant(k,files,get('#readerRange').value);
            if(closed||id!==d()?.id||nonce!==serial)return;
            const text=part.text.trim();
            if(text.length>16000)throw Error('文本较长，请在文件中截取本题后再添加。');
            display({kind:k,title:lib.groups[k],text,pages:part.images.map((im,i)=>({page:Number(/ · 第 (\d+) 页$/.exec(im.label)?.[1])||i+1,src:im.src,label:im.label}))},page);
          }else{
            if(!x||!Number.isSafeInteger(n)||n<1||k!=='history'&&n>counts[k])throw Error('请填写现有答卷序号。');
            let row,images;
            if(k==='history'){
              if(busy())throw Error('批阅中请先看本机原图。');
              const h=await use('history');row=h.rows.find(r=>r.number===n);
              if(!row)throw Error('平台没有找到这一份已阅记录。');
              if(!closed&&id===d()?.id)images=await use('fetchImage',{paper:row.id});
            }else{
              row=lib.rows(x,k)[n-1];
              images=await use('image',{row:{batch:row.batch,index:row.index,file:row.file,id:row.id}});
            }
            if(closed||nonce!==serial||id!==d()?.id)return;
            display({kind:k,number:n,row,title:lib.groups[k]+'第 '+n+' 份',pages:images.map((src,i)=>{
              if(!/^data:image\/(?:jpeg|png);base64,[a-zA-Z0-9+/=]+$/.test(src))throw Error('原图无法读取。');
              return {page:i+1,src};
            })},page);
          }
        }catch(e){data=null;if(!closed)status(teacherText.problem(e.message),true);}
        finally{waiting=false;load.disabled=kind.disabled=number.disabled=false;if(!closed)update();}
      }
      reader.addEventListener('cancel',e=>{e.preventDefault();finish(null);});
      reader.onclick=e=>{
        const b=e.target.closest('[data-read]');if(!b)return;
        switch(b.dataset.read){
          case 'load':return read();
          case 'cancel':return finish(null);
          case 'zoom':return b.closest('section').classList.toggle('enlarged');
          case 'all':case 'none':for(const box of reader.querySelectorAll('[data-page]'))box.checked=b.dataset.read==='all';return update();
          case 'attach':{
            if(!data||id!==d()?.id||submit.disabled)return;
            const v={kind:data.kind,number:data.number,title:data.title,text:data.text,teacher:!!get('#readerTeacher')?.checked,
              pages:selected().map(({src,page})=>({src,page})),notes:get('#readerNotes')?.checked?lib.evidence(data.row,true):undefined};
            return finish(v);
          }
        }
      };
      cancel=()=>finish(null);
      number.oninput=reset;number.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)read();};
      get('#readerRange').oninput=reset;
      kind.onchange=()=>{number.value='1';reset();if(!['upload','history'].includes(kind.value))read();};
      content.onchange=update;file.onchange=()=>{if(file.files.length)read(Array.from(file.files));};
      showDialog(reader);reset();
      if(plan.group&&!options.includes(plan.group))status('没有找到该来源的记录，请选择其他来源。',true);
      else if(!plan.group&&plan.number&&options.filter(k=>counts[k]).length>1)status('本题有多种来源。请先确认读取试评还是已阅答卷，再点「读取材料」。');
      else if(initial!=='upload'&&(initial!=='history'||plan.number))read(undefined,plan.page);
    });
  }
  function describe(v){
    return v.title+(v.kind==='upload'?(v.teacher?'（教师材料）':'（仅分析）'):'')+(v.pages.length?' · 第 '+v.pages.map(p=>p.page).join('、')+' 页':'')+(v.text?' · 文字 '+v.text.length+' 字':'')+(v.notes?' · 含评分和评语':'');
  }
  function confirm(sources,cfg,include){
    return new Promise(resolve=>{
      const reader=document.createElement('dialog');
      reader.id='assistantConfirm';reader.setAttribute('aria-label','核对发送范围');
      const q=d()?taskLabel():'未关联题目';
      function taskLabel(){return (J().exam||'当前作业')+' · 第 '+(J().question||'—')+' 题';}
      reader.innerHTML=`<div class="dialog-head"><h2>核对要发给模型的材料</h2></div>
        <div class="dialog-main"><h3>${enc(q)}</h3><p>${enc(accountsUI.recipient(cfg.engine)+' · '+cfg.model+' / '+cfg.effort)}</p>
        <ol>${sources.map(v=>'<li>'+enc(describe(v))+'</li>').join('')}</ol>
        <p class="sub">同时发送本次提问和本题统计。${include?'包含当前题干、参考答案和细则。':''}请确认有权发送所选内容。服务限制请求时，助手会稍后用相同材料再试一次。读取原图不会领新卷、提交或改分。</p>
        </div><div class="dialog-foot"><button data-no>返回核对</button><button class="primary" data-yes>允许发送并读取</button></div>`;
      document.body.append(reader);
      const finish=value=>{cancel=null;reader.close();reader.remove();resolve(value);};
      cancel=()=>finish(false);
      reader.querySelector('[data-no]').onclick=cancel;
      reader.querySelector('[data-yes]').onclick=()=>finish(true);
      reader.addEventListener('cancel',e=>{e.preventDefault();cancel();});
      showDialog(reader);
    });
  }
  return {choose,confirm,describe,close:()=>cancel?.()};
})();
