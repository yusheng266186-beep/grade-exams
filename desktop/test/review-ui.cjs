'use strict';
// Offline renderer test. Invoke with a local withPage adapter. No Electron profile.
const {pathToFileURL}=require('node:url');
const path=require('node:path'),fs=require('node:fs');
const assert=require('node:assert/strict');
const {rubric}=require('../demo.cjs');
const {defaults,models,mergePeerStats}=require('../workspace.cjs');

async function reviewFixture(page,width=960,height=675){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.setViewportSize({width,height});
  const image='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'../sample/P01.png')).toString('base64');
  const site=require('./fixture.cjs').monitorSite();
  const p=mergePeerStats(null,await site.call('peerStats'),undefined,Date.now());
  const updated=mergePeerStats(p,await site.call('peerStats',{blockAttrId:'other-attr',markingType:2}),0,Date.now());
  await page.addInitScript(({rubric,defaults,models,image,p,updated})=>{
    const rows=Array.from({length:40},(_,i)=>{
      const score=i%2===0?4.5:7;
      const a={points:[score,0],total:score,note:'示例'},result={a,b:a,score};
      const review={id:'id'+i,score,status:i>=32?'未开始':'一致',graded:result,review:a,gap:0};
      return {id:review.id,label:'第 '+(i+1)+' 份',batch:1,index:i+1,state:'已核对',review,result,score,originalScore:score};
    });
    rows[2].revisions=[{at:'2026-10-12',mergeMode:'single',score:4,result:{a:{total:4,points:[4,0],note:'旧评语'},b:null}}];
    window.peerCalls=[];
    window.jobFixture={id:'job',kind:'istudyway',binding:'bound',files:[],job:{...rubric,step:.5},settings:{...defaults,model:'DeepSeek V4.1 Flash',engine:'codebuddy',effort:'high'},
      rows,checked:40,count:40,total:70,waiting:[],trials:[],external:[],issueCount:0,audit:{rows:rows.map(r=>r.review)}};
    window.activityFixture={phase:'audit',completed:32,total:40,stage:'抽查',detail:'已保存',percent:80};
    window.desk={listen(fn){window.emit=fn;},async call(op,args){
      if(op==='peerStats'){
        peerCalls.push(args);
        jobFixture.peerStats=args.blockAttrId?updated:p;
        return {value:{peerStats:structuredClone(jobFixture.peerStats),cooldownUntil:Date.now()+5000}};
      }
      if(op==='start'||op==='export')window.request=args;
      const init={platform:'darwin',models,components:{},list:[],active:{mode:'full',id:'job',activity:activityFixture}};
      const history={rows:rows.map((r,i)=>({number:i+1,id:r.id,local:r.score,score:r.score})),progress:{count:40,total:40}};
      return {value:structuredClone(({init,get:jobFixture,online:{},image:[image],list:[],history,reviewed:[args.paperId],cleanLogs:2})[op])};
    }};
    localStorage.setItem('calm','1');
  },{rubric,defaults,models,image,p,updated});
  await page.goto(pathToFileURL(path.join(__dirname,'../ui/index.html')).href);
  return errors;
}

