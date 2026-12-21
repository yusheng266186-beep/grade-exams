'use strict';
// Read-only check of the public sign-in screen. No session storage, account input or OTP collection.
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {app,BrowserWindow}=require('electron');
// Keep the child surface available for both captures if another window is in front.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const out=path.resolve(process.env.JW_TEST_OUT||'build/.qa');
fs.mkdirSync(out,{recursive:true});
app.setPath('userData',fs.mkdtempSync(path.join(out,'portal-')));
app.once('browser-window-created',(_,win)=>{
  const c=win.webContents;
  c.on('console-message',e=>console.log('local',e.message.slice(0,155)));
  c.once('did-finish-load',()=>run(win,c).then(()=>app.exit(0)).catch(e=>{console.error(e.message);app.exit(1);}));
});
require(path.join(process.env.JW_TEST_APP||path.join(__dirname,'..'),'main.cjs'));
async function run(win,c){
  const js=s=>c.executeJavaScript(s);
  await wait(700);
  await js('if(modal.open)close();command("cloud:login")');
  await wait(400);
  const view=win.contentView.children.at(-1),p=view.webContents;
  const check=async()=>{
    const rect=await p.executeJavaScript(`(()=>{const list=['.login_box','.loginbox','.ivu-tabs','.ivu-input','#loginbtn','iframe'];return list.map(k=>{
      const el=document.querySelector(k);if(!el)return null;const r=el.getBoundingClientRect();return [k,...[r.x,r.y,r.width,r.height].map(Math.round)];
    })})()`);
    console.log('pane',new URL(p.getURL()).pathname,p.getZoomFactor(),await p.executeJavaScript('JSON.stringify([innerWidth,innerHeight,location.pathname,document.querySelector(".login_box")?.closest("#login")?.id,getComputedStyle(document.querySelector(".login_box")).position])'));
    console.log('layout',view.getBounds(),view.getVisible(),rect);
    return rect;
  };
  for(let i=0;i<30;i++){if(!p.isLoading()&&await p.executeJavaScript('!!document.querySelector("#loginbtn")'))break;await wait(500);}
  await wait(550);
  assert.equal(BrowserWindow.getAllWindows().length,1);
  assert.equal(new URL(p.getURL()).hostname,'www.istudyway.com.cn');
  assert.equal(await p.executeJavaScript('typeof window.desk'),"undefined");
  // Check the login form structure without reading any entered data.
  assert.ok(await p.executeJavaScript(`!!document.querySelector('#login .login_box .loginbox input.ivu-input[placeholder="请输入账号"]')`));
  assert.ok(await p.executeJavaScript(`!!document.querySelector('#login .login_box .loginbox input.ivu-input[type=password][placeholder="请输入密码"]')`));
  assert.ok(require(path.join(process.env.JW_TEST_APP||path.join(__dirname,'..'),'cloud-account.cjs')).isAccountPage(p.getURL()));
  assert.ok(await js('!!document.querySelector(".login-memory button")'));
  assert.ok(await p.executeJavaScript(`['请输入账号','请输入密码'].every(t=>{
    const input=document.querySelector('#login .login_box .loginbox input.ivu-input[placeholder="'+t+'"]');
    const r=input.getBoundingClientRect();
    const style=getComputedStyle(input);
    return /Songti|SimSun/.test(style.fontFamily)&&parseFloat(style.borderRadius)>=9&&!input.disabled&&!input.readOnly&&input.checkVisibility({visibilityProperty:true,opacityProperty:true})&&r.left>=-1&&r.left<innerWidth&&r.width>10&&r.height>10;
  })`),'Official sign-in controls are visible and editable');
  await p.insertCSS('iframe,canvas,img{visibility:hidden!important}.ivu-input,.ivu-input::placeholder{color:transparent!important;-webkit-text-fill-color:transparent!important;caret-color:transparent!important}');
  const screen=async name=>{
    await wait(650);
    await p.executeJavaScript('document.fonts.ready.then(()=>true)');
    assert.ok(view.getVisible()&&view.getBounds().width>300);
    const card=path.join(out,name+'-card.png');
    fs.rmSync(card,{force:true});
    const shot=await p.capturePage();
    assert.ok(!shot.isEmpty());
    fs.writeFileSync(card,shot.toPNG());
    fs.writeFileSync(path.join(out,name+'.png'),(await c.capturePage()).toPNG());
  };
  let rect=await check();
  await screen('embedded');
  assert.ok(view.getVisible()&&rect[3]&&rect[4]);
  for(const item of [rect[3],rect[4]]){
    assert.ok(item[1]>=0&&item[2]>=0&&item[1]+item[3]<=view.getBounds().width/p.getZoomFactor()+1&&item[2]+item[4]<=view.getBounds().height/p.getZoomFactor()+1);
  }
  await p.executeJavaScript('document.querySelectorAll(".ivu-tabs-tab")[1].click()');
  await wait(650);
  rect=await check();assert.ok(rect[5][1]>=0&&rect[5][1]<240);
  win.setContentSize(965,675);
  await wait(600);await check();await screen('embedded-small');
  await js('window.portalRoute("work")');await wait(150);
  assert.ok(!view.getVisible());
  await js('command("cloud:resume")');await wait(200);
  assert.ok(view.getVisible());
  await js('window.portalRoute("work")');await wait(150);
  console.log('OK portal');
}
