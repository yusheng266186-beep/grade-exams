'use strict';
// Run with Node and the test Electron path. Four fresh processes share a disposable
// profile. All HTTPS requests in the cloud partition are served by the local fixture.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const out=path.resolve(process.env.JW_TEST_OUT||'build/.qa');
const base=process.env.JW_TEST_APP||path.join(__dirname,'..');
if(!process.versions.electron){
  const exe=process.argv[2];assert.ok(exe,'Pass the Electron path');
  fs.mkdirSync(out,{recursive:true});
  const dir=fs.mkdtempSync(path.join(out,'session-'));
  try{
    for(const phase of ['save','restore','expired','clear']){
      const r=require('node:child_process').spawnSync(exe,[__filename],{env:{...process.env,JW_PROFILE:dir,JW_PHASE:phase},stdio:'inherit',timeout:38000,killSignal:'SIGKILL'});
      assert.equal(r.status,0,phase+' '+(r.error?.message||''));
    }
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}else{
  const {app,session}=require('electron');
  const profile=process.env.JW_PROFILE,phase=process.env.JW_PHASE;
  assert.ok(profile&&phase&&path.dirname(profile)===out&&path.basename(profile).startsWith('session-'));
  app.setPath('userData',profile);
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  let loginLoads=0;
  app.whenReady().then(()=>{
    session.fromPartition('persist:jw-istudyway').protocol.handle('https',req=>{
      const url=new URL(req.url);
      let body='';
      if(url.pathname.includes('/login/')){
        loginLoads++;
        body=`<div id="login"><div class="login_box"><div class="loginbox">
        <input class="ivu-input" placeholder="请输入账号" id="name">
        <input class="ivu-input" type="password" placeholder="请输入密码" id="secret">
        <input class="ivu-input" placeholder="验证码" id="challenge">
        <button id="loginbtn" onclick="localStorage.setItem('test-access','yes');location.href='/zhihuiyun/home/index.html#/'">模拟登录</button>
        <iframe src="https://verify.istudyway.com.cn/mock"></iframe>
        </div></div></div><script>window.fills=0;document.querySelector('#secret').oninput=()=>window.fills++;</script>`;
      }else if(url.pathname.includes('dajingOnlineReading')){
        body=`<script>document.body.textContent=localStorage.getItem('test-access')==='yes'?'暂无考试':'用户登录信息不存在，请重新登录';</script>`;
      }else body='<input type="password" placeholder="请输入密码">';
      return new Response('<!doctype html><html><meta charset="utf-8"><body>'+body+'</body></html>',{headers:{'content-type':'text/html;charset=utf-8'}});
    });
  });
  app.once('browser-window-created',(_,win)=>{
    win.webContents.once('did-finish-load',()=>run(win).then(()=>{
      console.log('OK login phase',phase);win.close();
    }).catch(e=>{console.error(e.message);app.exit(1);}));
  });
  // Don't ask the user to authorize the development Electron binary in Keychain.
  // Use opaque test tickets for the three known fake accounts only. Actual OS
  // encryption is checked separately with safeStorage on a generated test string.
  const storageModule=require(path.join(base,'cloud-account.cjs'));
  const makeStore=storageModule.accountStore;
  const fake={
    isAsyncEncryptionAvailable:async()=>true,
    encryptStringAsync:async value=>{
      const v=JSON.parse(value);
      const index=Number(v.account.at(-1));
      assert.ok([1,2,3].includes(index)&&v.account==='example-'+index&&v.password==='only-for-simulation-'+index);
      return Buffer.from([index]);
    },
    decryptStringAsync:async data=>({result:JSON.stringify({version:1,origin:'https://www.istudyway.com.cn',
      account:'example-'+data[0],password:'only-for-simulation-'+data[0]})})
  };
  storageModule.accountStore=dir=>{assert.equal(dir,profile);return makeStore(dir,fake,'darwin');};
  require(path.join(base,'main.cjs'));
  async function run(win){
    const js=s=>win.webContents.executeJavaScript(s);
    const remote=()=>win.contentView.children.at(-1)?.webContents;
    const web=s=>remote().executeJavaScript(s);
    const file=path.join(profile,'cloud-account.bin'),flag=path.join(profile,'cloud-session');
    const until=async(fn,reason)=>{
      const t=Date.now();
      while(!await fn()){
        if(Date.now()-t>8000)throw Error('Timeout '+reason);
        await delay(70);
      }
    };
    const click=async cmd=>{
      const q=`document.querySelector('[data-cmd="${cmd}"]:not(:disabled)')`;
      await until(()=>js('!!'+q),cmd);
      await js(q+'.click()');await delay(140);
    };
    const screen=async(name)=>{
      await delay(500);
      fs.writeFileSync(path.join(out,name+'.png'),(await win.webContents.capturePage()).toPNG());
    };
    const enter=async (n,fill)=>{
      await click('cloudAccount:'+(fill?'login':'settings'));
      await until(()=>js('!!$("#localAccount")'),'save form');
      if(n===1){
        await screen('remember');
        await js('$("#storeAccount").click()');
        assert.ok(await js('!$("#accountError").hidden&&document.activeElement.id==="localName"'));
        await js('$("[data-reveal]").click()');
        assert.equal(await js('$("#localPassword").type'),'text');
        await js('$("[data-reveal]").click()');
        assert.equal(await js('$("#localPassword").type'),'password');
      }
      await js(`$("#localName").value='example-${n}';$("#localPassword").value='only-for-simulation-${n}';$("#storeAccount").click()`);
      await until(()=>js('!$("#localAccount")||!modal.open'),'save');
      const bytes=fs.readFileSync(file);
      assert.ok(!bytes.includes('example-')&&!bytes.includes('only-for-simulation'));
      if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o777,0o600);
      assert.ok(await js('!JSON.stringify(state).includes("only-for-simulation")'));
    };
    const isFilled=n=>web(`document.querySelector('#name')?.value==='example-${n}'&&document.querySelector('#secret')?.value==='only-for-simulation-${n}'`);
    const login=async()=>{
      await click('cloud:login');
      await until(()=>js('!$("#embedded").hidden&&!!$(".login-memory")'),'login UI');
      await delay(520);
    };
    await until(()=>js('!!document.querySelector(".welcome,.task-panel")'),'workspace');
    if(phase==='save'){
      await js('if(modal.open)close()');
      await login();
      assert.ok(await web('!window.desk&&!window.portalRoute'));
      await enter(1,true);
      await until(()=>isFilled(1),'first fill');
      assert.equal(await web('window.fills'),1);
      assert.ok(await web('!document.querySelector("#challenge").value'));
      assert.equal(await remote().mainFrame.frames[0].executeJavaScript('document.querySelector("input").value.length'),0);
      assert.ok(!fs.existsSync(flag));
      await web('document.getElementById("loginbtn").click()');
      await until(()=>fs.existsSync(flag),'home without list');
    }else if(phase==='restore'){
      await until(()=>js('state.cloud?.connected&&state.cloud.tasks?.length===0'),'restore empty exam list');
      assert.ok(fs.existsSync(flag));assert.equal(loginLoads,0);
      assert.ok(await js('state.cloud.remembered'));
      await web('localStorage.removeItem("test-access")');
    }else if(phase==='expired'){
      await until(async()=>await js('state.cloud.expired&&!state.cloud.connected')&&loginLoads,'expired');
      await delay(800);
      assert.equal(await web('window.fills'),0);
      await login();
      await until(()=>isFilled(1),'restored fill');
      assert.equal(await web('window.fills'),1);
      assert.ok(await web('!document.querySelector("#challenge").value'));
      await enter(2,true);await until(()=>isFilled(2),'new password');
      await js('window.portalRoute("work")');await click('settings');await click('askForget');await click('forgetAccount');
      assert.ok(!fs.existsSync(file));await click('close');await login();await delay(450);
      assert.equal(await web('document.getElementById("secret").value.length'),0);
      await js('window.portalRoute("work")');await click('settings');await enter(3,false);
      await click('close');await login();
      await until(()=>isFilled(3),'settings fill');
      await web('document.getElementById("loginbtn").click()');
      await until(()=>js('state.cloud?.tasks?.length===0&&$("#embedded").hidden'),'signed in');
      await click('settings');await click('askClear');await click('clear');
      await until(()=>js('!state.cloud.remembered&&!state.cloud.connected&&!modal.open'),'clear');
      assert.ok(!fs.existsSync(file)&&!fs.existsSync(flag));
    }else{
      assert.equal(win.contentView.children.length,0);
      await login();
      assert.equal(await web('window.fills'),0);assert.ok(await web('!localStorage.getItem("test-access")'));
      assert.ok(!fs.existsSync(flag)&&!fs.existsSync(file));
    }
  }
}
