'use strict';
// Keep query strings, login challenges and arbitrary SPA parameters off the wire.
function pageInfo(raw){
  try{
    const u=new URL(raw);
    if(u.protocol!=='https:'||u.username||u.password||u.port||!/(^|\.)istudyway\.com\.cn$/i.test(u.hostname))return null;
    const route=u.hash.split('?')[0];
    const login=/login|sign[-_]?in|passport|oauth|password|register|captcha|verify|登录/i.test(decodeURIComponent(u.hostname+u.pathname+route));
    const center=u.origin+u.pathname==='https://www.istudyway.com.cn/zhihuiyun/dajingOnlineReading/index.html';
    const navigation=center&&!login&&(!route||/^#\/(?:(?:markingTask|chooseBlock|taskDetail)\/?)?$/.test(route));
    const report=center&&!login&&/^#\/report\/?$/.test(route);
    return {url:u.origin+u.pathname+(navigation||report||route==='#/'?route:''),login,navigation,report};
  }catch{return null;}
}

// Runs in an isolated world. Never read form values, HTML, application state or storage.
function visiblePage(expected,click){
  const visible=el=>el.getClientRects().length&&el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  if(location.href!==expected)return {error:'页面已切换，请重新读取。'};
  if(!document.body)return {error:'页面加载中，请稍后再试。'};
  const loginFields='input[type=password],input[autocomplete=username],input[name=username i],input[placeholder*="用户名"]';
  if(/(?:登录|会话)(?:信息|状态)?(?:已)?(?:不存在|失效|过期|超时)|请(?:先|重新)登录/.test(document.body.innerText)||
    Array.from(document.querySelectorAll(loginFields)).some(visible))return {error:'请先在平台完成登录。'};
  const skip='form,input,textarea,select,option,script,style,noscript,iframe,[contenteditable],[hidden],[aria-hidden=true],'+
    '[role=textbox],[class*="account" i],[class*="user-info" i],[class*="avatar" i]';
  const control='button,a,[role=button],[role=link],[onclick],.ivu-btn,.el-button';
  const compact=s=>s.normalize('NFKC').replace(/\s+/g,'');
  const danger=s=>/提交|打分|评分|改分|保存|确认|给分|分数|成绩|删除|撤销|退出|submit|save|score|confirm/i.test(compact(s));
  const sensitive=s=>/账号|密码|用户名|验证码|登录|cookie|token|authorization|手机号|1[3-9]\d{9}/i.test(s);
  const texts=new Map(),lines=[],candidates=new Set();
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  for(let node=walker.nextNode();node;node=walker.nextNode()){
    const el=node.parentElement;
    if(!el||el.closest(skip)||!visible(el))continue;
    const text=node.nodeValue.trim().replace(/\s+/g,' ');
    if(!text||sensitive(text))continue;
    if(lines.length<500)lines.push(text.slice(0,300));
    let button=el.closest(control);
    // A child can inherit cursor:pointer from a submit control. Check the
    // entire clickable label so a safe-looking nested span cannot trigger it.
    if(!button&&getComputedStyle(el).cursor==='pointer'){
      button=el;
      while(button.parentElement!==document.body&&getComputedStyle(button.parentElement).cursor==='pointer')button=button.parentElement;
    }
    for(let p=el;p&&p!==document.body;p=p.parentElement){
      const prev=texts.get(p)||'';
      if(prev.length<1000)texts.set(p,(prev?prev+' ':'')+text.slice(0,1000));
    }
    if(button)candidates.add(button);
  }
  const buttons=[],targets=[];
  for(const el of candidates){
    const text=texts.get(el)||'';
    if(!/^(?:开始|去|进入|继续|我要|查看|打开|前往)?(?:普通)?(?:阅卷|批阅)(?:任务)?$|^(?:评阅阅卷|进入|任务|查看任务|进入任务|选择题块|打开题块|进入题块)$/.test(compact(text)))continue;
    if(el.closest(':disabled,[disabled],[aria-disabled=true],[inert],[type=submit],[form],[formaction],[download]')||
       el.parentElement?.closest(control)||getComputedStyle(el).pointerEvents==='none')continue;
    if(compact(el.innerText||'')!==compact(text)||danger([el.title,el.getAttribute('aria-label'),el.getAttribute('onclick'),el.id,el.className].join(' ')))continue;
    if(el.hasAttribute('href')){
      let dest;
      try{dest=new URL(el.getAttribute('href'),document.baseURI);}catch{continue;}
      if(dest.origin!==location.origin||dest.username||dest.password||danger(dest.href)||
        !/^\/zhihuiyun\/(?:dajingOnlineReading|readoverhomework)\/index\.html$/.test(dest.pathname)||
        (dest.hash&&!/^#\/(?:(?:markingTask|chooseBlock|taskDetail)\/?)?(?:\?|$)/.test(dest.hash)))continue;
    }
    const card=el.closest('tr,li,article,.ivu-card,.el-card,.card,[class*="task-item"],[class*="block-item"]');
    let parent=card||el.parentElement;
    while(!card&&parent&&compact(texts.get(parent)||'')===compact(text))parent=parent.parentElement;
    const context=(texts.get(parent)||text).slice(0,500);
    buttons.push({index:buttons.length,text,context});
    targets.push(el);
  }
  if(!click)return {title:sensitive(document.title)?'':document.title.slice(0,150),lines,buttons};
  const matches=buttons.filter(b=>compact(b.text).includes(compact(click.match))&&compact(b.context).includes(compact(click.contextMatch)));
  if(matches.length!==1)return {error:matches.length?'匹配了多个入口，请指定更准确的卡片文字。':'未找到可安全点击的入口。'};
  targets[matches[0].index].click();
  return matches[0];
}

async function inspectPage(raw,click,evaluate){
  const info=pageInfo(raw);
  if(!info||info.login)throw Error('请打开已登录的智慧教育云页面。');
  if(click){
    if(!info.navigation)throw Error('只能在阅卷任务或题块列表选择入口。');
    if(typeof click.match!=='string'||!click.match.trim()||click.match.length>60||
      typeof click.contextMatch!=='string'||click.contextMatch.length>500)throw Error('请指定入口和卡片文字。');
  }
  // Report tables can include staff contact details. Identify the route only.
  if(info.report)return {url:info.url,title:'评阅监控',lines:[],buttons:[]};
  const result=await evaluate(visiblePage,raw,click||null);
  if(!result)throw Error('页面已切换，请重新读取。');
  if(result.error)throw Error(result.error);
  return {...result,url:info.url};
}
async function readPage(c,click){
  const raw=c.getURL();
  if(c.isLoadingMainFrame())throw Error('页面加载中，请稍后再试。');
  return inspectPage(raw,click,async(fn,...args)=>{
    const code='('+fn.toString()+')('+args.map(x=>JSON.stringify(x)).join(',')+')';
    let result;
    try{result=await c.executeJavaScriptInIsolatedWorld(1001,[{code}]);}
    catch{throw Error('无法读取当前页面，请检查页面是否已切换。');}
    if(!click&&(c.isDestroyed()||c.getURL()!==raw))throw Error('页面已切换，请重新读取。');
    return result;
  });
}
module.exports={pageInfo,readPage,inspectPage};
