'use strict';
// Isolated, sandboxed top-level preload. No web-facing API, password capture or submission.
const {ipcRenderer}=require('electron');
if(process.isMainFrame){
  const official=()=>location.origin==='https://www.istudyway.com.cn'&&
    ['/zhihuiyun/login/index.html','/zhihuiyun/login/pc/login.html'].includes(location.pathname)&&
    !location.search&&['','#/'].includes(location.hash);
  const fields=()=>{
    if(!official()||document.visibilityState!=='visible')return null;
    const box=document.querySelector('#login .login_box .loginbox');
    const account=box?.querySelector('input.ivu-input[placeholder="请输入账号"]');
    const password=box?.querySelector('input.ivu-input[type=password][placeholder="请输入密码"]');
    const button=box?.querySelector('#loginbtn');
    if(![account,password,button].every(el=>{
      if(!el||(el!==button&&(el.disabled||el.readOnly))||!el.checkVisibility({visibilityProperty:true,opacityProperty:true}))return false;
      const r=el.getBoundingClientRect();
      return r.width>10&&r.height>10&&r.left>=-1&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight;
    }))return null;
    return {account,password};
  };
  let current=0,timer;
  ipcRenderer.on('cloud:prepare',(_,id,replace)=>{
    clearInterval(timer);
    if(!official())return;
    current=id;
    let attempts=0;
    const ready=()=>{
      const pair=fields();
      if(++attempts>=100||!official()||pair)clearInterval(timer);
      if(!pair)return;
      if(!replace&&(!pair.account.matches(':placeholder-shown')||!pair.password.matches(':placeholder-shown')))return;
      ipcRenderer.send('cloud:ready',id);
    };
    timer=setInterval(ready,150);
    ready();
  });
  ipcRenderer.on('cloud:fill',(_,id,{account,password},replace)=>{
    if(id!==current)return;
    current=0;
    const pair=fields();
    if(!pair||(!replace&&(!pair.account.matches(':placeholder-shown')||!pair.password.matches(':placeholder-shown'))))return;
    const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
    set.call(pair.account,account);
    set.call(pair.password,password);
    for(const el of [pair.account,pair.password]){
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
    }
    ipcRenderer.send('cloud:filled',id);
  });
  window.addEventListener('pagehide',()=>{clearInterval(timer);current=0;});
}
