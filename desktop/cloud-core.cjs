'use strict';
const {allowed}=require('../engine/platform.cjs');
const {pageInfo}=require('./cloud-navigation.cjs');
const base='https://www.istudyway.com.cn/zhihuiyun/';
const center='dajingOnlineReading/index.html#/';
const routes={
  login:['平台登录','login/pc/login.html#/'],
  tasks:['阅卷任务',center+'markingTask']
};
const homeUrl=url=>url.startsWith(base+'home/')||url.split('?')[0]===base+'login/index.html#/home';
const centerUrl=url=>url.split(/[?#]/)[0]===base+center.split('#')[0];
const taskUrl=url=>centerUrl(url)&&/^\/markingTask\/?(?:\?|$)/.test(url.split('#')[1]);
function trusted(url){
  try{
    const u=new URL(url);
    return u.protocol==='https:' && /(^|\.)istudyway\.com\.cn$/i.test(u.hostname);
  }catch{return false;}
}
function pageKey(url){
  if(homeUrl(url))return 'home';
  if(url.startsWith(base+'login/'))return 'login';
  if(allowed(url))return 'paper';
  if(pageInfo(url)?.report)return 'report';
  return Object.entries(routes).find(([,r])=>url.split('?')[0]===base+r[1])?.[0]||'';
}
// Reflect only visible list text. Never read forms, cookies, login fields or account secrets.
function visibleRows(){
  if(/登录信息不存在|登录已失效|登录已过期|请重新登录/.test(document.body.innerText))return 'expired';
  const lines=document.body.innerText.split(/\n+/).map(s=>s.trim()).filter(Boolean);
  if(lines.some(t=>/^(暂无数据|暂无相关数据|暂无任务|暂无考试|无数据|没有符合条件的记录)$/.test(t)))return 'empty';
  const list=[];
  for(let i=1;i<lines.length;i++){
    if(!/考试科目\s*[：:]/.test(lines[i]))continue;
    let end=i+1;
    while(end<lines.length&&!/考试科目\s*[：:]/.test(lines[end]))end++;
    const chunk=lines.slice(i,Math.min(end,i+12)).join(' ');
    const detail=chunk.match(/考试科目\s*[：:]\s*(.*?)\s*考试日期\s*[：:]\s*([\d ./年月日—至~-]+)/);
    if(!detail)continue;
    const status=chunk.match(/已完成|进行中|待批阅|未开始|批阅中|已结束|阅卷中|未完成|未开启|待阅卷|已关闭|已截止/)?.[0]||'查看任务';
    const title=lines[i].split(/考试科目\s*[：:]/)[0].trim()||lines[i-1];
    list.push([title.slice(0,120),detail[1].slice(0,45),detail[2].trim(),status]);
  }
  return list.slice(0,100);
}
function bringTaskIntoView(title,calm) {
  const matches=Array.from(document.querySelectorAll('div,span,p,b,strong,h1,h2,h3,h4,h5,li,a')).filter(el=>
    el.getClientRects().length&&el.innerText.trim()===title&&
    !Array.from(el.children).some(x=>x.innerText?.trim()===title));
  if(matches.length!==1)return false;
  const node=matches[0];
  const quiet=calm||matchMedia('(prefers-reduced-motion: reduce)').matches;
  node.scrollIntoView({block:'center',behavior:quiet?'instant':'smooth'});
  if(quiet)return true;
  node.animate([{backgroundColor:'#b3dff4',boxShadow:'0 0 0 6px #b3dff4'},{backgroundColor:'transparent',boxShadow:'none'}],{duration:1050,easing:"ease-out"});
  return true;
}
// Runs in an isolated world. Only the paper's fullscreen prompt blocks SPA startup.
function dismissFullscreenPrompt(expected){
  if(location.href!==expected)return false;
  const modal='dialog,[role=dialog],[role=alertdialog],.ivu-modal,.ivu-modal-content,.el-message-box,.el-dialog,.ant-modal-content';
  const visible=el=>!el.closest('[hidden],[aria-hidden=true],[inert]')&&el.getClientRects().length&&
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  for(const box of document.querySelectorAll(modal)){
    if(!visible(box)||box.querySelector(modal))continue;
    const walker=document.createTreeWalker(box,NodeFilter.SHOW_TEXT);
    let text='';
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(visible(node.parentElement))text+=node.nodeValue.replace(/\s+/g,'');
    }
    if(!/^温馨提示[：:]?是否进入网页全屏模式[？?]?(?:取消确定|确定取消)$/.test(text))continue;
    const cancel=Array.from(box.querySelectorAll('button,[role=button]')).filter(el=>
      visible(el)&&el.innerText.replace(/\s+/g,'')==='取消');
    if(cancel.length!==1)continue;
    const button=cancel[0];
    if(button.closest('form,a,[form],[formaction],[type=submit],:disabled,[disabled],[aria-disabled=true]')||
       getComputedStyle(button).pointerEvents==='none')continue;
    button.click();
    return true;
  }
  return false;
}
// No navigation, form access or task claims. Restrict the fallback HEAD to
// the already open task document, never follow redirects to a login page.
async function checkTask(url){
  if(location.href!==url)return false;
  if(/登录信息不存在|登录已失效|登录已过期|请重新登录/.test(document.body.innerText))return true;
  const r=await fetch(location.pathname,{method:'HEAD',credentials:'same-origin',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000)});
  return r.status===401;
}

module.exports={base,center,routes,homeUrl,centerUrl,taskUrl,trusted,pageKey,visibleRows,bringTaskIntoView,dismissFullscreenPrompt,checkTask};
