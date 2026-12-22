'use strict';
// Electron-only test. The site always runs in a VM. Default CLI is an isolated local fixture.
// Set JW_LIVE_DOUBAO=1 only to send the synthetic materials/answers to a signed-in test account.
const {app}=require('electron');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {site}=require('./fixture.cjs');
const {samplePdf}=require('./pdf-fixture.cjs');
const base=process.env.JW_TEST_APP||path.join(__dirname,'..');
const live=process.env.JW_LIVE_DOUBAO==='1';
const out=path.resolve(process.env.JW_TEST_OUT||'build/.qa');
fs.mkdirSync(out,{recursive:true});
const temp=fs.mkdtempSync(path.join(out,'flow-'));
app.setPath('userData',temp);
if(!live){
  const fixture=path.join(temp,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy');
  fs.mkdirSync(path.dirname(fixture),{recursive:true});
  const node=process.platform==='win32'?'node.exe':'bin/node';
  fs.mkdirSync(path.dirname(path.join(temp,node)),{recursive:true});
  fs.symlinkSync(path.join(process.env.JW_CLI_ROOT,node),path.join(temp,node),'file');
  fs.writeFileSync(fixture,`
    const fs=require('node:fs'),send=m=>console.log(JSON.stringify(m));
    if(process.argv.includes('--tools')&&process.argv[process.argv.indexOf('--tools')+1]===''){
      if(process.argv.includes('-y')||!process.argv.includes('--strict-mcp-config'))process.exit(2);
      const reference=process.argv.at(-1).includes('参考解答');
      const result=reference?{reply:'可通过配方和因式分解检查。',action:'reference',reference:'顶点为 (2, −1)，两个零点为 1 和 3。'}:
        {reply:'抽查三成，先看不同分数段的答卷。',action:'configure',settings:{rate:30}};
      send({type:'result',session_id:require('node:crypto').randomUUID(),result:JSON.stringify(result)});process.exit(0);
    }
    const pages=fs.readdirSync('.').filter(f=>f.startsWith('sheet-')).sort();
    if(pages.length){
      for(const f of pages){
        fs.readFileSync(f);
        send({type:'assistant',message:{content:[{type:'tool_use',id:f,name:'ViewImage',input:{image_path:f}}]}});
        send({type:'user',message:{content:[{type:'tool_result',tool_use_id:f,is_error:false}]}});
      }
      send({type:'result',session_id:require('node:crypto').randomUUID(),result:JSON.stringify({reply:'已对照模拟答卷，建议检查配方步骤。',action:'none'})});process.exit(0);
    }
    const req=fs.existsSync('request.json')?JSON.parse(fs.readFileSync('request.json')):null;
    if(process.argv.includes('--version')){console.log('offline fixture');process.exit(0);}
    const probe=!req&&fs.existsSync('01.png');
    const files=probe?fs.readdirSync('.').filter(f=>f.endsWith('.png')).sort():req?req.images.flatMap(x=>x.files||[x.file]):['Q1.jpg','A1.jpg'];
    for(const f of files){
      fs.readFileSync(f);
      send({type:'assistant',message:{content:[{type:'tool_use',id:f,name:'ViewImage',input:{image_path:f}}]}});
      send({type:'user',message:{content:[{type:'tool_result',tool_use_id:f,is_error:false}]}});
    }
    const reply=probe?{digits:'739',items:files.map((file,i)=>({file,digits:['739','482','615','904'][i]}))}:req?req.operation==='probe'?{vision:true}:{papers:req.images.map(({id})=>({id,points:[5,req.role==='A'?4:5],total:req.role==='A'?9:10,note:'仅供离线测试',status:'OK'}))}:
      {question:'18',maxScore:10,prompt:'18. 已知 \\\\(f(x)=x^2-4x+3\\\\)，求函数图像的顶点和两个零点。',answer:'配方得 \\\\(f(x)=(x-2)^2-1\\\\)，顶点为 (2, −1)。因式分解得 \\\\(f(x)=(x-1)(x-3)\\\\)，零点为 1 和 3。',criteria:[
        {key:'配方与顶点',points:5,rule:'正确完成配方，写出顶点坐标 (2, −1)，得 5 分。',source:'A1',quote:'配方并得出正确顶点 5 分。'},
        {key:'求根',points:5,rule:'分解为 (x − 1)(x − 3) 并得出两个根 1 和 3，得 5 分。',source:'A1',quote:'分解并求出两个根 5 分。'}]};
    send({type:'result',session_id:require('node:crypto').randomUUID(),result:JSON.stringify(reply)});
  `);
  process.env.JW_CLI_ROOT=temp;
}
const cloud=require(path.join(base,'cloud.cjs'));
const platform=site();
platform.state.examName='高三数学 · 合成样卷';
platform.state.blockList[0].totalCount=live?2:5;
const picks=[];
let historyFaults=0,historyReads=0;
cloud.open=()=>{throw Error('Real cloud disabled');};
cloud.restore=()=>{};
cloud.pick=async i=>{picks.push(i);return true;};
cloud.page=async(op,arg)=>{
  if(op==='history'){historyReads++;if(historyFaults>0){historyFaults--;throw Error('连接中断');}}
  const v=await platform.call(op,arg);
  if(v.error)throw Error(v.error);
  return v;
};
cloud.lock=async({binding,scope})=>{
  const page=(op,arg)=>cloud.page(op,{...arg,binding,scope});
  const verify=()=>page('locate');
  await verify();
  return {page,verify,profileId:'default'};
};
app.once('browser-window-created',(_,win)=>{
  const c=win.webContents;
  c.on('console-message',e=>{if(e.level>1)console.log('renderer',e.message.slice(0,180));});
  c.once('did-finish-load',()=>run(win,c).then(()=>app.exit(0)).catch(async err=>{
    console.error(err.stack);
    console.error('Last notice',await c.executeJavaScript('$("#toast").textContent'));
    console.error((await c.executeJavaScript('document.body.innerText')).slice(-1250));
    console.error('operations',platform.events);
    app.exit(1);
  }));
});
require(path.join(base,'main.cjs'));
async function run(win,c){
  const js=s=>c.executeJavaScript(s);
  const until=async(s,t=8000)=>{
    const start=Date.now();
    while(!await js(s)){if(Date.now()-start>t)throw Error('Timeout '+s);await delay(100);}
  };
  const click=async cmd=>{
    const expr=`document.querySelector('[data-cmd="${cmd}"]:not(:disabled)')`;
    await until('!!'+expr);await js(expr+'.click()');await delay(150);
  };
  const set=async(sel,v)=>js(`(()=>{const el=document.querySelector('${sel}');el.value=${JSON.stringify(v)};for(const k of ['input','change'])el.dispatchEvent(new Event(k,{bubbles:true}));})()`);
  const screen=async name=>{
    await js('document.fonts.ready.then(()=>true)');await delay(650);
    const issues=await js(`[...document.querySelectorAll('dialog[open] button,.dialog-main,.panel')].filter(n=>n.offsetWidth&&n.scrollWidth>n.clientWidth+6).map(n=>n.className)`);
    if(issues.length)throw Error('overflow '+name+' '+issues);
    fs.writeFileSync(path.join(out,name+'.png'),(await c.capturePage()).toPNG());
    await require('./layout.cjs')(win,name,['materials-filled','criteria-preview','approval','ready'].includes(name));
  };
  await until('!!document.querySelector(".welcome")');
  await js('if(modal.open)close()');
  const tasks=[[platform.state.examName,'数学','2026-12-19','阅卷中']];
  const send=paper=>c.send('desk-event',{type:'online',data:{connected:true,tasks,paper}});
  send(null);
  await click('ref:task:0');
  await set('[data-range=question]','2');
  await js(`(()=>{
    const dt=new DataTransfer();
    dt.items.add(new File([Uint8Array.fromBase64('${samplePdf()}')],'数学模拟卷.pdf',{type:'application/pdf'}));
    const f=document.querySelector('#ref-question');f.files=dt.files;f.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await until('!!document.querySelector("[data-slot=question] img")');
  assert.ok((await js('document.querySelector("[data-slot=question] img").alt')).includes('第 2 页'));
  await screen('one-side');
  await js(`(async()=>{
    const cv=document.createElement('canvas');cv.width=1540;cv.height=380;
    const ctx=cv.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,1540,380);ctx.fillStyle='#183750';
    ctx.font='38px sans-serif';
    ['18. 参考答案及评分标准（共 10 分）','（1）f(x) = (x − 2)² − 1，顶点为 (2, −1)。','配方并得出正确顶点 5 分。','（2）f(x) = (x − 1)(x − 3)，两根为 1 和 3。','分解并求出两个根 5 分。'].forEach((t,i)=>ctx.fillText(t,60,65+i*65));
    const dt=new DataTransfer();dt.items.add(new File([await new Promise(r=>cv.toBlob(r))],'参考答案.png',{type:'image/png'}));
    document.querySelector('[data-slot=answer]').dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true}));
  })()`);
  await until('!!document.querySelector("[data-slot=answer] img")');
  await screen('select-exam');
  await click('ref:next');
  assert.deepEqual(picks,[0]);
  const paper=await platform.call('preview');
  send(paper);
  await click('capture');
  await until('!!document.querySelector("#ref-allow")');
  assert.equal(await js('modal.querySelectorAll(".ref-images img").length'),2);
  await set('[data-choose=engine]',live?'doubao':'codebuddy');
  assert.deepEqual(await js('[C().model,C().effort]'),['DeepSeek V4.1 Flash','high']);
  if(!live){
    await click('settings');await click('ref:open');
    assert.equal(await js('modal.querySelectorAll(".ref-images img").length'),2);
    await js('$("#ref-allow").click();$(".materials .model-help summary").click()');
    await click('ref:recommend:max');
    assert.equal(await js('C().effort'),'max');
    assert.equal(await js('$("#ref-allow").checked'),false);
    await js('$(".materials .model-help summary").click()');await click('ref:recommend:high');
    assert.equal(await js('C().effort'),'high');
  }
  assert.ok(await js(`modal.querySelector('[data-cmd="ref:next"]').disabled`));
  await js('$("#ref-allow").click()');
  if(!live){
    await js('$("[data-expand=text-question]").click()');
    assert.ok(await js('$("#writingDesk").open&&modal.open'));
    await js('$("#writingDesk [data-dismiss]").click()');
    assert.ok(await js('$("#ref-allow").checked&&modal.open'));
    await js('$("[data-expand=text-question]").click();$("#writingDesk textarea").value="请以第 18 题为准。";$("#writingDesk [data-apply]").click()');
    assert.equal(await js('$("#text-question").value'),'请以第 18 题为准。');
    assert.ok(await js('!$("#ref-allow").checked&&modal.querySelector(\'[data-cmd="ref:next"]\').disabled'));
    await js('$("#ref-allow").click()');
  }
  await screen('materials-filled');
  await click('ref:next');
  console.log('Generating',live?'Doubao':'offline');
  await until('!!$(".ref-review")||!!$("#ref-error")?.textContent',255000);
  if(await js('!!$("#ref-error")?.textContent'))throw Error(await js('$("#ref-error").textContent'));
  if(!live)assert.ok(await js('document.querySelectorAll(".ref-review .katex").length>=3'));
  await screen('criteria-preview');
  await click('ref:view:answer:0');await until('!!$(".ref-preview")');await click('ref:back');
  assert.equal(await js('J().answer'),'');
  await click('ref:trial');
  await until('!!$("#consent")');
  assert.equal(await js('J().criteria.reduce((n,x)=>n+x.points,0)'),10);
  assert.equal(await js('J().criteria.length'),2);
  assert.ok(await js(`modal.querySelector('[data-cmd="start:trial"]').disabled`));
  assert.ok(await js('!modal.querySelector(\'[data-cmd="start:full"]\')'));
  assert.ok(platform.events.every(e=>e==='hasReadList'));
  console.log('Before approval',JSON.stringify(platform.events),JSON.stringify(await js('J().criteria')));
  await screen('approval');
  await click('close');
  await screen('ready');
  if(!live){
    await click('go:run');
    for(const mode of ['check','probe']){
      await click('run:'+mode);
      assert.match(await js('modal.innerText'),/额度/);
      await click('start:'+mode);
      await until('!busy()&&d().lastRun?.mode==="'+mode+'"',20000);
      if(!await js('d().lastRun.ok'))throw Error(await js('d().lastRun.error'));
      assert.ok(platform.events.every(e=>e==='hasReadList'));
    }
    assert.equal(await js('d().lastRun.probe.max_safe_concurrency'),2);
    await set('[data-bind="settings.batch"]','4');
    await click('preset:probe');
    assert.equal(await js('C().batch'),1);
    await set('[data-bind="settings.effort"]','max');
    assert.equal(await js('!!$(".probe-advice")'),false);
    await set('[data-bind="settings.effort"]','high');
    await click('go:rubric');
    const old=await js('use("review",{mode:"full",job:J(),settings:C()})');
    await js('set("settings.batch",6);set("settings.chunk",2);set("settings.lanes",6);save(true)');
    const stale=await js('desk.call("start",{id:d().id,review:'+JSON.stringify(old)+',mode:"full",ok:true})');
    assert.match(stale.error,/重新核对/);
    assert.ok(platform.events.every(e=>e==='hasReadList'));
  }
  if(live){
    await click('run:trial');await js('$("#consent").click()');await click('start:trial');
    await until('!busy()&&d().lastRun?.mode==="trial"',360000);
    assert.ok(await js('trialReady()'));await click('go:run');
  }else{
    win.setContentSize(965,675);await click('ref:open');await screen('materials-compact');
    await click('close');win.setContentSize(1360,910);
    await click('run:trial');await js('$("#consent").click()');await click('start:trial');
    await until('!busy()&&d().lastRun?.mode==="trial"',30000);
    assert.equal(await js('d().trials.length'),5);
    assert.ok(await js('trialReady()'));
    assert.match(await js('$("#recordOverview").innerText'),/试评均分/);
    await screen('trial-results');
    await click('assistant');await click('assistant:quick:status');
    await click('assistant:quick:recommend');
    assert.match(await js('modal.innerText'),/已阅 0 .*5 份/);
    await screen('assistant');
    win.setContentSize(965,675);
    await set('#assistText','并发 4，每批 2，试评 12');
    await click('assistant:send');
    assert.match(await js('modal.innerText'),/试评份数/);
    assert.equal(await js('C().trialCount'),10);
    await screen('assistant-compact');
    await click('assistant:clear');win.setContentSize(1360,910);
    const originalEvents=platform.events.length;
    await set('#assistText','请读试评第 3 份第 1 页，为什么两次评分有分差？');await click('assistant:send');
    await until('!!$("#readerContent img")');
    assert.ok(await js('$("#readerStatus").innerText.includes("第 3 份")&&$("#readerKind").value==="trial"'));
    assert.ok(await js('$("#readerNotes").checked'));await screen('assistant-reader');
    await js('document.querySelector("[data-read=attach]").click()');await until('!$("#assistFiles").hidden');
    await click('assistant:ask');await until('!!$("#assistantConfirm")');
    assert.match(await js('$("#assistantConfirm").innerText'),/试评第 3 份.*含评分和评语/);
    await screen('assistant-consent');await js('document.querySelector("[data-no]").click()');
    await until('!$("#assistantConfirm")&&!$("#assistFiles").hidden');
    await click('assistant:ask');await until('!!$("#assistantConfirm")');
    await js('document.querySelector("[data-yes]").click()');
    await until('$("#assistLog").innerText.includes("已读取 1 页")');
    assert.ok(await js('$("#assistFiles").hidden&&$("#assistLog").innerText.includes("对照模拟答卷")'));
    assert.equal(platform.events.length,originalEvents);
    await click('assistant:quick:more');await js('$("#assistLog details summary").click()');
    await screen('assistant-actions');
    await click('assistant:feature:file');await until('!!$("#readerFile")');
    await set('#readerRange','2');
    await js(`(()=>{
      const dt=new DataTransfer();
      dt.items.add(new File([Uint8Array.fromBase64('${samplePdf()}')],'教师试题.pdf',{type:'application/pdf'}));
      const f=document.querySelector('#readerFile');f.files=dt.files;f.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await until('!!$("#readerContent img")');
    assert.match(await js('$("#readerContent").innerText'),/第 2 页/);
    await js('$("#readerTeacher").click();document.querySelector("[data-read=attach]").click()');await until('!$("#assistFiles").hidden');
    assert.match(await js('$("#assistFiles").innerText'),/第 2 页/);
    await click('assistant:clear');
    const before=historyReads;
    historyFaults=1;await set('#assistText','重连平台');await click('assistant:send');
    await until('modal.innerText.includes("按最近一次同步")');
    assert.equal(historyReads,before+2);
    assert.equal(platform.marks.length,0);
    await js('$("#assistAttach").click()');
    await set('#assistText','给出一份参考解答');await click('assistant:ask');
    await until('modal.innerText.includes("替换参考答案草稿")');
    assert.ok(await js('!$("#assistAttach").checked&&J().answer.includes("配方")'));
    await set('#assistText','抽查三成');await click('assistant:ask');
    await until('modal.innerText.includes("确认应用")');
    assert.notEqual(await js('C().rate'),30);
    await js('$("#assistLog article:last-child button").click()');
    await until('!modal.open&&C().rate===30');
    assert.equal(await js('use("get").then(x=>x.settings.rate)'),30);
    await click('assistant');await click('assistant:quick:recovery');await click('close');
    await click('go:records');await click('tab:trial');
    await click('pilotRules');await screen('pilot-rules');
    assert.match(await js('modal.innerText'),/本次结果/);
    await click('close');
    assert.equal(platform.marks.length,0);
    await click('go:rubric');
  }
  if(!live&&process.env.JW_TEST_LIMIT){
    await click('go:run');
    await set('[data-bind="settings.limit"]','until');
    await set('[data-bind="settings.quantity"]','4');
    await js('$("#auditAtLimit").click()');
    assert.equal(await js('C().auditAtLimit'),true);
    await click('run:full');
    assert.match(await js('modal.innerText'),/达到目标后抽查/);
    await js('$("#consent").click()');await click('start:full');
    await until('!busy()&&d().lastRun?.mode==="full"',120000);
    if(!await js('d().lastRun.ok'))throw Error(await js('d().lastRun.error'));
    assert.equal(await js('d().checked'),4);
    assert.equal(platform.marks.length,4);
    assert.ok(await js('d().audit?.total===4&&d().audit.rows.length>0'));
    assert.equal(platform.events.filter(x=>x==='uploadManyResult').length,1);
    assert.equal(platform.events.at(-1),'hasReadList');
    await click('go:records');await click('tab:formal');await click('blind');
    await until('!!$("#sheetImage img")');
    assert.equal(await js('$("#sheetCount").textContent'),'1 / 4');
    assert.equal(await js('$("#sheetNotes").querySelectorAll(".grade-note").length'),0);
    assert.ok(await js('$("#sheetNotes").innerText.includes("先独立看卷")'));
    await screen('blind-review');
    await click('sheet:toggle');await click('grow');
    assert.ok(await js('$("#sheetNotes").querySelectorAll(".grade-note").length>=2'));
    assert.equal(await js('$("#sheetImage img").style.width'),'125%');
    await screen('paired-review');
    await click('sheet:next');await until('!!$("#sheetImage img")');
    assert.equal(await js('$("#sheetCount").textContent'),'2 / 4');
    assert.equal(await js('$("#sheetImage img").style.width'),'125%');
    assert.ok(await js('!$("#sheetNotes").querySelector(".grade-note")'));
    await js('modal.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft"}))');
    await until('$("#sheetCount").textContent==="1 / 4"&&!!$("#sheetImage img")');
    win.setContentSize(965,675);
    await screen('blind-compact');
    assert.ok(await js('Array.from(modal.querySelectorAll(".sheet-grid,.dialog-main,.dialog-foot,#sheetNotes")).every(e=>e.scrollWidth<=e.clientWidth+1)'));
    await click('close');await click('detail:0');
    await until('!!$("#sheetImage img")&&!!$("#sheetNotes .grade-note")');
    await click('askSheet');await until('!!$("#readerContent img")');
    assert.equal(await js('$("#readerKind").value'),'formal');await screen('assistant-reader-compact');
    await js('document.querySelector("[data-read=cancel]").click()');await click('close');
    assert.equal(await js('!!sheetReader'),false);
    assert.equal(platform.marks.length,4);
    assert.equal(platform.events.at(-1),'hasReadList');
    win.setContentSize(1360,910);
    await click('go:run');
    const previous=platform.events.length;
    await set('[data-bind="settings.rate"]','100');
    assert.match(await js('$("#auditSummary").innerText'),/^100%/);
    await set('[data-bind="settings.effort"]','max');
    await click('run:audit');
    assert.match(await js('modal.innerText'),/按新设置重新抽查/);
    await click('close');
    await click('restoreService');
    assert.deepEqual(await js('[C().effort,C().rate]'),['high',100]);
    await click('go:records');await click('auditRules');
    await js('$("#followFormal").click()');
    await set('[data-rule="merge"]','low');await screen('audit-rules');
    await click('saveRule');
    assert.deepEqual(await js('[C().rate,C().merge,C().auditRule.merge]'),[100,'balanced','low']);
    await click('run:audit');assert.match(await js('modal.innerText'),/取低分/);
    await js('$("#consent").click()');await click('start:audit');
    await until('!busy()&&d().lastRun?.mode==="audit"',25000);
    if(!await js('d().lastRun.ok'))throw Error(await js('d().lastRun.error'));
    assert.ok(await js('d().audit.rows.length===4&&d().audit.rows.every(r=>r.review.total===9&&r.score===10)'));
    assert.deepEqual(platform.marks.map(x=>x.score),[10,10,10,10]);
    assert.ok(!platform.events.slice(previous).some(e=>['singleGet','getManyContent','uploadManyResult','saveRepeatResult'].includes(e)));
    console.log('OK audit settings after submission, unchanged marks and no new claims');
    await click('go:run');
    for(const confirm of [false,true]){
      await click('rules');await set('[data-rule="merge"]','low');
      assert.equal(await js('$("#ruleImpact").querySelectorAll("tbody tr").length'),4);
      if(!confirm)await screen('reprice-preview');
      await click('saveRule');await click('start:recalculate');
      await until('!!$("#response")');
      assert.deepEqual(platform.marks.map(x=>x.score),[10,10,10,10]);
      if(!confirm)await click('close');
      else{
        await screen('reprice-confirm');
        const phrase=(await js('modal.innerText')).match(/「(确认[^」]+)」/)[1];
        await set('#response',phrase);await click('answer');
      }
      await until('!busy()&&d().lastRun?.mode==="recalculate"');
      if(!await js('d().lastRun.ok'))throw Error(await js('d().lastRun.error'));
      assert.equal(await js('C().merge'),confirm?'low':'balanced');
      assert.equal(await js('!!d().audit'),!confirm);
      assert.deepEqual(platform.marks.map(x=>x.score),Array(4).fill(confirm?9:10));
    }
    assert.equal(platform.events.filter(x=>x==='saveRepeatResult').length,4);
    assert.ok(!platform.events.slice(previous).some(e=>['singleGet','getManyContent','uploadManyResult'].includes(e)));
    console.log('OK reprice, cancel, confirm and verify each change');
    console.log('OK partial: 4/5, last paper untouched, verified answers audited, local blind inspection and keyboard navigation');return;
  }
  await click('run:full');
  await js('$("#consent").click()');await click('start:full');
  await until('!busy()&&d().lastRun?.mode==="full"',360000);
  if(!await js('d().lastRun.ok'))throw Error(await js('d().lastRun.error'));
  assert.equal(await js('d().checked'),platform.state.blockList[0].totalCount);
  assert.ok(await js('!!d().audit?.rows.length'));
  assert.equal(platform.events.filter(x=>x==='uploadManyResult').length,1);
  assert.equal(platform.events.at(-1),'hasReadList');
  console.log('OK flow',JSON.stringify(platform.marks),JSON.stringify(platform.events));
  await screen('checked');
}
