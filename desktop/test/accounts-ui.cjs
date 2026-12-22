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
      if(op==='refreshModels'){
        const items=[{name:'视觉模型',cliId:'vision',efforts:['xhigh','max'],credits:0.11}];
        const updatedAt=Date.now();
        const data={models:{...models,codebuddy:items.map(m=>m.name)},modelCatalog:{codebuddy:{models:items,updatedAt,source:'live'}}};
        await new Promise(resolve=>setTimeout(resolve,80));
        window.emit({type:'modelsUpdated',data});
        return {value:{...data,results:[{ok:true,engine:'codebuddy',count:1,updatedAt}]}};
      }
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
    const notices=await page.evaluate(()=>{
      const x=d(),old={...x};
      x.hasTeacher=true;
      x.jobHash='old';
      x.audit={total:x.count,jobHash:'old',engine:C().engine,model:C().model,effort:C().effort,
        ...scoring.auditOptions({...C(),rate:25})};
      const check=c=>{try{return auditNotice({...C(),...c});}catch(e){return e.message;}};
      const results=[check({}),check({rate:100}),check({rate:20}),check({rate:100,auditRule:{merge:'high',sentinel:'third'}}),
        check({engine:'doubao'}),check({model:'DeepSeek V4.1 Flash'}),check({effort:'max'})];
      x.jobHash='revised';
      results.push(check({}));
      x.teacherPending=true;
      results.push(check({}));
      state.d=old;
      return results;
    });
    assert.match(notices[0],/只继续未完成/);
    for(const msg of notices.slice(1,3))assert.match(msg,/仅补查新增答卷/);
    for(const msg of notices.slice(3,-1))assert.match(msg,/按新设置重新抽查/);
    assert.match(notices.at(-1),/先核对提交/);
    await page.evaluate(()=>{
      window.savedJob=state.d;
      state.d={...d(),checked:2,hasTeacher:true,lastService:{engine:'doubao',model:'DeepSeek V4.1 Flash',effort:'high'},
        audit:{rows:[{status:'未开始'}]},rows:[
          {label:'手批',score:4,teacher:{score:4}},
          {label:'双评',score:9,mergeMode:'balanced',result:{a:{total:8},b:{total:9}}}
        ]};
      render();
    });
    assert.ok(await page.locator('[data-cmd="run:revision"]').isEnabled());
    assert.match(await page.locator('.run-service').innerText(),/恢复上批设置/);
    await click('rules');
    await page.selectOption('[data-rule="merge"]','low');
    assert.match(await page.locator('#ruleImpact').innerText(),/跳过 1 份/);
    assert.equal(await page.locator('#ruleImpact tbody tr').count(),1);
    assert.ok(await page.locator('[data-cmd="saveRule"]').isEnabled());
    await click('close');
    await page.evaluate(()=>{state.d=window.savedJob;render();});
    await click('refreshModels:current');
    await wait(()=>env.modelCatalog?.codebuddy.source==='live');
    assert.equal(await page.evaluate(()=>C().model),'GLM 5.4');
    assert.match(await page.locator('[data-bind="settings.model"] option:checked').textContent(),/历史配置/);
    assert.match(await page.locator('[data-bind="settings.model"]').textContent(),/视觉模型 · x0.11 积分/);
    assert.match(await page.locator('#toast').innerText(),/1 个模型，更新于/);
    await click('modelHelp');
    assert.match(await page.locator('#modal').innerText(),/xhigh \/ max/);
    await click('close');
    await click('settings');
    await page.locator('.service-list summary').click();
    await page.locator('#modal [data-cmd="refreshModels:all"]').click();
    await wait(()=>!refreshingModels);
    assert.match(await page.locator('#serviceModels').innerText(),/视觉模型 · x0.11 积分/);
    assert.equal(await page.evaluate(()=>requests.filter(([op])=>op==='refreshModels').length),2);
    await page.locator('.service-list summary').click();
    await click('close');
    await page.evaluate(()=>{
      window.oldJob=d();
      state.d={...oldJob,kind:'istudyway',binding:'bound',checked:0,settings:{...C(),model:'视觉模型',effort:'max'}};
      materials.action('open');
    });
    const picker=page.locator('[data-choose="model"]');
    assert.equal(await picker.inputValue(),'视觉模型');
    const input=page.locator('[data-text]').first();
    await input.fill('未保存材料');
    await page.evaluate(()=>{
      const item={name:'视觉模型',cliId:'vision',efforts:['max'],credits:0};
      return emit({type:'modelsUpdated',data:{models:env.models,modelCatalog:{codebuddy:{models:[item]}}}});
    });
    assert.match(await picker.textContent(),/x0.00 积分/);
    assert.equal(await input.inputValue(),'未保存材料');
    assert.deepEqual(await page.locator('[data-choose="effort"] option').evaluateAll(opts=>opts.map(o=>o.value)),['','max']);
    await page.evaluate(()=>{materials.reset();state.d=oldJob;});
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
