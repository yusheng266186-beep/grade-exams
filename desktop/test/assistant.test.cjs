'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const ws=require('../workspace.cjs');
const {context,answer,instructions}=require('../assistant.cjs');
const core=require('../ui/assistant-core.js');
const {buildCliLaunchSpec}=require('../../orchestrator/cli-runner.cjs');
const cfg={...ws.defaults,engine:'doubao',model:'DeepSeek V4.1 Flash',effort:'max'};
const x={settings:{...cfg,secret:'私人信息'},trials:[{result:'学生隐私'}],kind:'istudyway',job:{prompt:'题干示例',answer:'参考要点',criteria:[],maxScore:4},
  count:2,total:19,pendingCount:0,checked:0,binding:'私人信息',lastRun:{mode:'trial',ok:false,logs:['学生隐私']},
  pilot:{passed:false,metrics:{count:1,meanGap:2,timing:['私人信息']},config:cfg,recommendation:{...cfg,batch:1},comparison:[{model:cfg.model,student:'学生隐私'}]}};
test('local commands do not infer a submission or partial edits from prose',()=>{
  assert.deepEqual(core.local('帮我把并发调为4、每批2份、每次1份、试评12份，批到累计24，抽查25%').settings,
    {lanes:4,batch:2,chunk:1,trialCount:12,limit:'until',quantity:24,rate:25});
  assert.equal(core.local('并发 4，每批 2，试评 12').settings.trialCount,12);
  assert.equal(core.local('查看进度').action,'status');
  assert.equal(core.local('不要继续正式阅卷'),null);
  assert.equal(core.local('试评12，别提交'),null);
  assert.equal(core.local('超时怎么办？').action,'recovery');
});
test('plans are scoped to supported options and checked work cannot change service',()=>{
  for(const patch of [{trialCount:9},{lanes:25},{model:'unknown'},{split:true},{engine:'codebuddy',effort:'xhigh'},{rate:0},{rate:'2'},{rounding:'none'},JSON.parse('{"__proto__":1}')])
    assert.throws(()=>core.proposal(cfg,patch,ws.models));
  assert.throws(()=>core.proposal(cfg,{effort:'high'},ws.models,true));
  assert.equal(core.proposal(cfg,{rate:20},ws.models,true).next.rate,20);
  assert.throws(()=>core.parse({reply:'x',action:'start:full'}));
  assert.throws(()=>core.parse({reply:'x',action:'constructor'}));
  assert.equal(core.parse({reply:'x',action:'reference',reference:'sample'}).reference,undefined);
});
test('a pending submission takes priority over any request to try again',()=>{
  assert.deepEqual(core.recovery({...x,pendingCount:2},false).steps,['verify','records']);
  assert.deepEqual(core.recovery(x,true).steps,['status','stop']);
  assert.equal(core.recovery({...x,revision:[]},false).steps[0],'revision');
  assert.equal(core.recovery(x,false).steps[0],'recommend');
});
test('questions contain only selected counters, never original records or credentials',()=>{
  const c=context(x),plain=instructions({question:'看看进度',context:c});
  assert.doesNotMatch(plain,/私人信息|学生隐私|题干示例|参考要点/);
  assert.match(plain,/meanGap/);
  assert.match(instructions({question:'写答案',context:context(x,true)}),/题干示例/);
  assert.throws(()=>instructions({question:'x'.repeat(1801)}));
});
test('assistant uses text-only CLI permissions without changing grading runs',()=>{
  const spec=e=>buildCliLaunchSpec(e,'tmp','model','high','hello',true).args;
  assert.equal(spec('doubao').includes('ask_always'),true);
  const args=spec('codebuddy');
  assert.equal(args[args.indexOf('--tools')+1],'');assert.ok(!args.includes('-y'));
  assert.ok(buildCliLaunchSpec('codebuddy','tmp','model','high','hello').args.includes('ViewImage'));
});
test('only an inert validated proposal leaves the CLI process, directory removed on failure',async()=>{
  const data={...cfg,question:'请帮我安排试评',context:context(x)};
  let tmp;
  const reply=res=>async(...args)=>{
    tmp=args[1];assert.equal(args.at(-1).textOnly,true);assert.deepEqual(args[3],[]);
    return {rc:0,sessionId:'test',structured:{action:'configure',reply:'先试评',settings:{trialCount:15},command:'start:full'},...res};
  };
  assert.deepEqual(await answer(data,null,reply({})),{action:'configure',reply:'先试评',settings:{trialCount:15}});
  assert.ok(!fs.existsSync(tmp));
  await assert.rejects(answer(data,null,reply({otherTools:['Read']})),/额外工具/);
  await assert.rejects(answer(data,null,reply({errors:['timeout']})),/超时/);
  assert.ok(!fs.existsSync(tmp));
});
