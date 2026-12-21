'use strict';
// Local-only renderer regression checks. The synthetic screen has enough
// rows for a second scrollbar to be observable even at desktop height.
const {app}=require('electron');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const base=process.env.JW_TEST_APP||path.join(__dirname,'..');
const out=path.resolve(process.env.JW_TEST_OUT||'build/.qa/motion');
fs.mkdirSync(out,{recursive:true});
app.setPath('userData',fs.mkdtempSync(path.join(out,'motion-')));
const cloud=require(path.join(base,'cloud.cjs'));
cloud.restore=()=>{};
cloud.open=()=>{throw Error('No live portal in this test');};
app.once('browser-window-created',(_,win)=>{
  win.webContents.once('did-finish-load',()=>run(win).then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1)}));
});
require(path.join(base,'main.cjs'));

async function run(win){
  const c=win.webContents,js=s=>c.executeJavaScript(s);
  const until=async s=>{
    const started=Date.now();
    while(!await js(s)){
      if(Date.now()-started>4600)throw Error('Timed out '+s);
      await delay(65);
    }
  };
  const screen=async name=>fs.writeFileSync(path.join(out,name+'.png'),(await c.capturePage()).resize({width:840}).toPNG());
  const wheel=async(selector,dy)=>{
    const [x,y]=await js(`(()=>{const r=$('${selector}').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2].map(Math.round)})()`);
    c.sendInputEvent({type:'mouseWheel',x,y,deltaX:0,deltaY:dy,canScroll:true,hasPreciseScrollingDeltas:true});
    await delay(250);
  };
  await until('modal.open&&modal.classList.contains("guide")');
  const windows=process.env.JW_TEST_WINDOWS_UI==='1';
  if(windows)await js('env.platform="win32";document.body.classList.remove("mac")');
  await js(`(()=>{
    close();
    const rows=Array.from({length:24},(_,i)=>({label:'第 '+(i+1)+' 份',number:i+1,score:i%10,
        state:'已核对',result:{a:{total:i%10},b:{total:i%10}},review:i%4===0?{status:'差异在2分内',review:{total:i%10}}:null}));
    state.page='records';state.d={kind:'istudyway',job:{exam:'高三数学 · 合成样卷',question:'18'},
      rows,trials:[],external:[],audit:{rows:rows.filter(r=>r.review)},issueCount:0,waiting:[],checked:24,count:24,total:50};
    render(true);
  })()`);
  await js('document.fonts.ready.then(()=>true)');await delay(420);
  const result=await js(`(async()=>{
    const search=$('#search'),chart=$('.distribute');
    for(let i=0;i<10;i++){
      await command('tab:review');await command('tab:formal');
    }
    const stable=search===$('#search')&&chart===$('.distribute')&&rowsView.length===24;
    const active=$('#recordTable').getAnimations().length;
    await Promise.all([go('home'),go('records')]);
    const final=state.page;
    document.body.classList.add('calm');viewMotion.stop();
    await command('tab:review');await command('tab:formal');
    const quiet=$('#recordTable').getAnimations().length===0&&getComputedStyle($('#indicator')).transitionDuration==='0s';
    document.body.classList.remove('calm');
    return {stable,active,final,quiet};
  })()`);
  assert.ok(result.stable&&result.quiet&&result.active<=1);
  assert.equal(result.final,'records');
  console.log('OK rapid tabs preserve search and chart, latest page wins, no animation buildup or calm-mode transitions');
  for(const [w,h] of [[1360,910],[960,675],[1160,805]]){
    win.setContentSize(w,h);await delay(250);
    await js('stage.scrollTop=0');
    const ok=await js(`(()=>{
      const roll=$('#recordTable .roll'),t=$('#search'),tools=$('.records-tools');
      return [!!t,roll.clientHeight===roll.scrollHeight,roll.scrollWidth<=roll.clientWidth+1,
        stage.scrollWidth<=stage.clientWidth+1,tools.scrollWidth<=tools.clientWidth+1,
        !tools.innerText.includes('-1'),roll.querySelectorAll('tbody tr').length];
    })()`);
    assert.deepEqual(ok,[true,true,true,true,true,true,24]);
    await screen('results-'+w);
    await wheel('#recordTable tbody tr:first-child',-900);
    await until('stage.scrollTop>220');
    assert.equal(await js('$(".roll").scrollTop'),0);
    await until('Math.abs($(".roll th").getBoundingClientRect().top-stage.getBoundingClientRect().top)<2');
    await screen('columns-'+w);
    await js('stage.focus({preventScroll:true});stage.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true,cancelable:true}))');
    await until('stage.scrollTop+stage.clientHeight>=stage.scrollHeight-1');
    assert.ok(await js(`['.roll tbody tr:last-child','.to-top','.distribute'].every(s=>$(s).getBoundingClientRect().bottom<dock.getBoundingClientRect().top)`));
    await screen('end-'+w);
    await js('render()');assert.ok(await js('stage.scrollTop+stage.clientHeight>=stage.scrollHeight-1'));
    await js('$(".to-top").click()');await until('stage.scrollTop===0');
    await js(`$('input#search').value='第 24 份';$('#search').dispatchEvent(new Event('input',{bubbles:true}))`);
    assert.equal(await js('rowsView.length'),1);
    await js('$("#search").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    assert.equal(await js('rowsView.length'),24);
    await js('document.querySelector(\'[data-cmd="jump:end"]\').click()');
    await until('stage.scrollTop+stage.clientHeight>=stage.scrollHeight-1');
    console.log('OK scroll, sticky headers, paging, search, refresh and footer',w,h);
  }
  const end=await js('stage.scrollTop');
  await js("command('go:home')");
  if(windows){
    const alt=key=>js(`stage.focus({preventScroll:true});stage.dispatchEvent(new KeyboardEvent('keydown',{altKey:true,bubbles:true,key:'${key}'}))`);
    await alt('ArrowLeft');await until('state.page==="records"');
    assert.ok(await js('document.querySelector("kbd").innerText.includes("Ctrl")'));
    await alt('ArrowRight');await until('state.page==="home"');
    await alt('ArrowLeft');await until('state.page==="records"');
    console.log('OK Windows Ctrl F label, Alt Left and Alt Right');
  }else await js("command('back')");
  assert.equal(await js('state.page'),'records');
  assert.ok(await js('Math.abs(stage.scrollTop-'+end+')<2'));
  await js(`d().rows[0].review.gap=1;d().rows[2].result.b.total=1;command('tab:difference')`);
  assert.deepEqual(await js('rowsView.map(r=>r.number)'),[1,3]);
  await js(`$('#search').value='第 3 份';$('#search').dispatchEvent(new Event('input',{bubbles:true}))`);
  await js("command('go:home')");await js("command('go:records')");
  await js("command('back')");await js("command('back')");
  assert.deepEqual(await js('[state.page,state.tab,state.filter,rowsView.length]'),['records','difference','第 3 份',1]);
  await js("command('forward')");assert.equal(await js('state.page'),'home');
  await js("command('back')");await js("command('tab:formal')");
  assert.equal(await js('rowsView.length'),24);
  await js('stage.scrollTop=stage.scrollHeight');
  await js(`state.hist={rows:d().rows.map(r=>({...r,local:r.score})),progress:{total:50,count:24}};histDialog()`);
  await delay(380);
  assert.equal(await js('$(".history-roll").scrollHeight===$(".history-roll").clientHeight'),true);
  await js('$(".dialog-main").scrollTop=700;historyTop=$(".dialog-main").scrollTop;histDialog(true)');
  assert.ok(await js('historyTop>0&&$(".dialog-main").scrollTop===historyTop'));
  await js(`close();dialog("原图",viewMotion.zoomBar()+'<div class="paper-view" tabindex="0"><img src="assets/mark.svg" style="aspect-ratio:1/2"></div>');`);
  await delay(410);
  await js('$(".paper-view img").dispatchEvent(new MouseEvent("dblclick",{bubbles:true,clientX:410,clientY:340}))');
  assert.equal(await js('zoom'),175);
  await js('$(".zoom-reset").click()');
  assert.equal(await js('zoom'),100);
  await js('$(".paper-view").dispatchEvent(new WheelEvent("wheel",{bubbles:true,cancelable:true,ctrlKey:true,deltaY:-30,clientX:330,clientY:340}))');
  assert.ok(await js('zoom>100&&zoom<150'));
  await js('$(".paper-view").scrollTop=0');
  await wheel('.paper-view',-145);
  await until('$(".paper-view").scrollTop>0');
  assert.ok(await js('stage.scrollTop+stage.clientHeight>=stage.scrollHeight-1'));
  await js('viewMotion.magnify(175)');
  const [x,y]=await js('(()=>{const r=$(".paper-view").getBoundingClientRect();return [Math.round(r.left+150),Math.round(r.top+152)]})()');
  const left=await js('$(".paper-view").scrollLeft');
  c.sendInputEvent({type:'mouseDown',button:'left',x,y,clickCount:1});
  c.sendInputEvent({type:'mouseMove',modifiers:['leftButtonDown'],x:x-62,y:y-44});
  c.sendInputEvent({type:'mouseUp',button:'left',x:x-62,y:y-44,clickCount:1});
  await until('$(".paper-view").scrollLeft>'+left+'+35&&!$(".is-panning")');
  await js('close()');
  await delay(310);
  assert.ok(await js('!modal.open && getComputedStyle(modal).display==="none" && !stage.inert'));
  console.log('OK score differences, history, modal boundary, zoom, reset, drag and original image wheel');
}
