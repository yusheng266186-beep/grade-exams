'use strict';
// Same offline renderer adapter as android-host.test.cjs. Set GRADE_LAYOUT_SHOTS
// to an output directory to keep the viewport screenshots for manual review.
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {reviewFixture}=require('./review-ui.cjs');
const adapter=process.env.GRADE_TEST_WITH_PAGE;

// Run in Chromium. Check the whole scrollable page, including panels below the fold.
// Intentional scrollers (filter strips, guide tabs, code and tables) have to fit
// their parent, but their own content may be wider.
function inspect(){
  const dialog=Array.from(document.querySelectorAll('dialog[open]')).at(-1);
  const cloud=!document.querySelector('#embedded').hidden;
  const root=dialog||(cloud?document.querySelector('#embedded'):document.body);
  const rect=el=>el.getBoundingClientRect();
  const visible=el=>el.clientWidth&&el.clientHeight&&getComputedStyle(el).visibility==='visible';
  const all=selector=>Array.from(root.querySelectorAll(selector)).filter(visible);
  const name=el=>el.id||el.dataset.cmd||el.className||el.tagName;
  const errors=[];
  const core=`#bar,.bar-tools,#stage,#dock,.welcome,.welcome-copy,.online-head,.linked,.school-line,.task-toolbar,
    .task-filter,.task-tile,.task-heading,.task-actions,.head,.panel,.grid,.split,.ref-bar,.criteria-list,.service-config,
    .archive-notice,.peer-overview,.peer-table,.usage-card,.teacher-row,.teacher-list,.records-tools,#recordTable,
    #recordTable tr,.actions,.joblist,.job,.search-box,
    .platform-bar,.login-layout,.platform-page,#remote-slot,.cloud-confirm,.dialog-head,.dialog-main,.dialog-foot,
    .guide-wrap,.guide-wrap section,.writing-body,.pair,.model-list,.ref-slot,.ref-models,.rule-form,.qr-login,
    .sheet-grid,#sheetNotes,.edit-panel,.touch-scores,#confirmScore,.assist-topic,#brainTopic,#brainControls,.reader-pick,
    .assist-actions,.assist-entry,#assistFiles,#assistLog,.assist-msg,.brain-text,.brain-images,.brain-confirm,button`;
  for(const el of [document.documentElement,document.body,root,...all(core)]){
    if(el.scrollWidth>el.clientWidth+1)errors.push([name(el),'overflow',el.scrollWidth,el.clientWidth]);
  }
  for(const el of all('h1,h2,h3,.sub,#ref-next-hint,#brainTopic')){
    const {width,height}=rect(el);
    if(width<48&&height>120)errors.push([name(el),'vertical text',width,height]);
  }
  function separate(children){
    for(const [i,a] of children.entries())for(const b of children.slice(i+1)){
      const x=rect(a),y=rect(b);
      if(Math.min(x.right,y.right)-Math.max(x.left,y.left)>1&&Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>1)
        errors.push([name(a),name(b),'collision']);
    }
  }
  const groups=`#bar,.bar-tools,.online-head,.school-line,.linked,.linked .row,.task-toolbar,.task-filter,.task-actions,
    .head,.head>div:first-child,.titleline,.split,.grid,.peer-overview,.teacher-row,.usage-card,.actions,.joblist,
    .dialog-head,.dialog-foot,.pair,.ref-models,.sheet-grid,.touch-scores,.edit-score,#confirmScore,
    .assist-topic .spread,#brainControls,.assist-actions,.reader-pick,.platform-bar,.cloud-confirm`;
  for(const el of all(groups))separate(Array.from(el.children).filter(visible));
  const inset=side=>parseFloat(document.documentElement.style.getPropertyValue('--sa'+side))||0;
  if(dialog){
    if(document.activeElement.matches('.dialog-head [data-cmd=close]'))errors.push('automatic close focus');
    separate(all('.dialog-main,.dialog-head,.dialog-foot'));
    if(dialog.matches('.guide'))separate(all('.guide-wrap aside,.dialog-head button'));
    if(dialog.matches('.sheet-reader'))separate(all('#dialogTitle,.dialog-head button,.sheet-grid .spread .actions'));
    const full=dialog.matches('.drawer,.large,.sheet-reader,.guide,.materials,.grade-approval,.rule-editor,.model-choices,.qr-window,#writingDesk');
    if(full){
      if(dialog.offsetWidth!==innerWidth||dialog.offsetHeight!==innerHeight||rect(dialog).top!==0)errors.push('not fullscreen');
    }else if(dialog.offsetWidth!==innerWidth-24||dialog.offsetHeight>innerHeight-32-inset('t')-inset('b'))errors.push('light dialog bounds');
    if(!all('.dialog-main,.writing-body').length)errors.push('collapsed content');
    for(const el of all('.dialog-head button,.dialog-foot button')){
      if(rect(el).bottom>innerHeight-inset('b')||rect(el).top<inset('t'))errors.push([name(el),'unreachable']);
    }
  }else if(cloud){
    separate(all('.platform-bar,.portal-tabs,#remote-slot,.cloud-confirm'));
    if(document.querySelector('#dock').offsetHeight||rect(root).height!==innerHeight)errors.push('cloud shell');
    if(rect(root.querySelector('.platform-bar')).height!==44||rect(root.querySelector('#remote-slot')).height<150)
      errors.push('cloud viewport');
  }else{
    separate(all('#stage,#bar,#dock'));
    const buttons=all('#bar button');
    if(buttons.some(el=>Math.abs(rect(el).top-rect(buttons[0]).top)>1))errors.push('toolbar wrapped');
    if(root.querySelector('#bar .location')&&!all('#bar .location').length)errors.push('missing job switcher');
  }
  if(!cloud)for(const el of all('button,input:not([type=checkbox],[type=file]),select,summary,label:has(>input[type=checkbox])')){
    if(el.offsetWidth<44||el.offsetHeight<44)errors.push([name(el),'touch target',el.offsetWidth,el.offsetHeight]);
  }
  return errors;
}

