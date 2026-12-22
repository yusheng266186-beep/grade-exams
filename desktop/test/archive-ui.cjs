'use strict';
// Run with the local withPage adapter. Native dialogs are represented by desk calls.
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const {rubric}=require('../demo.cjs');
const {defaults,models}=require('../workspace.cjs');
async function archiveUI(page){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(4500);
  await page.setViewportSize({width:960,height:675});
  await page.addInitScript(({rubric,defaults,models})=>{
    localStorage.setItem('autograding.guide.v32','seen');
    localStorage.setItem('calm','1');
    const rating={points:[4,4],total:8,note:'合成评语'};
    const job={id:'job',kind:'istudyway',job:{...rubric,source:'istudyway'},binding:'bound',readOnly:true,files:[],
      settings:{...defaults,engine:'codebuddy',model:'DeepSeek V4.1 Flash',effort:'high'},count:75,total:217,checked:1,
      waiting:[],external:[],trials:[],issueCount:0,rows:[{state:'已核对',number:46,batch:1,index:1,id:'paper',label:'第 46 份',score:8,result:{a:rating,b:rating}}]};
    window.desk={listen(fn){window.emit=fn;},async call(op){
      if(op==='promoteJob')return {value:{...job,readOnly:false,needsVerification:true}};
      return {value:structuredClone(({init:{models,list:[],components:{},platform:'darwin'},online:{},list:[job],importJob:job,get:job,
        exportJob:'C:/老师/期末-18.autograde.zip'})[op])};
    }};
  },{rubric,defaults,models});
  await page.goto(pathToFileURL(path.join(__dirname,'../ui/index.html')).href);
  const button=cmd=>page.locator('[data-cmd="'+cmd+'"]:visible').first();
  const click=cmd=>button(cmd).click();
  try{
    await click('importJob');
    await page.waitForSelector('.archive-notice');
    assert.match(await page.locator('.archive-notice').innerText(),/只读复查副本/);
    assert.ok(await button('run:verify').isDisabled());
    assert.ok(await button('export:formal').isEnabled());
    await click('exportJob');
    assert.match(await page.locator('#modal').innerText(),/期末-18.autograde.zip/);
    await click('close');
    await click('go:run');
    assert.ok(await button('run:full').isDisabled());
    assert.ok(await button('run:trial').isDisabled());
    await click('promoteJob');
    await page.waitForFunction(()=>d().needsVerification);
    assert.ok(await button('run:verify').isEnabled());
    await click('go:source');
    assert.ok(await button('exportJob').isEnabled());
    await page.evaluate(()=>emit({type:'started',data:{id:'job',mode:'verify'}}));
    assert.ok(await button('exportJob').isDisabled());
    await click('go:home');
    assert.ok(await button('importJob').isDisabled());
    await page.setViewportSize({width:1360,height:910});
    await page.evaluate(()=>{state.cloud.connected=true;render();});
    assert.ok(await button('importJob').isVisible());
    assert.deepEqual(errors,[]);
  }catch(e){console.error(errors,await page.locator('body').innerText());throw e;}
}
if(require.main===module)require(process.argv[2])(archiveUI).then(()=>console.log('PASS archive UI')).catch(e=>{console.error(e);process.exitCode=1;});
module.exports=archiveUI;
