'use strict';
const assert=require('node:assert/strict'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {models,defaults}=require('../workspace.cjs');
const {rubric}=require('../demo.cjs');
async function accountUI(page){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(4500);
  await page.setViewportSize({width:960,height:675});
  await page.addInitScript(({models,defaults,rubric})=>{
    const x={id:'job',kind:'local',job:rubric,settings:{...defaults,engine:'codebuddy',model:'GLM 5.4',effort:'high'},
      files:[],count:4,total:19,checked:4,rows:[],trials:[],waiting:[],external:[],pendingCount:0};
    const stat={starts:3,modelCalls:4,credits:1.25,creditStatus:'partial',tokens:300,tokenStatus:'known'};
    const report={today:stat,job:stat,run:stat},account={active:{profileId:'qr'},profiles:[{id:'backup',name:'备用',tail:'****0123',environment:'internal',serviceRoute:'internal'}],serviceRoute:'internal'};
    const panel={account,resident:false,usage:{codebuddy:{qr:report,backup:report},doubao:report}};
    window.requests=[];
    window.desk={listen:fn=>{window.emit=fn;},call:async(op,b={})=>{
      requests.push([op,b.profileId,b.token]);
      if(op==='save')Object.assign(x,{settings:b.settings,job:b.job});
      if(op==='autoSwitch')panel.autoSwitch=b.enabled;
      if(op==='resident')panel.resident=b.enabled;
      if(op==='accountChange'&&b.action==='save')account.profiles.push({id:'added',name:b.name,environment:b.environment,baseUrl:b.baseUrl,tail:'****'+b.apiKey.slice(-4),serviceRoute:'custom'});
      if(op==='resumeAccount'||op==='accountChange'&&b.action==='switch'){
        account.active.profileId=b.profileId;
        account.serviceRoute=account.profiles.find(v=>v.id===b.profileId)?.serviceRoute||'internal';
      }
      if(op==='resumeAccount')window.emit({type:'started',data:{id:'job',mode:'full'}});
      const init={platform:'darwin',list:[],models,...panel,components:{doubao:true,codebuddy:true,node:true},active:{id:'job',mode:'full'}};
      return {value:structuredClone(({get:x,save:x,review:'ok',init,online:{},list:[],accounts:panel,accountChange:panel,resumeAccount:panel,resident:panel.resident})[op])};
    }};
    localStorage.setItem('calm','1');
  },{models,defaults,rubric});
  await page.goto(pathToFileURL(path.join(__dirname,'../ui/index.html')).href);
  const click=cmd=>page.locator('[data-cmd="'+cmd+'"]:visible').first().click();
  const wait=expr=>page.waitForFunction(expr);
  try{
    await wait('document.querySelectorAll(".run-service .usage-card").length===2');
    assert.match(await page.locator('.run-service').innerText(),/部分统计/);
    await page.evaluate(()=>emit({type:'finished',data:{reason:'quotaExhausted',id:'job',mode:'full',ok:false,resumeToken:'manual',
      interruption:{engine:'codebuddy',profileId:'qr',checked:4,progress:4,total:19,nextMode:'full',serviceRoute:'internal'}}}));
    await wait('$("#dialogTitle")?.innerText.includes("额度不足")');
    assert.equal(await page.evaluate(()=>requests.some(([k])=>k==='resumeAccount')),false);
    assert.match(await page.locator('#modal').innerText(),/本批未提交/);
    await click('acct:resume:backup');
    await wait('!modal.open && state.active==="full"');
    assert.deepEqual(await page.evaluate(()=>requests.find(([k])=>k==='resumeAccount')),['resumeAccount','backup','manual']);
    await page.evaluate(()=>emit({type:'finished',data:{ok:false,id:'job',mode:'full',error:'停止'}}));
    await wait('!state.active');
    await click('settings');
    await page.locator('[data-cmd="acct:auto"]').check();
    await wait('env.autoSwitch===true');
    await page.locator('#resident').check();
    await wait('env.resident===true');
    await page.locator('#modal [data-cmd="acct:manage"]').click();
    await click('acct:edit');await page.fill('#cbName','自定义');
    await page.selectOption('#cbSite','custom');
    assert.ok(await page.isVisible('#cbCustom'));
    await page.fill('#cbUrl','https://example.org/v1');await page.fill('#cbKey','ck_secret_test1234');
    await click('acct:save:');
    await wait('$("#dialogTitle").innerText.includes("管理")');
    assert.doesNotMatch(await page.content(),/ck_secret/);
    await click('acct:use:added');
    await wait('!modal.open && env.account.active.profileId==="added"');
    assert.match(await page.locator('.run-service').innerText(),/https:\/\/example.org\/v1/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('.usage-card')].every(x=>x.scrollWidth<=x.clientWidth+1)));
    await page.evaluate(()=>emit({type:'started',data:{id:'job',mode:'full'}}));
    await page.evaluate(()=>emit({type:'finished',data:{reason:'rateLimited',id:'job',mode:'full',ok:false,
      interruption:{engine:'codebuddy',profileId:'added',checked:4,progress:4,total:19,nextMode:'full',serviceRoute:'custom'}}}));
    await click('acct:other:doubao');
    await wait('$("#dialogTitle")?.innerText.includes("确认试评")');
    assert.equal(await page.evaluate(()=>C().engine),'doubao');
    assert.equal(await page.evaluate(()=>requests.some(([op])=>op==='start')),false);
    assert.ok(await page.locator('#modal [data-cmd="start:trial"]').isDisabled());
    assert.deepEqual(errors,[]);
  }catch(e){console.error(errors,await page.evaluate(()=>document.body.innerText.slice(-900)));throw e;}
}
if(require.main===module)require(process.argv[2])(accountUI).then(()=>console.log('PASS account UI')).catch(e=>{console.error(e);process.exitCode=1;});
module.exports=accountUI;
