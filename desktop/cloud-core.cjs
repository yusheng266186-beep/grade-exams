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
  const body=document.body?.innerText||'';
  if(/登录信息不存在|登录已失效|登录已过期|请重新登录/.test(body))return 'expired';
  const all=(root,selector)=>Array.from(root.querySelectorAll?.(selector)||[]);
  const visible=el=>el.getClientRects().length&&!el.closest('[hidden],[aria-hidden=true]')&&
    el.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false;
  const status=/已完成|进行中|待批阅|未开始|批阅中|已结束|阅卷中|未完成|未开启|待阅卷|已关闭|已截止|待评阅|评阅中/;
  const subject=/考试科目\s*[：:]?\s*/;
  const day=String.raw`(?:\d{4}\s*[-./年]\s*)?\d{1,2}\s*[-./月]\s*\d{1,2}日?(?:\s+\d\d?:\d\d(?::\d\d)?)?`;
  const date=new RegExp(String.raw`考试日期\s*[：:]?\s*((?:${day})(?:\s*(?:--?|[—–~～至])\s*${day})?)`);
  const clean=s=>s.replace(status,'').replace(/(?:进入|开始|继续|去|查看)(?:普通)?(?:阅卷|批阅|评阅|任务|题块)|选择题块|评阅阅卷/g,'')
    .replace(/^考试名称\s*[：:]\s*/,'')
    .replace(/(?:考试|阅卷)?状态\s*[：:]/g,'').replace(/\s*\n\s*/g,'').trim();
  const rows=new Map();
  function parse(text,title,source=text){
    const parts=text.split(subject);
    if(parts.length!==2)return;
    const when=date.exec(parts[1]);
    if(!when)return;
    title=clean(title||parts[0]).slice(0,120);
    const course=clean(parts[1].slice(0,when.index)).slice(0,45);
    if(!title||!course)return;
    return [title,course,when[1].replace(/\s*\n\s*/g,' '),source.match(status)?.[0]||'查看任务'];
  }
  function add(row){
    if(!row)return;
    const key=row.slice(0,3).join('|').replace(/\s+/g,'');
    if(!rows.has(key))rows.set(key,row);
  }

  // Some versions use a generic div around the heading and the two fields.
  const cards=new Set(all(document,'.yj-item,.yj-item-s,.zjks-item,.zjks-ul,li,.ivu-card,article'));
  for(const marker of all(document,'.yj-item-s,.yj-item-sn,.zjks-ul-a')){
    for(let el=marker;el&&el!==document.body;el=el.parentElement){
      if(subject.test(el.innerText)&&el.innerText.includes('考试日期')){cards.add(el);break;}
    }
  }
  let rest=body;
  const parsed=new Map(),wrappers=new Set();
  for(const card of cards){
    const raw=card.innerText;
    if(!subject.test(raw)||!raw.includes('考试日期'))continue;
    if(!visible(card)){rest=rest.replace(raw,'\n');continue;}
    if(raw.split(subject).length!==2)continue;
    const heading=all(card,'.yj-item-sn,.zjks-ul-a,.ivu-card-head,h1,h2,h3,h4,h5,.title').find(el=>
      visible(el)&&clean(el.innerText.split(subject)[0]));
    const noise='button,[role=button],.ivu-btn,.ivu-tag,.el-tag,.tag,.status';
    const strip=el=>all(el,noise).filter(visible).reduce((text,tag)=>text.replace(tag.innerText,''),el.innerText);
    const row=parse(strip(card),heading&&strip(heading).split(subject)[0],raw);
    if(!row)continue;
    rest=rest.replace(raw,'\n');
    parsed.set(card,row);
    // A one-item list can itself look like a card, including its section title.
    for(let p=card.parentElement;p&&p!==document.body;p=p.parentElement)wrappers.add(p);
  }
  for(const [card,row] of parsed)if(!wrappers.has(card))add(row);

  // Keep the line parser for unstructured pages and mixed card/list results.
  const lines=rest.split(/\n+/).map(s=>s.trim()).filter(Boolean);
  for(let i=0;i<lines.length;i++){
    if(!subject.test(lines[i]))continue;
    let start=i,end=i+1;
    while(start>0&&!clean(lines.slice(start,i).join('')+lines[i].split(subject)[0]))start--;
    while(end<lines.length&&end<i+12&&!subject.test(lines[end]))end++;
    add(parse(lines.slice(start,end).join('\n')));
  }
  if(rows.size)return Array.from(rows.values()).slice(0,100);
  const empty=lines.some(t=>/^(暂无(?:相关)?(?:数据|任务|考试|阅卷任务)|无数据|没有符合条件的记录)[。！!]?$/.test(t));
  const loading=document.readyState==='loading'||/加载中|正在加载|正在读取|请稍候|^loading\b/im.test(body)||
    all(document,'[aria-busy=true],.ivu-spin,.ivu-spin-fix,.el-loading-mask,.ant-spin-spinning,.loading,.loading-mask,.skeleton,[class*="skeleton" i]').some(visible);
  return empty&&!loading?'empty':[];
}
function bringTaskIntoView(title,calm) {
  const wanted=title.replace(/\s+/g,'');
  function matchesTitle(el){
    if(!el.getClientRects().length||!el.innerText)return false;
    let label=el.innerText;
    if(el.matches('.yj-item-sn,.zjks-ul-a,.ivu-card-head,h1,h2,h3,h4,h5,.title')){
      for(const tag of el.querySelectorAll('button,[role=button],.ivu-btn,.ivu-tag,.el-tag,.tag,.status')){
        if(tag.getClientRects().length)label=label.replace(tag.innerText,'');
      }
    }
    return label.replace(/\s+/g,'')===wanted;
  }
  const matches=Array.from(document.querySelectorAll('div,span,p,b,strong,h1,h2,h3,h4,h5,li,a')).filter(el=>
    matchesTitle(el)&&!Array.from(el.children).some(matchesTitle));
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
    el.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false;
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
