'use strict';
const assert=require('node:assert/strict'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {models,defaults}=require('../workspace.cjs');
const {rubric}=require('../demo.cjs');

async function teacherUI(page){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',e=>{if(e.type()==='error')errors.push(e.text());});
  page.setDefaultTimeout(4000);
  await page.setViewportSize({width:960,height:675});
  await page.addInitScript(({models,defaults,rubric})=>{
    localStorage.setItem('calm','1');localStorage.setItem('autograding.guide.v32','seen');
    const job={id:'job',kind:'istudyway',cloudProfileId:'default',binding:'qiao',scope:'exam',
      exam:'数学模拟考试',question:'18',job:{...rubric,source:'istudyway'},settings:defaults,
      count:2,total:10,checked:2,files:[],rows:[],trials:[],waiting:[],external:[],pendingCount:0};
    const profiles=[{id:'default',name:'高三数学',lastTeacherName:'乔老师',online:true},
      {id:'zhu',name:'高二数学',lastTeacherName:'祝老师',online:true}];
    let activeId='default',send;
    const view=()=>({activeId,profiles:profiles.map(p=>({...p,active:p.id===activeId}))});
    const online=()=>({profileId:activeId,connected:profiles.find(p=>p.id===activeId).online,tasks:[]});
    const panel={account:{active:{profileId:'qr'},profiles:[],serviceRoute:'internal'},usage:{codebuddy:{}}};
    window.portalRoute=async key=>{if(key==='work')send('cloud',{visible:false});};
    window.desk={listen(fn){send=window.sendEvent=(type,data)=>fn(structuredClone({type,data}));},async call(op,b={}){
      const reply=value=>({value:structuredClone(value)});
      const init={...panel,platform:'darwin',version:'test',list:[job],models,components:{}};
      if(op==='openCloud'){
        send('cloud',{profileId:activeId,visible:true,tabs:[],login:b.key==='login',active:b.key});
        return reply();
      }
      if(['createCloudProfile','switchCloudProfile','renameCloudProfile','removeCloudProfile','clearCloud'].includes(op)){
        const p=profiles.find(p=>p.id===b.profileId);
        if(op==='createCloudProfile'){activeId='new';profiles.push({id:activeId,name:b.name,online:false});}
        if(op==='switchCloudProfile')activeId=b.profileId;
        if(op==='renameCloudProfile')p.name=b.name;
        if(op==='removeCloudProfile')profiles.splice(profiles.indexOf(p),1);
        if(op==='clearCloud')p.online=false;
        send('cloudProfiles',view());send('online',online());
        return reply(view());
      }
      return reply(({init,get:job,online:online(),cloudProfiles:view(),list:[job],accounts:panel})[op]);
    }};
  },{models,defaults,rubric});
  await page.goto(pathToFileURL(path.join(__dirname,'../ui/index.html')).href);
  const click=async cmd=>page.locator((await page.locator('#modal').isVisible()?'#modal ':'')+'[data-cmd="'+cmd+'"]:visible').first().click();
  const text=selector=>page.locator(selector).innerText();
  const fits=()=>page.evaluate(()=>$('#bar').scrollWidth<=$('#bar').clientWidth+1);
  try{
    await click('jobs');await click('resumeJob:job:source');
    assert.ok(await fits());
    await click('teacher:list');
    assert.match(await text('.teacher-list'),/在线 · 上次识别为 乔老师/);
    await click('teacher:switch:zhu');
    assert.match(await text('.teacher-warning'),/祝老师.*乔老师/);
    await click('teacher:switch:default');
    assert.equal(await page.locator('.teacher-warning').count(),0);
    await click('settings');await click('teacher:edit:zhu');
    await page.fill('#teacherName','物理组');await click('teacher:save:zhu');
    assert.match(await text('.teacher-list'),/物理组/);
    await click('teacher:askClear:zhu');await click('teacher:clear:zhu');
    assert.match(await text('.teacher-list'),/未登录 · 上次识别为 祝老师/);
    assert.match(await text('#bar .teacher-switch'),/乔老师/);
    await click('teacher:add');await page.fill('#teacherName','化学组');await click('teacher:save:');
    assert.match(await text('#embedded'),/化学组[\s\S]*登录智慧教育云/);
    await click('teacher:list');
    assert.match(await text('.teacher-list'),/未登录/);
    await click('teacher:switch:default');
    await click('portal:work');
    await click('teacher:list');await click('teacher:delete:new');await click('teacher:remove:new');
    assert.equal(await page.locator('.teacher-row').count(),2);
    await click('close');
    await page.evaluate(()=>sendEvent('online',{profileId:'default',connected:true,paper:{binding:'other'}}));
    assert.match(await text('.teacher-warning'),/不符/);
    await page.evaluate(()=>sendEvent('started',{id:'job',mode:'trial'}));
    assert.ok(await page.locator('#bar .teacher-switch').isDisabled());
    assert.ok(await fits());
    assert.deepEqual(errors,[]);
  }catch(e){console.error(errors,await page.evaluate(()=>document.body.innerText.slice(-800)));throw e;}
}
if(require.main===module)require(process.argv[2])(teacherUI).then(()=>console.log('PASS cloud profiles UI')).catch(e=>{console.error(e);process.exitCode=1;});
module.exports=teacherUI;
