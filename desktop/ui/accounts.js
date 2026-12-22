'use strict';
const accountsUI=(()=>{
  const sites={internal:'国内站',global:'国际站',custom:'自定义网关'};
  const reasons={rateLimited:'请求频繁，短时限流',quotaExhausted:'可用额度不足',authFailed:'鉴权失败，请检查登录或密钥'};
  const profiles=()=>[{id:'qr',name:'微信扫码',serviceRoute:'internal'},...(env.account?.profiles||[])];
  const active=()=>env.account?.active?.profileId||'qr';
  const lookup=id=>profiles().find(p=>p.id===id);
  const title=p=>!p?'账号库未解锁':p.id==='qr'?p.name:p.name+' API · '+sites[p.environment];
  const recipient=k=>{
    if(k!=='codebuddy')return names[k];
    const p=lookup(active());
    return 'CodeBuddy · '+title(p)+(p?.baseUrl?' · '+p.baseUrl:'');
  };
  function author(r){
    if(!r?.profileId)return '历史账号未记录';
    if(r.authMode==='qr')return '扫码账号';
    return (lookup(r.profileId)?.name||'已删除账号')+' · '+r.profileId.slice(0,8);
  }
  const status={known:'完整',partial:'部分统计',unknown:'未返回'};
  function amount(x,key='credits'){
    const quality=x?.[key==='credits'?'creditStatus':'tokenStatus'];
    if(x?.[key]==null)return quality==='partial'?'部分统计':'未返回';
    return x[key].toLocaleString('zh-CN',{maximumFractionDigits:10})+(quality==='partial'?'（部分统计）':'');
  }
  function cost(x){
    return !x?.starts?'暂无调用':amount(x)+(x.credits!=null?' 积分':'')+' · '+x.modelCalls+' 次调用 / '+x.starts+' 次启动';
  }
  function incident(x){
    if(!x)return '暂无限流记录';
    return '最近 '+fmt(x.at)+' '+reasons[x.reason]+(x.resetAt?' · 重置 '+fmt(x.resetAt):'');
  }
  function card(engine,settings){
    const cb=engine==='codebuddy',p=lookup(active()),locked=cb&&env.account?.locked;
    const usage=cb?env.usage?.codebuddy?.[active()]:env.usage?.doubao;
    const connection=usage?.connection;
    const label=locked?'账号库未解锁':!env.components[engine]?'组件缺失':
      connection?(connection.ok?'上次连接成功':'上次鉴权失败'):'连接待验证';
    const row=(k,x)=>`<div><span>${k}</span><b>${enc(cb?cost(x):x?x.modelCalls+' 次调用 / '+x.starts+' 次启动':'—')}</b></div>`;
    const detail=(k,x)=>`<small>${k}积分 · ${status[x?.creditStatus]||'未返回'}　Token · ${amount(x,'tokens')}${x?.tokenStatus==='known'?'（完整）':''}</small>`;
    return `<section class="usage-card ${cb?'buddy':''}">
      <div class="spread"><h3>${names[engine]}</h3>${chip(label,connection?.ok&&!locked?'good':'')}</div>
      ${locked?'<p class="warn">无法读取加密账号，请解锁系统钥匙串后重启。</p>':`
      <small>${cb?enc(title(p)):'官方 CLI 暂未开放余额直查'}</small>
      ${cb&&p?.baseUrl?'<small class="warn">答卷将发往 '+enc(p.baseUrl)+'</small>':''}
      <div class="usage-grid">${cb?row('本次',usage?.run):''}${row('今日',usage?.today)}${row('本作业',usage?.job)}</div>
      ${cb?detail('本次',usage?.run)+(settings?detail('今日',usage?.today)+(d()?detail('本作业',usage?.job):''):''):''}
      <small>${enc(incident(usage?.incident))}</small>`}
      ${cb&&settings?`<label class="row"><input type="checkbox" data-cmd="acct:auto" ${env.autoSwitch?'checked':''} ${busy()||locked?'disabled':''}>当前账号失效或限流时自动切换其他已保存的同站点账号</label>`:''}
      ${actions(settings?btn('auth:'+engine,'扫码登录','scan-line','small',busy()||!env.components[engine]):'',
        cb?btn('acct:switch','切换账号','','small',locked||busy())+btn('acct:manage','管理 API Key','','small',locked||busy()):'',
        btn('acct:official:'+engine,cb?'查看官方额度':'豆包官网','square-arrow-out-up-right','quiet small'))}
    </section>`;
  }
  function cards(settings=false){
    return '<div class="usage-cards" data-settings="'+Number(settings)+'">'+content(settings)+'</div>';
  }
  function content(settings){
    return '<div class="spread"><h3>账号与积分</h3><small>仅统计本机消耗</small></div>'+
      (env.usage?.broken?'<p class="warn">用量账本无法读取，统计不完整。</p>':'')+
      (!settings&&d()?.settings.engine==='codebuddy'?['codebuddy','doubao']:['doubao','codebuddy']).map(k=>card(k,settings)).join('');
  }
  let serial=0,loadedId,paused;
  async function refresh(){
    const id=d()?.id,request=++serial;
    const update=await call('accounts',{id});
    if(request!==serial||d()?.id!==id||!update)return;
    loadedId=id;Object.assign(env,update);
    for(const el of document.querySelectorAll('.usage-cards'))el.innerHTML=content(el.dataset.settings==='1');
  }
  function sync(){
    if(env.account&&loadedId!==d()?.id)refresh().catch(()=>{});
  }
  setInterval(()=>{
    if(env?.account&&document.querySelector('.usage-cards')&&(!document.hidden||busy()))refresh().catch(()=>{});
  },5000);
  function item(p,editing,stop){
    const current=active()===p.id;
    const stats=env.usage?.codebuddy?.[p.id];
    const same=p.serviceRoute===(stop?.interruption.serviceRoute||env.account.serviceRoute);
    const canResume=stop?.resumeToken&&same;
    return `<div class="usage-card">
      <div class="spread"><h3>${enc(title(p))} ${enc(p.tail)}</h3>${current?chip('当前启用','good'):''}</div>
      ${p.baseUrl?'<small class="warn">答卷将发往 '+enc(p.baseUrl)+'</small>':''}
      <small>今日 ${cost(stats?.today)} · ${incident(stats?.incident)}</small>
      ${actions(!current?btn('acct:'+(canResume?'resume':'use')+':'+p.id,canResume?'切换并继续'+modes[stop.interruption.nextMode]:same?'切换账号':'切换并重新确认','','primary small'):'',
        editing?btn('acct:test:'+p.id,'测试连接','','small')+(p.id==='qr'?btn('auth:codebuddy','微信扫码','','small'):
          btn('acct:edit:'+p.id,'编辑','','small')+btn('acct:remove:'+p.id,'删除','','small danger',current,current?'请先切换至其他账号再删除':'')):'')}
    </div>`;
  }
  function manage(editing=true){
    dialog(editing?'管理 CodeBuddy API Key':'切换 CodeBuddy 账号',
      `<div class="col"><p>同站点切换可沿用有效试评。更换站点或网关，正式批阅前须重新试评。</p>
      ${editing?'<small>密钥由系统加密保存。测试连接将用 DeepSeek V4.1 Flash 发一条文字请求，会消耗额度。扫码登录不会自动启用该账号。</small>':''}
      ${profiles().map(p=>item(p,editing)).join('')}</div>`,
      btn('settings','返回设置')+btn('acct:edit','新增 API Key','plus','primary'));
  }
  function edit(id){
    const p=lookup(id),site=p?.environment||'internal';
    dialog(p?'编辑 API 档案':'新增 API Key',`<div class="col">
      <label class="field">账号名称<input id="cbName" maxlength="48" autocomplete="off" value="${enc(p?.name)}" placeholder="例如 主号"></label>
      <label class="field">API Key<input id="cbKey" type="password" autocomplete="new-password" spellcheck="false" placeholder="${p?'留空保留 '+p.tail:'输入密钥'}"></label>
      <label class="field">服务站点<select id="cbSite">${Object.entries(sites).map(([key,v])=>`<option value="${key}" ${key===site?'selected':''}>${v}</option>`).join('')}</select></label>
      <div id="cbCustom"><label class="field">Base URL<input id="cbUrl" type="url" autocomplete="off" value="${enc(p?.baseUrl)}" placeholder="https://gateway.example.com/v1"></label>
      <p class="warn">仅限兼容 CodeBuddy Chat 协议的服务，答卷将发往该地址。请确认服务可信。更换地址时须重新输入密钥。</p></div>
      <small>仅在本机加密保存。新增后请手动切换账号。</small></div>`,
      btn('acct:manage','取消')+btn('acct:save:'+(id||''),'加密保存','lock-keyhole','primary'),'',()=>{$('#cbKey').value='';});
    const update=()=>{$('#cbCustom').hidden=$('#cbSite').value!=='custom';};
    $('#cbSite').onchange=update;update();$('#cbName').focus();
  }
  async function change(action,id,data={}){
    await save();
    const body={action,profileId:id,...data};
    const was=env.account.serviceRoute;
    const result=await use('accountChange',body);
    Object.assign(env,result);
    if(d()&&!state.dirty)state.d=await use('get');
    render();
    if(action==='switch'){
      close();
      if(was!==result.account.serviceRoute&&d()?.settings.engine==='codebuddy'&&state.page==='run'){
        return toast('站点已切换。请重新确认服务，正式批阅前先完成试评。');
      }
      toast('已启用 '+title(lookup(active()))+'。');
    }else manage();
  }
  async function interruption(data){
    paused=data;
    await refresh();
    if(busy()||d()?.id!==data.id)return;
    const t=data.interruption,cb=t.engine==='codebuddy',other=cb?'doubao':'codebuddy';
    const otherStats=cb?env.usage?.doubao:env.usage?.codebuddy?.[active()];
    const list=cb&&!env.account.locked?profiles().filter(p=>p.id!==t.profileId):[];
    const next=advice.selection(C(),'engine',other,env.models,env.modelCatalog);
    const changed=d().checked&&(next.model!==C().model||next.effort!==C().effort);
    const available=env.components[other]&&!(other==='codebuddy'&&env.account.locked)&&!t.pending&&!d().revision;
    const pending=t.pending?'有 '+t.pending+' 份待查回，请先核对提交。':
      t.nextMode==='audit'?'抽查不改分，已保存的批次可以继续。':t.nextMode==='revision'?'请核对回评记录。':t.nextMode==='trial'?'试评不提交成绩。':
      ['once','full'].includes(t.nextMode)?'本批未提交，没有待查回记录。':'未领取学生答卷。';
    const action=changed?'切换并核对模型':t.nextMode==='audit'?'切换并重新确认抽查':'切换并重新试评';
    dialog(names[t.engine]+' · '+reasons[data.reason],`<div class="col">
      ${tip('已核对 '+t.checked+' 份 · 已阅 '+t.progress+' / '+t.total+' 份',pending+(data.resetAt?' 服务重置时间 '+fmt(data.resetAt):''))}
      ${cb?'<h3>当前账号 · '+enc(title(lookup(t.profileId)))+'</h3>':''}
      <small>自动续批已停止。请选择要使用的账号。继续原任务会按已确认的范围调用模型和核对进度。${online()&&['once','full'].includes(t.nextMode)?'正式批阅仍会提交平台。':''}</small>
      ${!t.pending?list.map(p=>item(p,false,data)).join(''):''}
      ${available?'<div class="usage-card"><h3>'+enc(recipient(other))+'</h3><small>今日 '+(cb?(otherStats?.today?.modelCalls||0)+' 次调用':cost(otherStats?.today))+'</small><small>沿用细则。'+
        (changed?'另一服务不支持原模型或强度，已有成绩需先变更回评。':'更换服务需要重新确认，正式续批前请重新试评。')+
        '</small>'+btn('acct:other:'+other,action,'','small')+'</div>':''}</div>`,
      btn('close','稍后处理')+btn('settings','账号与设置')+(t.pending?btn('run:verify','核对提交','','primary'):''));
  }
  async function action(cmd,id){
    switch(cmd){
      case 'auto':
        await call('autoSwitch',{enabled:!env.autoSwitch});
        return refresh();
      case 'official':return call('official',{engine:id});
      case 'switch':case 'manage':await refresh();return manage(cmd==='manage');
      case 'edit':return edit(id);
      case 'save':{
        const input=$('#cbKey'),apiKey=input.value;input.value='';
        return change('save',id,{name:$('#cbName').value,environment:$('#cbSite').value,baseUrl:$('#cbUrl').value,apiKey});
      }
      case 'remove':return dialog('删除 API 档案',tip(title(lookup(id)),'删除本机保存的密钥，保留历史消耗与评分记录。'),btn('acct:manage','取消')+btn('acct:delete:'+id,'确认删除','','danger'));
      case 'delete':return change('delete',id);
      case 'use':return change('switch',id);
      case 'test':{
        toast('正在测试连接…');
        const r=await use('testProfile',{profileId:id});
        await refresh();
        toast(r.ok?'连接成功。':reasons[r.reason]||'连接未通过，请检查站点、密钥和模型。');return;
      }
      case 'resume':{
        const result=await use('resumeAccount',{token:paused.resumeToken,profileId:id});
        Object.assign(env,result);close();await go('run');render();return;
      }
      case 'other':{
        const next=advice.selection(C(),'engine',id,env.models,env.modelCatalog);
        Object.assign(C(),next);dirty();await save(true);close();await go('run');render();
        if(originalService())return toast('此服务不支持原评分条件，请核对模型和强度，再按新标准重评。');
        return ask(paused.interruption.nextMode==='audit'?'audit':'trial');
      }
    }
  }
  return {cards,refresh,sync,action,author,recipient,interruption};
})();

