'use strict';
// Render semantic form controls. Keep native keyboard, step and input events
// so a mouse interaction and a keyboard edit share the same validation path.
const controls=(()=>{
  function search(id,value,label){
    return `<div class="search-box">${I('search')}
      <input type="search" id="${id}" placeholder="${enc(label)}" aria-label="${enc(label)}" value="${enc(value)}">
      <button class="inside" type="button" data-clear aria-label="清空搜索">${I('x')}</button>
    </div>`;
  }
  function quantity(name,prop,control,locked){
    const id='value-'+prop.replaceAll('.','-');
    const step=(n,label,icon)=>`<button class="inside" type="button" tabindex="-1" aria-controls="${id}" aria-label="${label+enc(name)}" data-step="${n}" ${locked?'disabled':''}>${I(icon)}</button>`;
    return `<div class="field"><label for="${id}">${enc(name)}</label><div class="quantity">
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
    if(!node||node===anchor)return;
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
  return {search,quantity,refresh};
})();
