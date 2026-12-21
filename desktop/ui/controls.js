'use strict';
// Render semantic form controls. Keep native keyboard, step and input events
// so a mouse interaction and a keyboard edit share the same validation path.
const controls=(()=>{
  function search(id,value,label){
    return `<div class="search-box">${I('search')}
      <input type="search" id="${id}" placeholder="${enc(label)}" aria-label="${enc(label)}" aria-keyshortcuts="Control+f Meta+f" value="${enc(value)}">
      <kbd aria-hidden="true">${env.platform==='darwin'?'⌘ F':'Ctrl F'}</kbd>
      <small class="match-count" aria-live="polite"></small>
      <button class="inside" type="button" data-clear aria-label="清空搜索">${I('x')}</button>
    </div>`;
  }
  function quantity(name,prop,control,locked){
    const id='value-'+prop.replaceAll('.','-');
    const step=(n,label,icon)=>`<button class="inside" type="button" tabindex="-1" aria-controls="${id}" aria-label="${label+enc(name)}" data-step="${n}" ${locked?'disabled':''}>${I(icon)}</button>`;
    return `<div class="field"><label for="${id}">${enc(name)}${locked?I('lock-keyhole'):''}</label><div class="quantity">
      ${control.replace('<input ',`<input id="${id}" `)}
      ${step(-1,'减少','minus')}${step(1,'增加','plus')}
    </div></div>`;
  }
  function bounds(input){
    const box=input.closest('.quantity');
    if(!box)return;
    const n=input.valueAsNumber;
    box.querySelector('[data-step="-1"]').disabled=input.disabled||(input.min!==''&&n<=Number(input.min));
    box.querySelector('[data-step="1"]').disabled=input.disabled||(input.max!==''&&n>=Number(input.max));
  }
  function refresh(root){
    hide();
    root.querySelectorAll('.quantity input').forEach(bounds);
    root.querySelectorAll('.search-box input').forEach(matchCount);
    root.querySelectorAll('.prose textarea').forEach(counter);
  }
  document.addEventListener('input',e=>{if(e.target.type==='number')bounds(e.target);});
  document.addEventListener('click',e=>{
    const button=e.target.closest('button.inside');
    if(!button||button.disabled)return;
    const input=button.parentElement.querySelector('input');
    if(input.disabled)return;
    if(button.hasAttribute('data-reveal')){
      const show=input.type==='password';
      input.type=show?'text':'password';
      button.setAttribute('aria-pressed',String(show));
      button.setAttribute('aria-label',show?'隐藏密码':'显示密码');
      return;
    }
    const old=input.value;
    if(button.hasAttribute('data-clear'))input.value='';
    else if(button.dataset.step==='1')input.stepUp();
    else input.stepDown();
    input.focus({preventScroll:true});
    if(input.value!==old){
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
    }
  });
  // Place hints in the top layer so scroll containers and dialogs don't clip
  // them. Text comes from labels, never from password or account fields.
  let anchor,timer;
  const hint=document.createElement('div');
  hint.popover='manual';hint.className='control-hint';hint.role='tooltip';
  function hide(){
    clearTimeout(timer);anchor=null;
    if(hint.isConnected)hint.remove();
  }
  function show(node){
    if(!node||node===anchor||node.disabled)return;
    hide();anchor=node;
    timer=setTimeout(()=>{
      if(!node.isConnected||node!==anchor)return;
      const r=node.getBoundingClientRect();
      hint.textContent=node.dataset.tip;
      (node.closest('dialog')||document.body).append(hint);
      hint.showPopover();
      const left=Math.max(10,Math.min(innerWidth-hint.offsetWidth-10,r.left+(r.width-hint.offsetWidth)/2));
      const top=r.bottom+hint.offsetHeight+17<=innerHeight?r.bottom+9:r.top-hint.offsetHeight-9;
      hint.style.left=left+'px';hint.style.top=Math.max(8,top)+'px';
    },450);
  }
  document.addEventListener('pointerover',e=>show(e.target.closest('[data-tip]')));
  document.addEventListener('pointerout',e=>{if(anchor&&!anchor.contains(e.relatedTarget))hide();});
  document.addEventListener('focusin',e=>{if(e.target.matches('[data-tip]:focus-visible'))show(e.target);});
  for(const event of ['focusout','pointerdown','keydown','scroll','close'])document.addEventListener(event,hide,true);
  window.addEventListener('resize',hide);window.addEventListener('blur',hide);
  function prose(name,prop,value,hint,attrs){
    const id='value-'+prop.replaceAll('.','-');
    const locked=attrs.includes('disabled');
    return `<div class="field prose">
      <div class="prose-label"><label for="${id}">${enc(name)}${locked?I('lock-keyhole'):''}</label>
        <div class="prose-tools"><small data-length></small>
        <button type="button" class="expand" data-expand="${id}" aria-label="${locked?'放大查看':'放大编辑'}${enc(name)}" data-tip="${locked?'放大查看':'放大编辑'}">${I('maximize-2')}</button></div>
      </div><textarea rows="3" id="${id}" ${attrs} placeholder="${enc(hint)}">${enc(value)}</textarea>
    </div>`;
  }
  function counter(el){
    const n=el.closest('.prose,.ref-slot,#writingDesk')?.querySelector('[data-length]');
    if(!n)return;
    const value=el.value;
    const length=/[\uD800-\uDBFF]/.test(value)?Array.from(value).length:value.length;
    n.textContent=length?length.toLocaleString('zh-CN')+' 字':'';
  }
  function matchCount(el){
    const found=el.id==='taskQuery'?document.querySelectorAll('#tasksTable .task-tile').length:document.querySelectorAll('#recordTable tbody tr').length;
    el.parentElement.querySelector('.match-count').textContent=el.value.trim()?found+' '+(el.id==='taskQuery'?'场':'份'):'';
  }
  const writing=document.getElementById('writingDesk');
  let edit;
  function expand(source){
    if(!source||writing.open)return;
    const locked=source.disabled||source.readOnly;
    const title=source.getAttribute('aria-label')||source.labels?.[0]?.textContent||'填写内容';
    const which=source.dataset.bind?.match(/^job\.criteria\.(\d+)\.rule$/);
    const heading=which?'评分项 '+(Number(which[1])+1)+' · '+title:title;
    const keys=env.platform==='darwin'?'⌘':'Ctrl';
    hide();edit={source,value:source.value};
    writing.innerHTML=`<div class="dialog-head">
      <div class="row"><span class="tile-icon">${I(locked?'book-open':'pen-line')}</span><h2 id="writingTitle">${enc(heading)}</h2></div>
      <div class="row"><small data-length></small>${locked?chip('只读'):''}</div>
      </div>
      <div class="writing-body"><textarea aria-labelledby="writingTitle" placeholder="${enc(source.placeholder)}" ${locked?'readonly':''}></textarea></div>
      <div class="dialog-foot"><small class="grow" role="status">${locked?'可以选取文字复制。':'按 '+keys+' + Enter 应用到原填写框。'}</small>
        <button type="button" data-dismiss>${locked?'关闭':'取消'}</button>
        ${locked?'':`<button type="button" class="primary" data-apply>${I('check')}应用修改</button>`}</div>`;
    const area=writing.querySelector('textarea');
    area.value=source.value;counter(area);writing.showModal();area.focus();
    area.setSelectionRange(source.selectionStart||0,source.selectionEnd||0);
    if(source.scrollHeight>source.clientHeight)area.scrollTop=source.scrollTop*area.scrollHeight/source.scrollHeight;
    writing.querySelector('[data-dismiss]').onclick=()=>writing.close();
    const commit=writing.querySelector('[data-apply]');
    if(commit)commit.onclick=()=>{
      if(!source.isConnected||source.disabled||source.value!==edit.value||busy()){
        writing.querySelector('[role=status]').textContent='原内容或任务状态已变化。请先复制文字，再回到原页面核对。';return;
      }
      if(area.value!==source.value){
        source.value=area.value;
        source.dispatchEvent(new Event('input',{bubbles:true}));
        source.dispatchEvent(new Event('change',{bubbles:true}));
      }
      const start=area.selectionStart,end=area.selectionEnd;
      writing.close();
      source.focus({preventScroll:true});source.setSelectionRange(start,end);
    };
  }
  writing.addEventListener('close',()=>{
    if(writing.open)return;
    edit=null;writing.replaceChildren();
  });
  function fieldMessage(el){
    if(el.disabled)return '';
    const prop=el.dataset.bind||'';
    if(el.type==='number'){
      const n=el.valueAsNumber;
      if(!Number.isFinite(n))return '请填写数字';
      if(el.min!==''&&n<Number(el.min))return '最小值为 '+el.min;
      if(el.max!==''&&n>Number(el.max))return '最大值为 '+el.max;
      if(el.validity.stepMismatch)return el.step==='1'?'请填写整数':'按 '+el.step+' 递增';
      return '';
    }
    if(!/^job\.(prompt|answer|criteria\.\d+\.(key|rule))$/.test(prop))return '';
    const value=el.value.trim();
    if(!value)return prop.endsWith('.key')?'请填写评分项名称':prop.endsWith('.rule')?'请填写给分依据':prop.endsWith('answer')?'请填写参考答案':'请填写题干';
    if(prop.endsWith('.key')&&J().criteria.filter(r=>r.key.trim()===value).length>1)return '名称与其他评分项重复';
    return '';
  }
  function validation(el){
    const field=el.closest('.field');if(!field)return true;
    const message=fieldMessage(el);
    let tip=field.querySelector('.field-error');
    if(message){
      if(!tip){
        tip=document.createElement('small');tip.className='field-error';tip.role='alert';
        tip.id='error-'+el.dataset.bind.replaceAll('.','-');field.appendChild(tip);
      }
      tip.textContent=message;el.setAttribute('aria-invalid','true');
      el.setAttribute('aria-errormessage',tip.id);
    }else if(tip){
      tip.remove();el.removeAttribute('aria-invalid');el.removeAttribute('aria-errormessage');
    }
    return !message;
  }
  function validateRubric(){
    const invalid=[...stage.querySelectorAll('[data-bind]')].filter(el=>!validation(el));
    const field=invalid[0];
    if(field){
      field.focus({preventScroll:true});
      field.scrollIntoView({block:'center',behavior:calm()?'instant':'smooth'});
      toast('有 '+invalid.length+' 处需要核对，已定位到第一处。');
      return false;
    }
    if(stage.querySelector('#total .unbalanced')){
      const points=stage.querySelector('.criterion input[type=number]:enabled');
      if(points){
        points.focus();points.select();
        toast('分项合计与满分不符，'+$('#total .unbalanced span').textContent+'。');return false;
      }
    }
    return true;
  }
  document.addEventListener('click',e=>{
    const expandId=e.target.closest('[data-expand]')?.dataset.expand;
    if(expandId)expand(document.getElementById(expandId));
  });
  document.addEventListener('focusout',e=>{
    const el=e.target;
    if(!el.matches?.('input[type=number][data-bind]')||el.closest('.quantity')?.contains(e.relatedTarget))return;
    // Don't move a target from under the pointer during a click.
    requestAnimationFrame(()=>{if(el.isConnected&&el!==document.activeElement)validation(el);});
  });
  document.addEventListener('input',e=>{
    const el=e.target;
    if(el.tagName==='TEXTAREA')counter(el);
    if(!el.dataset.bind||e.isComposing)return;
    if(el.hasAttribute('aria-errormessage'))validation(el);
    if(el.dataset.bind.endsWith('.key'))queueMicrotask(()=>{
      stage.querySelectorAll('input[data-bind$=".key"][aria-invalid]').forEach(validation);
    });
  });
  document.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.isComposing||e.keyCode===229)return;
    if(writing.open){
      if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){
        e.preventDefault();writing.querySelector('[data-apply]')?.click();
      }
      return;
    }
    if(modal.open||!$('#embedded').hidden)return;
    if((e.metaKey||e.ctrlKey)&&!e.altKey&&e.key.toLowerCase()==='f'){
      const search=stage.querySelector('input[type=search]');
      if(search){e.preventDefault();search.focus();search.select();}
    }else if(e.key==='Escape'&&e.target.type==='search'&&e.target.value){
      e.preventDefault();e.target.parentElement.querySelector('[data-clear]').click();
    }
  });
  const motion=new Set();
  function arrive(target,dir=0){
    if(!target||calm())return;
    for(const current of motion)if(current.effect?.target===target)current.cancel();
    const keyframes=dir?[{opacity:.42,transform:'translateX('+(dir*14)+'px)'},{opacity:1,transform:'none'}]:
      [{opacity:.55,transform:'translateY(6px)'},{opacity:1,transform:'none'}];
    const tween=target.animate(keyframes,{duration:dir?255:215,easing:'cubic-bezier(.2,.74,.24,1)'});
    motion.add(tween);tween.onfinish=tween.oncancel=()=>motion.delete(tween);
  }
  function stopMotion(){for(const a of motion)a.cancel();motion.clear();}
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change',e=>{if(e.matches)stopMotion();});
  return {search,quantity,prose,refresh,matchCount,validateRubric,arrive,stopMotion};
})();
