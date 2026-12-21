'use strict';
const {setTimeout:delay}=require('node:timers/promises');
const assert=require('node:assert/strict');

// Executed only on our local renderer and synthetic test data.
function inspect(){
  const root=document.querySelector('dialog[open]')||document.getElementById('stage');
  const all=(q,el=root)=>Array.from(el.querySelectorAll(q)).filter(n=>n.offsetWidth);
  const rect=n=>n.getBoundingClientRect();
  const errors=[];
  let comparisons=0,maxDelta=0;
  function same(elements,props,label){
    if(elements.length<2)return;
    const bounds=elements.map(rect);
    for(const prop of props){
      const values=bounds.map(b=>b[prop]);
      const delta=Math.max(...values)-Math.min(...values);
      maxDelta=Math.max(maxDelta,delta);comparisons++;
      if(delta>1)errors.push([label,prop,values]);
    }
  }
  const pair=(nodes,label)=>same(nodes,['top','bottom','width'],label);
  for(const parent of all('.split,.ref-cols,.boxes,.task-list,.quick,.runs,.guide-presets .actions')){
    const kids=all(':scope > :not(.wide)',parent);
    const cols=getComputedStyle(parent).gridTemplateColumns.split(' ').length;
    same(kids,['width','height'].filter(prop=>prop==='width'||!parent.classList.contains('split')),parent.className);
    for(let i=0;i<kids.length;i+=cols){
      const row=kids.slice(i,i+cols);
      pair(row,parent.className);
      for(const sub of [':scope>.titleline',':scope>.card-foot',':scope>.task-actions',
        ':scope>.ref-drop',':scope>.ref-range',':scope>textarea']){
        pair(row.map(n=>n.querySelector(sub)).filter(Boolean),sub);
      }
    }
  }
  for(const wrapper of all('.quantity,.password-box,.search-box')){
    const input=wrapper.querySelector('input');
    const mid=n=>rect(n).top+rect(n).height/2;
    for(const tool of all('button.inside',wrapper)){
      if(!input||Math.abs(mid(input)-mid(tool))>1)errors.push(['field tool vertical alignment',wrapper.className]);
    }
  }
  const modules=all('.nav-panel .module');
  same(modules,['width','height'],'platform modules');
  for(let i=0;i<modules.length/2;i++)pair([modules[i],modules[i+modules.length/2]],'platform rows');
  same(all('.service-row>button'),['width','height','right'],'account actions');
  const stage=document.getElementById('stage'),dock=document.getElementById('dock');
  if(!dock.hidden&&rect(stage).bottom>rect(dock).top+1)errors.push('overlapping dock');
  for(const n of [root,...all('.panel,.task-tile,.ref-slot,.nav-panel,.dialog-main,.dialog-foot,.model-tips,.guide-wrap section,.service-config,button')]){
    if(n.scrollWidth>n.clientWidth+3)errors.push([n.className||n.tagName,n.scrollWidth,n.clientWidth]);
  }
  if(document.documentElement.scrollWidth>innerWidth+1)errors.push('page overflow');
  const main=root.querySelector('.split,.task-panel,.boxes,.welcome');
  if(root===stage&&main){
    same([main,document.getElementById('bar')],['left','right'],'page frame');
  }
  return {errors,comparisons,maxDelta,size:[innerWidth,innerHeight],scroll:stage.scrollHeight-stage.clientHeight};
}

module.exports=async function verifyLayout(win,name,resize=false){
  const initial=win.getContentSize();
  const sizes=resize?[initial,[960,675],[1160,805]]:[initial];
  const reports=[];
  try{
    for(const [width,height] of sizes){
      if(width!==initial[0]||height!==initial[1]){
        win.setContentSize(width,height);await delay(170);
      }
      const result=await win.webContents.executeJavaScript('('+inspect.toString()+')()');
      reports.push(result);
      assert.deepEqual(result.errors,[],name+' '+result.size.join('×')+' '+JSON.stringify(result.errors));
    }
  }finally{
    if(resize){win.setContentSize(...initial);await delay(160);}
  }
  console.log('Layout',name,JSON.stringify(reports.map(r=>[r.size,r.comparisons,r.maxDelta,r.scroll])));
};
