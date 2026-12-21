'use strict';
const nav=document.querySelector('nav');
desk.listen(({type,data})=>{
  if(type!=='cloud')return;
  nav.innerHTML=Object.entries(data.catalog).map(([key,{title,icon}])=>`<button data-route="${key}" class="${key===data.active?'chosen':''}">${icons[icon]}${title}</button>`).join('');
  document.querySelector('[data-route=link]').innerHTML=icons['scan-line']+(data.ready?'关联当前题目':'读取阅卷页');
});
document.querySelector('#controls').innerHTML=[['back','arrow-left','后退'],['forward','arrow-right','前进'],['reload','refresh-cw','刷新']].map(([route,icon,title])=>`<button class="small" title="${title}" data-route="${route}">${icons[icon]}</button>`).join('');
document.querySelector('#return').innerHTML=icons['arrow-left']+'返回工作台';
document.addEventListener('click',e=>{const el=e.target.closest('button');if(el)window.portalRoute(el.dataset.route);});
window.portalRoute('state');