async function reviewUI(page){
  const errors=await reviewFixture(page);
  const click=cmd=>page.locator('[data-cmd="'+cmd+'"]:visible').first().click();
  const js=script=>page.evaluate(script);
  const wait=script=>page.waitForFunction(script);
  try{
    assert.match(await page.locator('.live-link').innerText(),/查看实时抽查/);
    await page.locator('#taskMeter').click();
    await wait("state.page==='records' && state.tab==='review'");
    assert.ok(await page.locator('.peer-refresh').isDisabled());
    assert.equal(await js('rowsView.length'),32);
    await click('queue:queued');assert.equal(await js('rowsView.length'),8);
    await click('tab:formal');await page.locator('.task-shortcut').click();
    assert.equal(await js('rowsView.length'),32);
    await click('band:1');assert.equal(await js('rowsView.length'),16);
    await click('score:4.5');await page.fill('#search','第');
    await click('export:filtered');assert.equal(await js('request.selection.length'),16);
    await click('blind');await wait('!!$("#sheetImage img")');
    await page.keyboard.press('Space');await page.keyboard.press('+');await page.keyboard.press('ArrowRight');
    await wait('$("#sheetImage img")?.style.width==="125%"');
    await page.keyboard.press('Space');
    assert.equal(await js('$("#newScore").disabled'),true);
    assert.equal(await js('$("#sheetNotes").querySelectorAll(".grade-note").length'),5);
    const position=await js('stage.scrollTop=620; window.original=$("#sheetImage img"); stage.scrollTop');
    assert.ok(position>0);
    await js('jobFixture.rows[32].review.status="一致";emit({type:"activity",data:{...activityFixture,completed:33}})');
    await wait('rowsView.length===17');
    assert.deepEqual(await js('[state.filter,state.exact,stage.scrollTop,modal.open,original===$("#sheetImage img"),$("#sheetCount").textContent]'),
      ['第',4.5,position,true,true,'2 / 16']);
    await js('emit({type:"finished",data:{mode:"full",ok:true,id:"job"}})');
    await wait('!$("#newScore").disabled');
    await page.locator('#sheetNotes details summary').click();
    assert.match(await page.locator('#sheetNotes details').innerText(),/历次评分[\s\S]*历史单评[\s\S]*旧评语/);
    await page.keyboard.press('e');
    assert.equal(await js('document.activeElement.id'),'newScore');
    await page.keyboard.press('ArrowRight');
    assert.equal(await js('$("#sheetCount").textContent'),'2 / 16');
    await page.fill('#newScore','5');await click('checkScore');
    await page.fill('#confirmPhrase','核定 4.5 -> 5');await click('sendScore');
    assert.deepEqual(await js('request.proposal'),{paperId:'id2',score:5,phrase:'核定 4.5 → 5'});
    await js('emit({type:"started",data:{mode:"teacher",id:"job"}})');
    await js('jobFixture.rows[2].score=5;jobFixture.rows[2].teacher={old:4.5,score:5,pending:false};emit({type:"finished",data:{mode:"teacher",ok:true,id:"job"}})');
    await wait('$("#sheetNotes .decisions")?.innerText.includes("4.5 → 5")');
    assert.equal(await js('rowsView.length'),16);
    await click('seen');await wait('sheetReader.current().reviewed');
    await click('sheet:next');await wait('!!$("#sheetImage img")');
    await click('close');await click('score:4.5');assert.equal(await js('state.exact'),null);
    await click('history');await click('histPaper:2');
    await wait('!!$("#sheetImage img")');
    assert.equal(await js('sheetReader.current().id'),'id2');
    assert.equal(await js('$("#sheetNotes").querySelectorAll(".grade-note").length'),5);
    await click('backHist');await click('close');await click('settings');await click('cleanLogs');
    await wait('$("#toast").innerText.includes("已清理 2")');
    await click('close');await click('go:source');
    assert.match(await page.locator('#peerPanel').innerText(),/同组教师进度与均分/);
    await click('peer:refresh');
    await wait('$("#toast").innerText.includes("进入本题阅卷页")');
    assert.equal(await js('peerCalls.length'),0);
    await js('state.cloud.paper={binding:"bound"}');
    await click('peer:refresh');
    await wait('!!$(".peer-overview")');
    assert.match(await page.locator('.peer-overview').innerText(),/8 \/ 40 · 20%/);
    assert.match(await page.locator('.peer-note').innerText(),/留意给分尺度/);
    assert.match(await page.locator('.peer-table tr:has(.chip.good)').innerText(),/林老师.*我/);
    assert.doesNotMatch(await page.locator('#peerPanel').innerText(),/13900001111|private/);
    assert.match(await page.locator('.peer-refresh').innerText(),/秒后可刷新/);
    await click('go:records');
    assert.ok(await page.locator('.peer-refresh').isDisabled());
    await click('peer:toggle');
    assert.equal(await page.locator('.peer-block').count(),3);
    await click('peer:0');
    assert.match(await page.locator('.peer-block').first().innerText(),/参考均分 7.67/);
    assert.ok(await page.locator('[data-cmd="peer:0"]').isDisabled());
    await click('peer:teachers');
    assert.equal(await page.locator('.peer-roster tbody tr').count(),10);
    assert.equal(await page.locator('.peer-roster').getByText('周老师',{exact:true}).count(),1);
    assert.equal(await page.locator('.peer-roster progress').count(),10);
    await click('peer:blocks');await click('peer:toggle');
    assert.deepEqual(await js('peerCalls'),[{id:'job'},{id:'job',blockAttrId:'other-attr',markingType:2}]);
    await click('assistant');
    await page.fill('#assistText','和其他老师均分相比我有没有偏松/偏严？');await click('assistant:send');
    assert.match(await page.locator('#assistLog').innerText(),/比全组参考均分低3.00 分/);
    assert.doesNotMatch(await page.locator('#assistLog').innerText(),/周老师|林老师|13900001111/);
    await click('close');
    await page.waitForFunction(()=>!document.querySelector('.peer-refresh').disabled,null,{timeout:7000});
    for(const kind of ['local','demo']){
      await page.evaluate(kind=>enter({...jobFixture,id:kind,kind,binding:null}),kind);
      assert.equal(await page.locator('#peerPanel').count(),0);
      await click('go:records');
      assert.equal(await page.locator('#peerPanel').count(),0);
    }
    assert.deepEqual(errors,[]);
  }catch(e){
    console.error(errors,await js('document.body.innerText.slice(0,600)'),await js('document.body.innerText.slice(-450)'));
    throw e;
  }
}
if(require.main===module)require(process.argv[2])(reviewUI).then(()=>console.log('PASS review reader DOM')).catch(e=>{console.error(e);process.exitCode=1;});
module.exports=reviewUI;
module.exports.reviewFixture=reviewFixture;