// Teacher partitions are independent of the scoring service account library.
const teacherUI=(()=>{
  const profiles=()=>state.teachers?.profiles||[];
  const lookup=id=>profiles().find(p=>p.id===id);
  const current=()=>lookup(state.teachers?.activeId);
  const title=p=>p?.lastTeacherName||p?.name||'教师档案';
  const owner=x=>x.cloudProfileId?' · '+enc(lookup(x.cloudProfileId)?.name||'已移除档案'):'';
  function button(){
    const p=current();
    return `<button class="teacher-switch small" data-cmd="teacher:list" aria-label="切换教师档案" data-tip="${enc(p?.name)} · ${p?.online?'在线':'未登录'}" ${busy()?'disabled':''}>
      <i class="${p?.online?'connected':''}"></i><span class="ellipsis">${enc(title(p))}</span>${I('chevron-down')}</button>`;
  }
  function rows(){
    return profiles().map(p=>`<div class="teacher-row ${p.active?'current':''}">
      <div class="grow"><div class="row"><b class="ellipsis">${enc(p.name)}</b>${p.active?chip('当前','good'):''}</div>
      <small>${p.online?'在线':'未登录'} · ${p.lastTeacherName?'上次识别为 '+enc(p.lastTeacherName):'尚未识别教师'}</small></div>
      ${actions(p.active?btn('cloud:'+(p.online?'resume':'login'),p.online?'打开平台':'登录','cloud','small',busy()):
        btn('teacher:switch:'+p.id,'切换','','small primary',busy()),
        btn('teacher:edit:'+p.id,'重命名','','small quiet',busy()),
        p.active?'':btn('teacher:askClear:'+p.id,'清除登录','','small quiet',busy())+
          btn('teacher:delete:'+p.id,'移除','','small quiet warn',busy()))}</div>`).join('');
  }
  function list(){
    return `<div class="teacher-list">${rows()}</div><div class="spread"><small>各自保留登录，切换时不用退出。</small>${btn('teacher:add','新建教师','plus','small',busy())}</div>`;
  }
  function warning(){
    if(!online()||!d().binding||state.page==='home')return '';
    const owner=d().cloudProfileId,other=owner&&owner!==state.teachers?.activeId;
    const p=lookup(owner);
    if(!other&&(!state.cloud?.paper||state.cloud.paper.binding===d().binding))return '';
    const msg=other?(p?'当前档案为 '+title(current())+'，本题属于 '+title(p)+'。':'本题所属的教师档案已移除。'):
      '当前阅卷页的教师或题目与本作业不符。';
    return `<div class="teacher-warning spread" role="alert"><b>${enc(msg)} 已暂停在线操作。</b>
      ${other?(p?btn('teacher:switch:'+p.id,'切回'+title(p),'','small primary',busy()):''):
        btn('cloud:resume','核对平台','cloud','small',busy())}</div>`;
  }
  function sync(){
    const box=$('.teacher-list');
    if(box)box.innerHTML=rows();
    for(const el of document.querySelectorAll('.teacher-switch'))el.outerHTML=button();
    const banner=$('.teacher-warning');
    if(banner)banner.remove();
    stage.insertAdjacentHTML('afterbegin',warning());
  }
  function show(){
    dialog('切换智慧教育云教师',list(),btn('settings','账号与设置','sliders-horizontal','quiet')+btn('close','完成'));
  }
  async function action(op,profileId){
    if(busy())return;
    const p=lookup(profileId);
    if(op==='list'){
      const fromPortal=deskNav.cloudOpen();
      await deskNav.hideCloud();
      show();
      if(fromPortal)modal.classList.add('from-portal');
      return;
    }
    if(op==='add'||op==='edit'){
      dialog(p?'重命名教师档案':'新建教师档案',`<label class="field"><span>教师备注</span>
        <input id="teacherName" autocomplete="off" maxlength="16" value="${enc(p?.name)}" placeholder="例如  高三数学">
        <small>仅用汉字或字母，请勿填写账号、手机号或密码。</small></label>`,
        btn('teacher:list','取消')+btn('teacher:save:'+(profileId||''),p?'保存':'创建并登录','','primary'));
      $('#teacherName').select();return;
    }
    if(op==='askClear')return dialog('清除「'+p.name+'」的登录？',tip('保留教师档案和本机作业','仅清除此教师的登录、网页数据和保存的账号密码。'),
      btn('teacher:list','取消')+btn('teacher:clear:'+profileId,'确认清除','','danger'));
    if(op==='delete')return dialog('移除「'+p.name+'」？',tip('只清除此教师的登录和保存的密码','本机作业和成绩会保留。关联到此档案的作业将无法继续在线批阅。'),
      btn('teacher:list','取消')+btn('teacher:remove:'+profileId,'确认移除','','danger'));
    const fromPortal=modal.classList.contains('from-portal');
    const name=$('#teacherName')?.value;
    await save();
    if(op==='remove'||op==='clear'){await call(op==='clear'?'clearCloud':'removeCloudProfile',{profileId});return show();}
    if(op==='save'&&profileId){await call('renameCloudProfile',{profileId,name});return show();}
    const result=op==='switch'?await call('switchCloudProfile',{profileId}):await call('createCloudProfile',{name});
    close();
    if(fromPortal||!lookup(result.activeId)?.online)
      return call('openCloud',{key:op==='switch'?'resume':'login',profileId:result.activeId});
    toast('已切换到'+title(current())+'。');
  }
  return {button,list,warning,sync,action,owner};
})();
