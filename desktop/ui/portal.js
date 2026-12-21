'use strict';
// The app draws navigation, titles, status and help. Only the bounded content area belongs to the provider.
const integratedCloud=(()=>{
  let observer,cloudView;
  const panel=document.querySelector('#embedded');
  function adjust(){
    const target=panel.querySelector('#remote-slot');
    if(panel.hidden||!target||!cloudView)return;
    const {left:x,top:y,width,height}=target.getBoundingClientRect();
    window.portalRoute('layout',{x,y,width,height,revision:cloudView.revision});
  }
  window.addEventListener('resize',adjust);
  function update(data){
    observer?.disconnect();
    cloudView=data;
    panel.hidden=!data.visible;
    for(const node of [bar,stage,dock])node.inert=data.visible;
    document.documentElement.classList.toggle('with-cloud',data.visible);
    if(!data.visible){panel.innerHTML='';return;}
    if(modal.open)close();
    const label=env.catalog[data.active]?.title||(data.active==='paper'?'题块评阅':'智慧教育云');
    const nav=Object.entries(env.catalog).filter(([k])=>k!=='login'||!state.cloud.connected).map(([k,{title,icon}])=>
      btn('portal:'+k,title,icon,k===data.active?'chosen':'quiet')).join('');
    const tabs=data.tabs.length<2?'':`<div class="portal-tabs">${data.tabs.map((t,i)=>`<div class="row">${btn('portal:select:'+t.id,t.title,'',t.active?'small chosen':'small quiet')}
      ${i?btn('portal:dismiss:'+t.id,'','x','small icon quiet',false,'关闭'+t.title):''}</div>`).join('')}</div>`;
    const slot=`<div id="remote-slot">${data.error?blank('circle-alert','连接中断','检查网络后可重新加载。',btn('portal:reload','重试','refresh-cw')):data.loading?'<span class="status busy">正在连接智慧教育云</span>':''}</div>`;
    const control=btn('portal:work','返回工作台','arrow-left','quiet');
    panel.innerHTML=`<header class="platform-bar">
      <div class="brand"><img src="assets/mark.svg" alt="">自动阅卷</div>
      <div class="grow location ellipsis">智慧教育云　/　${enc(label)}</div>
      ${data.canBack?btn('portal:back','返回上级','chevron-left','small quiet'):''}
      ${btn('portal:reload','刷新','refresh-cw','small quiet')}
      ${data.ready?btn('portal:link','关联题目','scan-line','primary'):''}${control}
      </header>${tabs}
      ${data.login?`<div class="login-layout">
        <div class="login-intro">${school().replace('data-cmd="about"','disabled')}
          <h1>登录智慧教育云</h1>
          <p>账号登录或微信扫码后，自动同步阅卷任务。<br>如需验证码，请在右侧完成验证。</p>
          <img class="login-paper" alt="" src="assets/folio.svg">
          <div class="row">${I('lock-keyhole')}<span>由 www.istudyway.com.cn 提供身份验证</span></div>
        </div><div class="login-panel">${slot}</div></div>`:
      `<div class="platform-body"><aside>${nav}</aside><div class="platform-page">${slot}</div></div>`}`;
    observer=new ResizeObserver(adjust);
    observer.observe(panel.querySelector('#remote-slot'));
    adjust();
  }
  return {update};
})();
