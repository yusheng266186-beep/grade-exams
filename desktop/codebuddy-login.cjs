'use strict';
// This adapter is pinned to the bundled CLI. Only its domestic sign-in URL
// and explicit screen transitions are accepted. Never forward terminal output.
const {stripVTControlCharacters}=require('node:util');
function domesticLogin(raw){
  try{
    const u=new URL(raw);
    return u.origin==='https://copilot.tencent.com'&&u.pathname==='/login'&&
      !u.username&&!u.password&&!u.hash&&!!u.searchParams.get('state')&&
      !!u.searchParams.get('platform')&&!!u.searchParams.get('version')&&
      [...u.searchParams.keys()].every(k=>['state','platform','version'].includes(k));
  }catch{return false;}
}
function loginScreens({write,request,done,switching,privateDirectory}){
  let phase='start',buffer='',choseFolder=false,started=false,wait;
  const finish=ok=>{
    if(phase==='end')return;
    phase='end';clearTimeout(wait);done(ok);
  };
  const consume=()=>{
    if(phase==='end')return;
    const text=stripVTControlCharacters(buffer);
    if(/Failed to login|Login timed out|Authentication timed out|Environment variable authentication detected/i.test(text))return finish(false);
    // Never accept a parent folder or a user's project. This directory is an
    // empty, app-created CLI workspace with no project settings or tools.
    if(phase==='start'&&!choseFolder&&/Do you trust the files in this folder/.test(text)&&/1\. Trust folder only/.test(text)&&/Enter to confirm/.test(text)){
      if(!/[\u276f\u203a>]\s*1\. Trust folder only \(codebuddy-login\)/.test(text)||!privateDirectory())return finish(false);
      choseFolder=true;buffer='';write('\r');return;
    }
    if(phase==='start'&&/Select login method:/.test(text)&&/Log in via Chinese Site/.test(text)&&/Enter to login/.test(text)){
      if(!/[\u276f\u203a>]\s*Log in via Chinese Site/.test(text))return finish(false);
      phase='login';buffer='';write('\r');return;
    }
    if(phase==='login'){
      const url=text.match(/https:\/\/copilot\.tencent\.com\/login\?[a-zA-Z0-9.%_&=+~-]+/)?.[0];
      if(url&&domesticLogin(url)){
        phase='waiting';buffer='';request(url);return;
      }
    }
    if((phase==='start'||phase==='waiting')&&/\? for shortcuts|(?:successfully logged in|logged in successfully|login successful)\b/i.test(text)){
      if(phase==='start'&&switching&&!started){
        started=true;buffer='';write('/login');setTimeout(()=>{if(phase==='start')write('\r');},220);return;
      }
      if(!started||phase==='waiting')finish(true);
    }
  };
  return chunk=>{
    if(phase==='end')return;
    buffer=(buffer+chunk).slice(-32768);
    if(!wait)wait=setTimeout(()=>{wait=null;consume();},110);
  };
}
// Runs only in the official WeChat login frame. Redraw the public QR image,
// not the surrounding account UI. No links, tokens, profiles or cookies leave
// the isolated view. The only mode change is from quick login to QR display.
function wechatImage(){
  if(innerWidth<160||innerHeight<160)return;
  const switchMode=[...document.querySelectorAll('button.js_switchToNormal')].find(el=>el.offsetHeight);
  if(switchMode?.offsetHeight&&!switchMode.hasAttribute('data-qr-request')){
    switchMode.setAttribute('data-qr-request','1');switchMode.click();return;
  }
  const img=[...document.querySelectorAll('img.js_qrcode_img')].find(el=>el.offsetHeight);
  if(!img?.complete||!img.offsetHeight||img.naturalWidth<100||img.naturalWidth>1600||
     img.naturalHeight!==img.naturalWidth)return;
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=img.naturalWidth;
  canvas.getContext('2d').drawImage(img,0,0);
  return canvas.toDataURL('image/png');
}
function officialQr(url,onQr,onFailure){
  if(!domesticLogin(url))throw Error('登录地址无效。');
  const {WebContentsView}=require('electron');
  const view=new WebContentsView({webPreferences:{
    partition:'cb-qr-'+require('node:crypto').randomUUID(),sandbox:true,contextIsolation:true,
    nodeIntegration:false,webSecurity:true,backgroundThrottling:false,webviewTag:false
  }});
  // Never attach this background view to a window.
  view.setBounds({x:0,y:0,width:1100,height:850});
  const wc=view.webContents;
  wc.session.setPermissionRequestHandler((_,__,cb)=>cb(false));
  wc.session.setPermissionCheckHandler(()=>false);
  wc.session.on('will-download',e=>e.preventDefault());
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  const providers=['https://copilot.tencent.com','https://www.codebuddy.cn','https://codebuddy.cn','https://open.weixin.qq.com'];
  const block=(event,href,_,main=true)=>{
    if(main&&!providers.includes(new URL(href).origin))event.preventDefault();
  };
  wc.on('will-navigate',block);wc.on('will-redirect',block);
  let stopped=false,busy=false,shown=false,last;
  const stop=()=>{
    if(stopped)return;
    stopped=true;clearInterval(timer);clearTimeout(limit);
    if(!wc.isDestroyed())wc.close();
  };
  const fail=()=>{if(!stopped){stop();onFailure();}};
  async function poll(){
    if(stopped||busy||wc.isDestroyed())return;
    busy=true;
    try{
      if(!wc.getURL()||!providers.includes(new URL(wc.getURL()).origin))return;
      // Force the unattached document to lay out its sign-in panel first.
      // WeChat also creates zero-size helper frames; only use the login panel.
      if(!view.getBounds().width||!await wc.executeJavaScript(
        '!!document.querySelector("iframe.wb-login-v3-qrcode__frame")?.offsetHeight'))return;
      for(const frame of wc.mainFrame.framesInSubtree){
        if(!frame.url.startsWith('https://open.weixin.qq.com/connect/'))continue;
        const image=await frame.executeJavaScript('('+wechatImage.toString()+')()');
        if(stopped||frame.detached||!image||image===last||image.length>1500000||!image.startsWith('data:image/png;base64,'))continue;
        shown=true;last=image;onQr(image);
        break;
      }
    }catch{/* Login redirects can invalidate a frame in the middle of a read. */}
    finally{busy=false;}
  }
  const timer=setInterval(poll,450);
  const limit=setTimeout(()=>{if(!shown)fail();},30000);
  wc.once('render-process-gone',fail);
  wc.loadURL(url).catch(e=>{if(e.code!=='ERR_ABORTED')fail();});
  return stop;
}
module.exports={domesticLogin,loginScreens,officialQr};
