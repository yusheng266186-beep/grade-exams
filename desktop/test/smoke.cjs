'use strict';
// Electron integration smoke test. Only use generated answer sheets, with userData isolated.
const {app,dialog}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const out=path.resolve(process.env.JW_TEST_OUT||'build/.qa');
fs.mkdirSync(out,{recursive:true});
const profile=fs.mkdtempSync(path.join(out,'profile-'));
app.setPath('userData',profile);
let win;
app.on('browser-window-created',(_,w)=>{
  if(win)return;
  win=w;
  w.webContents.on('console-message',e=>console.log('UI',e.level,e.message.slice(0,310),e.lineNumber));
  w.webContents.once('did-finish-load',()=>test(w).then(()=>{console.log('OK desktop smoke');app.exit(0);}).catch(async e=>{
    console.error(e);try{console.log((await w.webContents.executeJavaScript('document.body.innerText')).slice(-1300));}catch{}
    app.exit(1);
  }));
});
const base=process.env.JW_TEST_APP||path.join(__dirname,'..');
const cloud=require(path.join(base,'cloud.cjs'));
require(path.join(base,'main.cjs'));
async function test(win) {
  const c=win.webContents;
  const js=s=>c.executeJavaScript(s);
  const until=async(s,t=12000)=>{
    const start=Date.now();
    while(!await js(s)){if(Date.now()-start>t)throw Error('Timed out '+s);await delay(80);}
  };
  const click=async cmd=>{
    const expr=`document.querySelector('[data-cmd="${cmd}"]:not(:disabled)')`;
    await until(`!!${expr}`);
    await js(expr+'.click()');
    await delay(175);
  };
  const screen=async name=>{
    await delay(600);
    await js('document.fonts.ready.then(()=>true)');
    fs.writeFileSync(path.join(out,name+'.png'),(await c.capturePage()).toPNG());
    await require('./layout.cjs')(win,name,['first-guide','cloud','online','materials','linked','online-run','rubric','run','scores','settings','model-options'].includes(name));
  };
  await until('!!document.querySelector(".welcome")');
  await until('modal.open&&modal.classList.contains("guide")');
  await screen('first-guide');
  await click('guide:2');await screen('model-guide');
  await click('guide:5');await screen('concurrency-guide');await click('close');
  await click('settings');await click('guide:0');await click('close');
  await js('location.reload()');await delay(1200);
  await until('!!document.querySelector(".welcome")');
  assert.ok(!await js('modal.open'));
  await screen('home');
  assert.equal(await js('document.title'),'自动阅卷');
  assert.equal(await js('document.querySelector(".school img").naturalWidth'),192);
  await click('about');
  await until('document.querySelector(".about img")?.naturalWidth===1254');
  await click('close');
  assert.ok(await js('typeof Terminal==="function"'));
  await click('go:cloud');await screen('cloud');
  await click('home');
  // Exercise the same IPC boundary used by the authenticated platform, without opening its site.
  const tasks=[
    ['高三数学 · 第一学期期末质量检测','高三数学','2026-12-20','阅卷中'],
    ['高三数学 · 十二月阶段性检测','高三数学','2026-12-15','未开始'],
    ['高三年级期中考试','高三数学','2026-11-19','已完成'],
    ['高三数学 · 第一次月考','高三数学','2026-10-09','已完成']
  ];
  const paper={scope:'a'.repeat(64),binding:'b'.repeat(64),maxScore:12,exam:tasks[0][0],question:'18',block:'18',total:128,count:76};
  const data={connected:true,tasks,monitor:[['数学','正式阅卷','100%','已分配','59.38%','0/0']],paper};
  const originalPage=cloud.page;
  cloud.page=async op=>{assert.equal(op,'preview');return paper};
  c.send('desk-event',{type:'online',data});
  await until('document.querySelectorAll(".task-tile").length===4');
  await screen('online');
  await js('document.querySelector("#undone").click()');
  assert.equal(await js('document.querySelectorAll(".task-tile").length'),2);
  await click('onlineTab:monitor');await until('document.body.innerText.includes("59.38%")');
  await click('onlineTab:tasks');
  await click('capture');
  await until('state.page==="source"&&d().kind==="istudyway"');
  assert.equal(await js('J().exam'),tasks[0][0]);
  assert.equal(await js('d().count'),76);
  assert.equal(await js('J().maxScore'),12);
  assert.ok(!await js('!!document.querySelector("[data-cmd=select]")'));
  await until('modal.open&&modal.classList.contains("materials")');
  await screen('materials');await click('close');
  await screen('linked');
  // Fill a complete online rubric. Only check the consent screen. Never press submit.
  const change=async(k,v)=>{
    await js(`(()=>{const el=document.querySelector('[data-bind="${k}"]');el.value=${JSON.stringify(v)};el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  };
  await click('go:rubric');
  await change('job.prompt','已知函数 f(x) = x² − 4x + 3，求顶点坐标。');
  await change('job.answer','配方得 (x − 2)² − 1，顶点为 (2, −1)。');
  await change('job.criteria.0.key','配方与顶点');
  await change('job.criteria.0.rule','写出正确配方得 6 分，写出横、纵坐标各得 3 分。');
  await click('validate');await until('state.page==="run"');
  assert.deepEqual(await js('[C().batch,C().chunk,C().lanes]'),[2,1,2]);
  await change('settings.engine','doubao');
  assert.deepEqual(await js('[C().model,C().effort]'),['DeepSeek V4.1 Flash','high']);
  await change('settings.effort','xhigh');
  await change('settings.engine','codebuddy');
  assert.equal(await js('C().effort'),'high');
  await change('settings.model','Hy4');
  assert.deepEqual(await js(`[...document.querySelector('[data-bind="settings.effort"]').options].map(o=>o.value)`),['','high']);
  await click('modelHelp');await click('recommend:max');
  assert.deepEqual(await js('[C().model,C().effort]'),['DeepSeek V4.1 Flash','max']);
  await click('modelHelp');await click('recommend:high');
  await change('settings.lanes','25');
  assert.match(await js('$("#laneHelp").innerText'),/1 到 24/);
  await change('settings.lanes','1');
  await click('run:probe');assert.ok(await js('!modal.open&&$("#toast").innerText.includes("顺序双评")'));
  await click('preset:2');
  assert.match(await js('$("#laneHelp").innerText'),/4 组双评，共 8 个/);
  await click('preset:0');
  assert.equal(await js('C().lanes'),2);assert.equal(await js('C().chunk'),1);
  await change('settings.batch','2');
  assert.match(await js('document.getElementById("batchSummary").innerText'),/^2 份/);
  await until('document.getElementById("toast").hidden');
  assert.match(await js('$("#laneHelp").innerText'),/另有 2 个排队/);
  await screen('online-run');
  await click('modelHelp');await screen('model-options');
  await click('close');
  await click('quality');assert.equal(await js('$("#moreSettings").hidden'),false);
  await click('quality');
  await change('settings.limit','until');await change('settings.quantity','70');await click('run:full');
  assert.ok(await js('!modal.open&&$("#toast").innerText.includes("调整停批")'));
  await change('settings.limit','all');
  await click('run:once');await until('!!document.querySelector("#consent")');
  assert.ok(await js(`modal.querySelector('[data-cmd="start:once"]').disabled`));
  assert.ok(await js('modal.innerText.includes("智慧教育云")'));
  await js('document.querySelector("#consent").click()');
  assert.ok(!await js(`modal.querySelector('[data-cmd="start:once"]').disabled`));
  await click('close');
  cloud.page=originalPage;
  c.send('desk-event',{type:'online',data:{connected:false}});
  await click('home');await click('jobs');await click('create:demo');
  await until('state.page==="source"');await screen('source');
  await click('paper:0');await screen('paper');await click('close');
  await click('go:rubric');await screen('rubric');await click('validate');
  await screen('run');await click('run:trial');await click('start:trial');
  await until('state.page==="records"&&!state.active');
  assert.equal(await js('d().trials.length'),4);
  assert.equal(await js('d().checked'),0);await screen('trial');await click('detail:2');await screen('detail');await click('close');
  await click('go:run');await click('run:full');await click('start:full');
  await until('state.page==="records"&&!state.active',17000);
  assert.equal(await js('d().checked'),8);
  assert.equal(await js('d().issueCount'),1);await screen('scores');
  await click('tab:issue');await screen('audit');
  await click('run:teacher');await click('start:teacher');
  const answer=async value=>{
    await until('!!document.querySelector("#response")');
    await js(`document.querySelector('#response').value=${JSON.stringify(value)}`);await click('answer');
  };
  await answer('1');await answer('8');
  await until('!!document.querySelector("#response")');
  const text=await js('modal.innerText');await answer(text.match(/「(核定 [a-f0-9]+ 8)」/)[1]);
  await until('state.page==="records"&&!state.active');
  assert.equal(await js('d().issueCount'),0);
  await click('settings');await screen('settings');
  await js('$(".service-list summary").click()');
  assert.equal(await js('modal.querySelectorAll(".model-list li").length'),10);
  await screen('model-list');await click('close');
  await click('home');await click('jobs');await click('create:local');
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path.join(__dirname,'../sample/P01.png')]});
  await click('select');assert.equal(await js('d().total'),1);
  await js(`(()=>{for(const [key,value] of Object.entries({'job.exam':'本机试验','job.question':'18'})){const el=document.querySelector('[data-bind="'+key+'"]');el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));}})()`);
  await click('go:rubric');await click('validate');assert.ok((await js('$("#toast").textContent')).includes('核对'));
  await click('go:run');await screen('real');
  win.setContentSize(975,675);
  await click('go:source');await screen('small');
  await click('home');await screen('small-home');
  await click('jobs');assert.ok((await js('modal.innerText')).includes('本机试验'));
}
