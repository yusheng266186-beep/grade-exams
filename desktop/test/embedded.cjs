'use strict';
// Local integration fixtures for the portal and QR display. No live network or real credentials.
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {app,BrowserWindow,session}=require('electron');
const {setTimeout:delay}=require('node:timers/promises');
const out=path.resolve(process.env.JW_TEST_OUT||'build/.qa');
fs.mkdirSync(out,{recursive:true});
const temp=fs.mkdtempSync(path.join(out,'embedded-'));
app.setPath('userData',temp);
const base=process.env.JW_TEST_APP||path.join(__dirname,'..');
const runtime=process.env.JW_CLI_ROOT;
if(process.platform==='darwin'){
  fs.mkdirSync(path.join(temp,'doubao'),{recursive:true});
  for(const key of ['bin','node_modules'])fs.symlinkSync(path.join(runtime,key),path.join(temp,key),'dir');
  const script=path.join(temp,'doubao/doubao');
  fs.writeFileSync(script,'#!/bin/sh\nif [ "$2" = "--qr=png" ];then\n  cp "'+path.join(base,'ui/assets/school-crest.png')+'" "$TMPDIR/login.png"\n  sleep 4\nelse\n  echo TERMINAL-QR\n  sleep 5\nfi\n',{mode:0o700});
  process.env.JW_CLI_ROOT=temp;
}
app.whenReady().then(async()=>{
  const s=session.fromPartition('persist:jw-istudyway');
  s.protocol.handle('https',req=>{
    const {pathname}=new URL(req.url);
    let content='';
    if(pathname.includes('login'))content='<div id="login"><div class="login_box"><div class="loginbox"><input class="ivu-input" placeholder="验证码"><button id="loginbtn" onclick="location.href=\'/zhihuiyun/home/index.html#/\'">模拟登录</button></div></div></div>';
    else if(pathname.includes('dajingOnlineReading'))content=`<div>正在读取</div><script>setTimeout(()=>document.body.innerHTML='<div class="ivu-card"><p>高三数学模拟考试</p><p>考试科目：数学 考试日期：2026-12-10</p><p>阅卷中</p></div>',1550)</script>`;
    return new Response('<!doctype html><html><head><meta charset="utf-8"></head><body>'+content+'</body></html>',{headers:{'content-type':'text/html;charset=utf-8'}});
  });
});
app.once('browser-window-created',(_,win)=>{
  win.webContents.once('did-finish-load',()=>run(win).then(()=>app.exit(0)).catch(e=>{console.log(e.stack);app.exit(1);}));
});
require(path.join(base,'main.cjs'));
async function run(win){
  setTimeout(()=>{console.error('test timed out');app.exit(2);},25000).unref();
  const js=s=>win.webContents.executeJavaScript(s);
  const until=async s=>{
    const t=Date.now();while(!await js(s)){if(Date.now()-t>9500)throw Error('Timeout '+s);await delay(100);}
  };
  await until('modal.open&&modal.classList.contains("guide")');
  await js('close();command("cloud:login")');await delay(750);
  const view=win.contentView.children.at(-1),remote=view.webContents;
  assert.ok(view.getVisible());
  assert.ok(await js('!dock.hidden&&!dock.inert&&dock.querySelector("[aria-current]").dataset.cmd==="go:home"'));
  assert.ok(await js('$("#remote-slot").getBoundingClientRect().bottom<=dock.getBoundingClientRect().top'));
  assert.match(await js('$(".platform-bar").innerText'),/返回我的阅卷/);
  await js('command("go:home")');await until('$("#embedded").hidden&&!dock.inert');
  await js('command("cloud:login")');await until('!$("#embedded").hidden&&!!$("#remote-slot")');
  assert.ok(await remote.executeJavaScript('!!document.querySelector("input[placeholder=验证码]")'));
  assert.equal(await remote.executeJavaScript('typeof window.desk'),"undefined");
  // The original failure left macOS fullscreen active when the remote
  // pane hid. A web request must never expand the host in the first place.
  async function blocked(target){
    await target.executeJavaScript('void document.documentElement.requestFullscreen().then(()=>window.outcome="entered",()=>window.outcome="denied")',true);
    await delay(500);
    const result=await target.executeJavaScript('[!!document.fullscreenElement,document.fullscreenEnabled,window.outcome]');
    console.log('Fullscreen state',result,win.isFullScreen());
    assert.equal(result[0],false);
    assert.notEqual(result[2],'entered');
    assert.equal(win.isFullScreen(),false);
  }
  await blocked(remote);
  console.log('OK blocked remote request');
  assert.equal(win.isFullScreen(),false);
  assert.ok(await js('!$("#embedded .exit-fullscreen").offsetWidth'));
  console.log('Testing host fullscreen');
  win.setFullScreen(true);
  await until('document.body.classList.contains("fullscreen")&&$("#embedded .exit-fullscreen").offsetWidth');
  await delay(650);
  console.log('Testing Escape');
  remote.focus();
  remote.sendInputEvent({type:'keyDown',keyCode:'Escape'});
  remote.sendInputEvent({type:'keyUp',keyCode:'Escape'});
  await until('!document.body.classList.contains("fullscreen")');
  assert.ok(!win.isFullScreen()&&view.getVisible());
  assert.ok(await remote.executeJavaScript('!!document.querySelector("#loginbtn")'));
  console.log('OK restricted web fullscreen and native Escape from guest');
  const appearances=new Set();
  const original=view.setVisible.bind(view);
  let redirected=false;
  remote.on('did-start-navigation',(_,url,inside,main)=>{
    if(main&&url.includes('/home/'))redirected=true;
  });
  view.setVisible=show=>{
    if(show&&redirected)appearances.add(new URL(remote.getURL()).pathname);
    return original(show);
  };
  await remote.executeJavaScript('document.getElementById("loginbtn").click()');
  await delay(1150);
  assert.ok(await js('!!$(".handoff")&&!$("#remote-slot")'));
  fs.writeFileSync(path.join(out,'handoff.png'),(await win.webContents.capturePage()).toPNG());
  await until('state.cloud?.tasks?.length===1&&$("#embedded").hidden');
  view.setVisible=original;
  assert.ok(redirected);
  assert.deepEqual([...appearances],[],'no intermediate site should become visible');
  assert.equal(BrowserWindow.getAllWindows().length,1);
  assert.ok(!view.getVisible());
  await js('command("cloud:tasks")');await delay(650);
  assert.ok(view.getVisible());
  await remote.executeJavaScript(`{
    const btn=document.createElement("button");btn.className="ivu-btn-primary";btn.innerText="打开题块";
    btn.onclick=()=>window.open('/zhihuiyun/dajingOnlineReading/index.html#/chooseBlock');
    document.body.append(btn);
  }`);
  assert.equal(await remote.executeJavaScript('getComputedStyle(document.querySelector("button")).backgroundColor'),'rgb(45, 91, 126)');
  await remote.executeJavaScript('document.querySelector("button").click()',true);await delay(650);
  assert.equal(BrowserWindow.getAllWindows().length,1);
  assert.equal(win.contentView.children.length,2);
  assert.ok(!view.getVisible());
  assert.equal(await js('document.querySelectorAll(".portal-tabs>div").length'),2);
  const other=win.contentView.children.at(-1).webContents;
  assert.equal(await other.executeJavaScript('typeof window.desk'),"undefined");
  await blocked(other);
  assert.equal(win.isFullScreen(),false);
  await js(`document.querySelector('[data-cmd^="portal:dismiss:"]').click()`);
  await delay(500);
  assert.equal(win.contentView.children.length,1);
  assert.ok(view.getVisible());
  const saved=await js('integratedCloud.bookmark()');
  assert.ok(saved?.id);
  await js('command("go:home")');
  await until('$("#embedded").hidden&&state.page==="home"');
  assert.equal(await js('$(".crumbs button").textContent'),saved.title);
  assert.ok(!view.getVisible());
  await js('command("back")');
  await until('!$("#embedded").hidden&&!!$("#remote-slot")');
  assert.deepEqual(await js('integratedCloud.bookmark()'),saved);
  await js('command("forward")');
  await until('$("#embedded").hidden&&state.page==="home"');
  await js('command("back")');await until('!$("#embedded").hidden');
  await js('command("portal:work")');await delay(150);
  assert.ok(await js('state.page==="home"&&$("#embedded").hidden'));
  console.log('OK switching from cloud to Dock and restoring the same tab, forward and back');
  // Explicitly opening the task selector must still work. A login that uses
  // window.open must use the same invisible handoff as a normal redirect.
  await js('command("cloud:tasks")');await delay(440);
  assert.ok(view.getVisible());
  await js('command("cloud:login")');await delay(450);
  await remote.executeJavaScript(`void window.open('/zhihuiyun/home/index.html#/')`,true).catch(()=>{});
  await until('!!$(".handoff")');
  assert.ok(!view.getVisible());
  assert.equal(win.contentView.children.length,1);
  await until('state.cloud?.tasks?.length===1&&$("#embedded").hidden');
  assert.equal(BrowserWindow.getAllWindows().length,1);
  if(process.platform==='darwin'){
    await js('command("auth:doubao")');await until('$("#qrBox img")?.naturalWidth>0');
    await js('command("authTerminal")');await until('!!$("#term")');
    await js('close()');await delay(200);
  }
  console.log('OK embedded navigation, verification control, task sync, popup tabs and QR fixture');
}
