'use strict';
// The app draws navigation, titles, status and help. Only the bounded content area belongs to the provider.
const integratedCloud=(()=>{
  let observer,cloudView,layoutSeq=0;
  const panel=document.querySelector('#embedded');
  const narrow=matchMedia('(max-width: 820px)');
  narrow.addEventListener('change',()=>{if(cloudView?.visible)update(cloudView);});
  function adjust(){
    const target=panel.querySelector('#remote-slot');
    if(panel.hidden||!target||!cloudView)return;
    const {left:x,top:y,width,height}=target.getBoundingClientRect();
    if(width>0&&height>0)window.portalRoute('layout',{profileId:cloudView.profileId,x,y,width,height,
      revision:cloudView.revision,layoutSeq:++layoutSeq});
  }
  window.addEventListener('resize',adjust);
  function mobileBar(data,label){
    const zoom=data.viewportMode==='zoom';
    const mode=env.platform==='android'&&!data.login?
      btn('portal:viewportMode:'+(zoom?'fit':'zoom'),zoom?'整页':'放大','','small cloud-scale',false,zoom?'适应整页':'放大浏览'):'';
    const title=`<strong class="grow ellipsis">${enc(label)}</strong>`;
    const pages=data.tabs.length<2?title:`<button class="quiet cloud-pages" aria-expanded="false"
      aria-controls="cloud-tabs" aria-label="${enc(label)}，切换标签页">${title}${I('chevron-down')}</button>`;
    return btn('portal:work','返回','arrow-left','quiet cloud-return')+pages+mode+
      btn('portal:reload','','refresh-cw','quiet',false,'刷新')+teacherUI.button()+
      (data.canBack?btn('portal:back','','chevron-left','quiet',false,'平台上一页'):'')+
      (data.canForward?btn('portal:forward','','chevron-right','quiet',false,'平台下一页'):'');
  }
  function online(){
    const footer=panel.querySelector('.cloud-confirm');
    if(!footer)return;
    const cloud=state.cloud?.profileId===cloudView.profileId?state.cloud:null;
    const p=cloud?.paper,link=cloudView.ready||p;
    footer.hidden=!link&&!cloud?.syncMessage;
    const text=p?`<b>已识别第 ${enc(p.question)} 题</b><span>满分 ${enc(p.maxScore)} 分 · 剩余 ${Math.max(0,p.total-p.count)} 份</span>`:
      link?'已打开题块，正在读取进度…':enc(cloud?.syncMessage);
    footer.innerHTML=`<div class="grow" role="status">${text}</div>`+
      (link?btn('portal:link','一键关联并开评','','primary',busy()):'');
  }
  function update(data){
    observer?.disconnect();
    cloudView=data;
    panel.hidden=!data.visible;
    for(const node of [bar,stage])node.inert=data.visible;
    renderDock();
    document.documentElement.classList.toggle('with-cloud',data.visible);
    if(!data.visible){panel.innerHTML='';return;}
    if(modal.open)close();
    if(data.handoff){
      // Keep the progress animation and keyboard focus stable across redirects.
      const status=data.handoff+'-'+data.goal;
      if(panel.querySelector('.handoff')?.dataset.status===status)return;
      const failed=data.handoff==='failed';
      const heading=failed?'同步暂未完成':'正在同步阅卷任务';
      const note=failed?'请检查网络后重试，也可以进入平台核对登录状态。':'正在读取本学期的考试与进度。完成后自动返回。';
      panel.innerHTML=`<header class="platform-bar">
        <div class="brand"><img src="assets/mark.svg" alt="">自动阅卷</div>
        <div class="grow location">智慧教育云</div>${teacherUI.button()}${windowTools()}${btn('portal:work','返回'+deskNav.label(state.page),'arrow-left','quiet')}
        </header>
        <div class="handoff" data-status="${status}"><section>
        <img src="assets/folio.svg" alt=""><div role="status" aria-live="polite">
        <h1>${enc(heading)}</h1><p class="sub">${enc(note)}</p></div>
        ${failed?actions(btn('portal:inspect','查看平台','cloud'),btn('portal:retry','重试','refresh-cw','primary')):'<div class="handoff-track" role="progressbar" aria-label="正在同步"></div>'}
        </section></div>`;
      return;
    }
    const label=data.login?'登录':data.active==='paper'?'题块评阅':'阅卷任务';
    const tabs=data.tabs.length<2?'':`<div class="portal-tabs" id="cloud-tabs" ${narrow.matches?'hidden':''}>${data.tabs.map((t,i)=>`<div class="row">${btn('portal:select:'+t.id,t.title,'',t.active?'small chosen':'small quiet')}
      ${i?btn('portal:dismiss:'+t.id,'','x','small icon quiet',false,'关闭'+t.title):''}</div>`).join('')}</div>`;
    const slot=`<div id="remote-slot">${data.error?blank('circle-alert','连接中断','检查网络后可重新加载。',btn('portal:reload',env.platform==='android'?'重新加载':'重试','refresh-cw')):data.loading?'<span class="status busy">正在连接智慧教育云</span>':''}</div>`;
    const control=teacherUI.button()+windowTools()+btn('portal:work','返回'+deskNav.label(state.page),'arrow-left','quiet');
    const toolbar=narrow.matches?mobileBar(data,data.tabs.find(t=>t.active)?.title||label):`
      <div class="brand"><img src="assets/mark.svg" alt="">自动阅卷</div>
      <div class="grow location ellipsis">智慧教育云　/　${enc(label)}</div>
      ${data.canBack?btn('portal:back','平台上一页','chevron-left','small quiet'):''}
      ${data.canForward?btn('portal:forward','平台下一页','chevron-right','small quiet'):''}
      ${btn('portal:reload','刷新','refresh-cw','small quiet')}
      ${data.ready?btn('portal:link','关联题目','scan-line','primary'):''}${control}`;
    panel.innerHTML=`<header class="platform-bar">${toolbar}</header>${tabs}
      ${data.login?`<div class="login-layout">
        <div class="login-intro">${school().replace('data-cmd="about"','disabled')}
          <h1>登录智慧教育云</h1>
          <p>${state.cloud?.expired?'平台登录已过期，请重新验证。':'登录后自动同步任务，重启时恢复有效登录。'}<br>右侧支持账号或微信扫码登录。</p>
          <img class="login-paper" alt="" src="assets/folio.svg">
          <section class="login-memory">
            <span class="tile-icon">${I(state.cloud?.remembered?'shield-check':'lock-keyhole')}</span>
            <div class="grow"><h3>${state.cloud?.remembered?'本机已记住账号和密码':'下次免输入'}</h3>
            <small>${state.cloud?.remembered?'账号登录时自动填入，由你确认登录。':'先在本机保存一次，登录时自动填入。'}</small></div>
            ${btn('cloudAccount:login',state.cloud?.remembered?'更新密码':'记住账号和密码','','small')}
          </section>
          <div class="row">${I('lock-keyhole')}<span>验证由 www.istudyway.com.cn 完成。验证码不会保存。</span></div>
        </div><div class="login-panel">${slot}</div></div>`:
      `<div class="platform-page">${slot}</div>`}
      ${narrow.matches?'<footer class="cloud-confirm" hidden></footer>':''}`;
    online();
    const toggle=panel.querySelector('.cloud-pages');
    if(toggle)toggle.onclick=()=>{
      const list=panel.querySelector('.portal-tabs');
      list.hidden=!list.hidden;
      toggle.setAttribute('aria-expanded',String(!list.hidden));
      adjust();
    };
    observer=new ResizeObserver(adjust);
    observer.observe(panel.querySelector('#remote-slot'));
    adjust();
  }
  function bookmark(){
    if(panel.hidden||cloudView?.handoff||cloudView?.login||cloudView?.error||cloudView?.loading)return null;
    const tab=cloudView?.tabs.find(t=>t.active);
    return tab&&cloudView.visit?{profileId:cloudView.profileId,id:tab.id,visit:cloudView.visit,title:tab.title}:null;
  }
  return {update,bookmark,online};
})();
