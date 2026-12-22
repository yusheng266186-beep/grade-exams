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
test('checked work may propose new models, effort and rules without applying them',()=>{
  for(const patch of [{trialCount:9},{lanes:25},{model:'unknown'},{split:true},{engine:'codebuddy',effort:'xhigh'},{rate:0},{rate:'2'},{rounding:'none'},JSON.parse('{"__proto__":1}')])
    assert.throws(()=>core.proposal(cfg,patch,ws.models));
  const proposed=core.proposal(cfg,{engine:'codebuddy',model:'GLM 5.4',effort:'high',merge:'low'},ws.models,true);
  assert.equal(proposed.next.effort,'high');
  assert.equal(proposed.next.merge,'low');
  assert.equal(cfg.effort,'max');
  assert.equal(cfg.merge,'balanced');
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
    tmp=args[1];assert.equal(args.at(-1).textOnly,true);assert.equal(args.at(-1).maxRlRetries,1);assert.deepEqual(args[3],[]);
    return {rc:0,sessionId:'test',structured:{action:'configure',reply:'先试评',settings:{trialCount:15},command:'start:full'},...res};
  };
  assert.deepEqual(await answer(data,null,reply({})),{action:'configure',reply:'先试评',settings:{trialCount:15}});
  assert.ok(!fs.existsSync(tmp));
  await assert.rejects(answer(data,null,reply({otherTools:['Read']})),/额外工具/);
  await assert.rejects(answer(data,null,reply({errors:['timeout']})),/超时/);
  await assert.rejects(answer(data,null,reply({rateLimited:true,rc:1})),/繁忙/);
  assert.ok(!fs.existsSync(tmp));
});

const lib=require('../ui/assistant-library.js');
const {checkDraft}=require('../assistant.cjs');
const picture='data:image/png;base64,'+fs.readFileSync(require('node:path').join(__dirname,'../sample/P01.png')).toString('base64');
test('whole operation menu, sources, sheet numbers and page numbers are explicit',()=>{
  const tools=lib.areas.flatMap(([,keys])=>keys.split(' '));
  assert.equal(new Set(tools).size,tools.length);
  assert.deepEqual(tools.sort(),Object.keys(core.actions).filter(k=>!['none','workflow'].includes(k)).sort());
  assert.deepEqual(core.local('看试评第九份第 2 页'),{action:'paper',group:'trial',number:9,page:2});
  assert.equal(core.local('读取原题').group,'question');
  assert.equal(core.local('读抽查第 12 份评分详情').action,'details');
  assert.equal(core.local('不要打开第三份'),null);
  assert.throws(()=>core.parse({action:'paper',group:'trial',number:0,reply:'test'}));
  const t=lib.summary([{result:{a:{total:27},b:{total:27}},score:27},{result:{a:{total:30},b:{total:37}},score:31}]);
  assert.equal(t.mean,29);assert.equal(t.diffs[0].gap,7);assert.equal(t.diffs[0].number,2);
});
test('a second, independent audit rule can be previewed and reverted after grading',()=>{
  const p=core.proposal(cfg,{auditAtLimit:true,auditRule:{merge:'weighted',highShare:75,rounding:'down'}},ws.models,true);
  assert.equal(p.next.auditRule.highShare,75);assert.equal(p.next.merge,'balanced');assert.ok(p.next.auditAtLimit);
  ws.validateOptions(p.next);
  assert.throws(()=>core.proposal(cfg,{auditRule:{batch:3}},ws.models));
  assert.throws(()=>core.proposal(cfg,{auditAtLimit:1},ws.models));
  assert.equal(core.proposal(p.next,{auditRule:null},ws.models,true).next.auditRule,undefined);
});
test('sheet reading requires consent, exact pages and no extra program action',async()=>{
  const data={...cfg,question:'查看这两页',context:context(x),sources:[{kind:'trial',number:3,title:'不要发送这个文件名',pages:[{page:1,src:picture},{page:3,src:picture}]}]};
  let dir;
  const fake=(missing=[],action='none')=>async(...args)=>{
    dir=args[1];assert.ok(fs.existsSync(dir));
    assert.deepEqual(args[3],['sheet-01.png','sheet-02.png']);assert.equal(args.at(-1).textOnly,false);
    assert.doesNotMatch(args[2],/不要发送这个文件名/);assert.match(args[2],/"page":3/);
    return {rc:0,sessionId:'mock',missing,readOk:2-missing.length,structured:{action,reply:'保留原分'}};
  };
  await assert.rejects(answer(data,null,fake()),/确认/);
  data.authorizePages=true;
  const reply=await answer(data,null,fake());
  assert.equal(reply.pagesRead,2);assert.ok(!fs.existsSync(dir));
  await assert.rejects(answer(data,null,fake(['sheet-02.png'])),/未成功读取/);
  await assert.rejects(answer(data,null,fake([],'full')),/只允许分析/);
  assert.ok(!fs.existsSync(dir));
  data.sources[0].pages[1].src='file:///tmp/unapproved';
  await assert.rejects(answer(data,null,fake()),/JPG/);
});
test('teacher drafts are matched to the question, allowed step, sum and existing records',()=>{
  const ctx={question:'18',maxScore:4,step:1};
  const value={question:'18',maxScore:4,prompt:'求 1+1',answer:'2',criteria:[{key:'答案',points:4,rule:'结果正确'}]};
  assert.equal(checkDraft(value,ctx).criteria[0].points,4);
  assert.equal(checkDraft({...value,question:'第 18 题',maxScore:'4分'},ctx).criteria[0].points,4);
  assert.throws(()=>checkDraft(value,{...ctx,question:'19'}));
  assert.throws(()=>checkDraft(value,{...ctx,checked:1}));
  assert.throws(()=>checkDraft({...value,criteria:[{...value.criteria[0],points:3}]},ctx));
});