async function mobileLayout(page,width,height,largeText){
  const errors=await reviewFixture(page,width,height);
  const js=code=>page.evaluate(code);
  const session=await page.context().newCDPSession(page);
  const shots=process.env.GRADE_LAYOUT_SHOTS&&path.join(process.env.GRADE_LAYOUT_SHOTS,width+'x'+height+(largeText?'-115':''));
  if(shots)fs.mkdirSync(shots,{recursive:true});
  if(largeText){
    await session.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
    await js(`document.body.style.webkitTextSizeAdjust='115%';
      document.documentElement.style.setProperty('--sat','33px');
      document.documentElement.style.setProperty('--sab','21px')`);
  }
  assert.deepEqual(await js('[innerWidth,innerHeight]'),[width,height]);
  const dispatch=cmd=>page.evaluate(cmd=>command(cmd),cmd);
  const check=async (name,required)=>{
    await page.waitForSelector(required);
    await page.evaluate(()=>document.fonts.ready.then(()=>new Promise(done=>requestAnimationFrame(()=>done()))));
    if(largeText)assert.ok(await js("parseFloat(getComputedStyle($('#dock button')).fontSize)>12"));
    // Playwright's screenshot resets mobile device emulation on this adapter.
    if(shots){
      const {data}=await session.send('Page.captureScreenshot');
      fs.writeFileSync(path.join(shots,name+'.png'),Buffer.from(data,'base64'));
    }
    assert.deepEqual(await page.evaluate(inspect),[],name);
  };
  await page.waitForSelector('#bar .brand');
  await page.evaluate(()=>{
    env.platform='android';
    env.components={codebuddy:true,doubao:false,node:true};
    env.capabilities={resident:false,folder:false,drop:false};
    document.body.classList.remove('mac');
    const stats={credits:31.25,tokenStatus:'known',creditStatus:'partial',tokens:1234567,modelCalls:19,starts:7};
    env.usage={codebuddy:{qr:{run:stats,today:stats,job:stats}}};
    state.teachers={activeId:'default',profiles:[
      {id:'default',name:'高三数学教研组',lastTeacherName:'王老师',active:true,online:true},
      {id:'second',name:'高三物理教研组',lastTeacherName:'李老师'}
    ]};
    state.cloud={profileId:'default'};
    state.active=null;
    state.page='home';
    Object.assign(J(),{exam:'2026—2027 学年度第一学期高三年级期末质量检测（数学）',question:'18',block:'18'});
    const base=desk.call;
    desk.call=async(op,b)=>{
      if(op==='save')return {value:structuredClone(d())};
      if(op==='brainConfig')return {value:b};
      if(op==='brainUpload')return {value:{fileId:'test'}};
      if(op==='brainSend')return {value:{turnId:'test'}};
      return base(op,b);
    };
    render(true);
  });
  await check('welcome','.welcome');
  await js(`state.cloud={connected:true,profileId:'default',
    tasks:[[J().exam,'数学','2026-12-21 至 2026-12-28','进行中'],['期中考试','物理','2026-11-12','已完成']],
    paper:{binding:'bound',exam:J().exam,question:'18',block:'18',maxScore:10,total:70,count:40}};
    render(true)`);
  await check('connected','.linked>button');
  assert.equal(await page.locator('.task-tile').count(),2);
  assert.ok(await js("$('.online-head .primary').offsetWidth===$('.online-head .actions').offsetWidth"));
  await page.fill('#taskQuery','数学');
  await check('task-filter','.task-filter [data-clear]');
  assert.equal(await page.locator('.task-tile').count(),1);
  await page.click('.task-filter [data-clear]');
  await js("env.list=[{...J(),id:'job',kind:'istudyway',binding:'bound',count:40,total:70,updated:Date.now()}];render(true)");
  await check('resume','.desk-grid');
  assert.equal(await page.innerText('.linked>button'),'继续本题');
  await js('showJobs()');
  await check('jobs','dialog.drawer[open] .joblist');
  await dispatch('close');
  await js("setActive({id:'job',mode:'full',activity:activityFixture});render(true)");
  await check('home-running','#bar .task-shortcut');
  await js('state.active=null;render(true)');
  await dispatch('go:source');
  await dispatch('peer:refresh');
  await js('dismissToast()');
  await check('source','.peer-overview');
  await dispatch('peer:toggle');
  await js("$('#peerPanel').scrollIntoView()");
  await check('peers','.peer-block');
  await dispatch('peer:teachers');
  await js("$('.peer-roster').scrollIntoView({block:'center'})");
  await check('peer-teachers','.peer-roster');
  await dispatch('peer:toggle');
  await js("d().readOnly=true;render(true)");
  await check('archive','.archive-notice');
  await js('d().readOnly=false');
  await dispatch('go:rubric');
  await check('rubric','.rubric-grid');
  await page.locator('.question-fields .expand').first().click();
  await check('writing','#writingDesk[open]');
  await page.click('#writingDesk [data-dismiss]');
  await dispatch('go:run');
  await check('run','.run-grid');
  await dispatch('guide:5');
  await check('guide-direct','dialog.guide[open]');
  assert.ok(await js("$('.guide-wrap aside').scrollLeft>0"));
  await dispatch('close');
  await js("setActive({id:'job',mode:'full',activity:activityFixture});render(true)");
  await check('running','#bar .task-shortcut');
  await js("state.active=null;render(true)");
  await dispatch('rules');
  await check('rules','.rule-editor[open]');
  await dispatch('auditRules');
  await check('audit-rules','#followFormal');
  await dispatch('modelHelp');
  await check('models','.model-choices[open]');
  await dispatch('close');
  await dispatch('go:records');
  await check('records','#recordTable tbody tr');
  await js("$('#recordTable tr:has(td)').scrollIntoView({block:'center'})");
  await check('record-card','#recordTable td button');
  await dispatch('detail:0');
  await check('sheet','#sheetImage img');
  await dispatch('foldNotes');
  await check('notes','#sheetNotes .touch-scores');
  await dispatch('quick:5');
  await dispatch('checkScore');
  await check('score-confirm','#confirmPhrase');
  await dispatch('foldNotes');
  assert.ok(await page.isHidden('#sheetNotes'));
  await dispatch('close');
  await dispatch('settings');
  await check('settings','.account-settings .usage-card');
  assert.ok(await js("document.activeElement.matches('.dialog-head')"));
  await page.keyboard.press('Tab');
  assert.ok(await js("document.activeElement.matches('.dialog-head button:focus-visible')"));
  await dispatch('teacher:list');
  await check('teachers','.teacher-row');
  await js("close();state.teachers.profiles[0].lastTeacherName='高三年级数学教师';teacherUI.sync()");
  await check('teacher-name','#bar .teacher-switch');
  await dispatch('cloudAccount:settings');
  await check('account','dialog.local-account[open]');
  await dispatch('askClear');
  await check('confirmation','#modal[open] [data-cmd=clear]');
  await dispatch('auth:codebuddy');
  await check('qr','.qr-window[open]');
  await dispatch('guide:0');
  await check('guide','.guide-wrap aside');
  await dispatch('guide:2');
  await page.waitForFunction(`(()=>{
    const a=$('.guide-wrap aside').getBoundingClientRect(),b=$('.guide-wrap .chosen').getBoundingClientRect();
    return b.left>=a.left&&b.right<=a.right;
  })()`);
  await check('guide-scroll','.guide-wrap .chosen');
  await js(`close();Object.assign(d(),{checked:0,count:0,audit:null,rows:[]});
    d().pilot={current:true,passed:true,time:Date.now(),config:{...C(),mergeMode:scoring.mode(C())}};
    state.page='run';render(true);command('ref:open')`);
  await check('materials','#ref-next-hint');
  assert.ok(await js(`$('#ref-next-hint').offsetWidth+24===innerWidth&&
    $('#ref-next-hint').getBoundingClientRect().bottom<=$('.dialog-foot button').getBoundingClientRect().top`));
  await page.click('.materials .model-help summary');
  await check('material-models','.materials .model-list');
  assert.equal(await js("getComputedStyle($('.materials .model-list')).columnCount"),'1');
  await js("close();ask('full')");
  await check('approval','.grade-approval[open] [data-cmd="start:full"]');
  await dispatch('close');

  await js(`env.models.codebuddy.push('Gemini 3.1 Pro Preview');C().model=env.models.codebuddy.at(-1)`);
  await dispatch('assistant');
  await check('assistant','#brainControls select[data-brain=model]');
  assert.equal(await page.inputValue('[data-brain=model]'),'Gemini 3.1 Pro Preview');
  assert.ok(await js(`!$('[data-brain=engine]').offsetWidth&&$('[data-brain=model]').offsetWidth>=$('#brainControls').clientWidth*.65`));
  await js("close();env.components.doubao=true");
  await dispatch('assistant');
  await check('assistant-dual','#brainControls select[data-brain=engine]');
  assert.ok(await js(`$('[data-brain=model]').offsetWidth===$('#brainControls').clientWidth&&
    $('[data-brain=effort]').offsetTop===$('[data-brain=engine]').offsetTop`));
  await page.setInputFiles('#brainFile',path.join(__dirname,'../sample/P01.png'));
  await page.waitForSelector('#assistFiles img');
  await page.fill('#assistText','核对评分依据');
  await dispatch('assistant:ask');
  await page.waitForSelector('.mine .brain-thumb');
  await page.evaluate(()=>{
    const fence=String.fromCharCode(96).repeat(3);
    const text=['| 步骤 | 分值 |','|---|---|','| $x^2$ | '+'得分'.repeat(40)+' |',fence,'a'.repeat(240),fence,
      '$$'+ 'x+'.repeat(60)+'1$$'].join('\n');
    assistantUI.event({type:'chunk',turnId:'test',text});
    assistantUI.event({type:'confirm',turnId:'test',confirmId:'test',title:'请确认本次操作',detail:J().exam});
  });
  await check('assistant-chat','.brain-confirm button');
  assert.ok(await page.isVisible('.brain-table .katex'));
  assert.ok(await page.isVisible('.brain-text pre'));
  assert.ok(await page.isVisible('.brain-text .katex-display'));
  await page.click('.brain-thumb');
  await check('assistant-image','.brain-image[open] img');
  await page.click('.brain-image button');
  await js("close();void assistantReader.choose({group:'history'})");
  await check('assistant-reader','#assistantReader[open]');
  await page.click('#assistantReader .dialog-head button');
  await js("void assistantReader.confirm([{title:'本次试评',pages:[]}],C(),true)");
  await check('assistant-confirm','#assistantConfirm[open]');
  await page.click('#assistantConfirm [data-no]');
  await js(`window.portalRoute=()=>{};
    integratedCloud.update({visible:true,login:true,loading:true,tabs:[]})`);
  await check('cloud-login','.login-layout #remote-slot');
  await js(`integratedCloud.update({visible:true,profileId:'default',ready:true,active:'paper',revision:2,canBack:true,canForward:true,
    tabs:[{id:1,title:'阅卷任务'},{id:2,title:'题块评阅',active:true}]})`);
  await check('cloud-paper','.cloud-confirm button');
  assert.ok(await page.isHidden('.portal-tabs'));
  await page.click('.cloud-pages');
  await check('cloud-tabs','.portal-tabs');
  assert.match(await page.innerText('.cloud-confirm'),/已识别第 18 题/);
  assert.deepEqual(errors,[]);
  await session.detach();
}

for(const [width,height,largeText] of [[360,800],[390,844],[412,915],[360,800,true]]){
  test('WO-23 mobile layout '+width+'×'+height+(largeText?' 115% text and insets':''),{skip:!adapter&&'set GRADE_TEST_WITH_PAGE to run Chromium'},async()=>{
    await require(adapter)(page=>mobileLayout(page,width,height,largeText));
  });
}
