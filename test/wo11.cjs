'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { timing } = require('../engine/timing.cjs');
const { connect, request } = require('../engine/bridge.cjs');
const { serviceFailure } = require('../orchestrator/usage.cjs');
const { runCliLane } = require('../orchestrator/cli-runner.cjs');
const { laneSummary } = require('../orchestrator/diagnostic-logs.cjs');
const policy = require('../engine/policy.cjs');
const scoring = require('../engine/scoring.js');

function checkPolicies(tmp) {
  const dir = path.join(tmp, 'matrix', 'records'), file = path.resolve(dir, '../job.json');
  fs.mkdirSync(dir, {recursive:true});
  const ids = [];
  for (const maxScore of [10, 25, 39]) for (const step of [1, 0.5]) {
    fs.writeFileSync(file, JSON.stringify({source:'local', exam:'数学', question:'18', step, maxScore,
      prompt:'计算',answer:'答案',criteria:[{key:'解答',points:maxScore,rule:'按步骤给分'}]}));
    const info = {scope:policy.hash('scope'),binding:policy.hash('teacher'),jobHash:policy.identity(policy.load(file))};
    for (const engine of ['doubao','codebuddy']) for (const sentinelMode of ['flag','third'])
      for (const [merge] of scoring.methods) for (const [rounding] of scoring.rounds)
        for (const thirdPair of ['average','same']) {
          const mergeMode = {merge,rounding,thirdPair,highShare:70};
          ids.push(policy.draft(dir,{...info,mergeMode,sentinelMode,scoring:{engine,model:'M',effort:'high'}}).id);
        }
  }
  assert.equal(ids.length,720);
  // SHA-256 of the ordered IDs produced by the policy and scoring modules in 2103da7.
  assert.equal(policy.identity(ids),'f89dc93a6fb95d75d81b835c3618c202807fe6f664be0375ff97a659ca1db28d');
}

async function probes(tmp) {
  let active=0,peak=0,sessions=0;
  const channel={mode:'exchange',model:'test',effort:'high',async dispatch(file){
    const {ticket}=JSON.parse(fs.readFileSync(file));
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    fs.writeFileSync(path.join(path.dirname(file),'result.json'), JSON.stringify({
      ticket,engine:'fixture',session:'s'+(++sessions),model:'test',effort:'high',vision:true,isolated:true
    }));
  }};
  const signal=new AbortController().signal;
  await connect(channel,tmp,signal,1);
  assert.deepEqual([peak,sessions],[1,2]);
  await connect(channel,tmp,signal,2);
  assert.deepEqual([peak,sessions],[2,4]);
  channel.dispatch=file=>fs.writeFileSync(path.join(path.dirname(file),'result.json'),
    JSON.stringify({ok:false,ticket:'another',reason:'authFailed'}));
  await assert.rejects(request(channel,tmp,signal,{operation:'probe'}),e=>!e.reason&&/编号/.test(e.message));
}

async function faults(tmp) {
  for(const event of [{type:'error',error:{status:401}},{category:'auth'},{type:'system',errors_info:{code:401}},
    {type:'error',result:'401 Unauthorized'},{stderr:'{"message":"HTTP 401 Unauthorized"}'}])
    assert.equal(serviceFailure(event).reason,'authFailed');
  for(const event of [{type:'result',result:'答卷 401'},{type:'assistant',message:'401'},{stderr:'评分依据 401'},
    {stderr:'{"type":"assistant","message":"HTTP 401"}'},{stderr:{message:'第 401 题'}}])
    assert.equal(serviceFailure(event).reason,null);
  const root=fs.mkdtempSync(path.join(tmp,'auth-'));
  const executable=path.join(root,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy');
  fs.mkdirSync(path.dirname(executable),{recursive:true});
  const old=process.env.JW_CLI_ROOT;
  process.env.JW_CLI_ROOT=root;
  try {
    for (const output of ['process.stdout.write(JSON.stringify({type:"error",message:"HTTP 401"}))',
      'process.stderr.write(JSON.stringify({error:{statusCode:401},headers:{authorization:"private"}}))',
      'console.log(JSON.stringify({type:"result",is_error:true,result:"401 Unauthorized"}))']) {
      fs.writeFileSync(executable,output+';setInterval(()=>{},10000);');
      const began=Date.now();
      const r=await runCliLane('codebuddy',root,'fixture',[],'fake','high',45,'auth',null,AbortSignal.timeout(5000));
      assert.equal(r.reason,'authFailed');
      assert.ok(!r.timedOut&&Date.now()-began<4000);
      const summary=laneSummary('primary',r,'process');
      assert.ok(Number.isFinite(summary.firstFaultMs)&&summary.closeMs>=summary.firstFaultMs);
      assert.equal(summary.resultSeen,output.includes('"result"'));
      assert.doesNotMatch(JSON.stringify(summary),/private|authorization|headers/i);
    }
  } finally {
    if(old===undefined)delete process.env.JW_CLI_ROOT;
    else process.env.JW_CLI_ROOT=old;
  }
}

module.exports=async function wo11(tmp){
  checkPolicies(tmp);
  assert.deepEqual(timing(1),{lease:360,scoring:345,submit:350});
  assert.deepEqual(timing(2),{lease:180,scoring:165,submit:170});
  for(const [script,args] of [['commander.cjs',['--mode','trial']],['grade.cjs',['.','--validate']]]){
    const nodeArgs=script==='grade.cjs'&&!globalThis.WebSocket?['--experimental-websocket']:[];
    const r=spawnSync(process.execPath,[...nodeArgs,path.resolve(__dirname,'..',script),...args,'--merge','single'],{encoding:'utf8'});
    assert.notEqual(r.status,0);
    assert.match(r.stderr+r.stdout,/--merge/);
  }
  await probes(tmp);
  await faults(tmp);
  console.log('PASS [WO-11] 720 policy IDs, double rating, lease limits, probe slots and immediate auth failure');
};
