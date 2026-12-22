'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const scoring = require('../engine/scoring.js');
const grading = require('../engine/grading.cjs');
const policy = require('../engine/policy.cjs');
const { measure } = require('../engine/pilot.cjs');
const { warning } = require('../engine/review.js');
const { compareGraded, report } = require('../engine/audit.cjs');

module.exports = async function wo10(tmp) {
  const limits = [20, 20, 20];
  const th = scoring.thresholds(60, limits);
  assert.deepEqual([th.thirdGap, th.balancedHighGap, th.itemGap, th.itemLimit(0), th.itemLimit(3)], [5, 2, 4, 4, 4]);
  const mixed = scoring.thresholds(60, [10, 20, 30]);
  assert.deepEqual([mixed.itemLimit(0), mixed.itemLimit(1), mixed.itemLimit(2), mixed.itemGap], [2, 4, 6, 6]);
  assert.equal(scoring.thresholds(40).thirdGap, 5);
  for (const max of [null, 15, 25, 39.5, Infinity]) {
    const small = scoring.thresholds(max, [5, 10]);
    assert.deepEqual([small.thirdGap, small.balancedHighGap, small.itemGap], [2, 1, 2]);
    assert.equal(scoring.describe('balanced', 1, max), scoring.describe('balanced'));
  }
  assert.match(scoring.describe('balanced', 1, 60), /不超过 2 分取高分.*超过 5 分/);
  assert.equal(scoring.compute(40, 42, null, 1, 'balanced', false, 60).score, 42);
  assert.equal(scoring.compute(40, 45, null, 1, 'balanced', false, 60).score, 43);
  assert.throws(() => scoring.compute(40, 46, null, 1, 'balanced', false, 60), /缺少三评/);
  assert.throws(()=>scoring.mode({merge:'single',rounding:'down'}),/双评/);
  assert.throws(()=>scoring.compute(41,null,null,1,'single'),/双评/);
  const rows = [{id:'01', imgKey:'paper'}], calls = [], evalCache = new Map();
  const rating = points => ({points, total:points.reduce((a,b)=>a+b), note:'卷面评分依据'});
  const run = (b, opts = {}) => grading.screenAndGrade(rows, async role => {
    calls.push(role);
    const points = {A:[14,14,14], B:b, C:[15,14,14]}[role];
    return {papers:[{id:'01', status:'OK', ...rating(points)}]};
  }, undefined, limits, 1, false, opts).then(items => items[0]);
  const pair = await run([16,16,15], {evalCache});
  assert.deepEqual(calls.splice(0), ['A','B']);
  assert.equal(pair.score, 45);
  assert.equal(scoring.fromRecord(pair, 1, 'balanced', 60).score, 45);
  assert.ok((await run(null, {evalCache})).fromCache);
  await assert.rejects(run(null,{mergeMode:'single',evalCache}),/双评/);
  assert.deepEqual(calls,[]);
  const single={a:rating([14,14,14]),b:null,c:null,score:42};
  assert.match(scoring.describeHistory('single',single),/历史单评.*42/);
  assert.throws(()=>scoring.fromRecord(single,1,'balanced'),/重评/);
  evalCache.set('paper',single);
  const third = await run([16,16,16], {evalCache});
  assert.deepEqual(calls.splice(0), ['A','B','C']);
  assert.equal(third.thirdReason, 'totGap');
  assert.equal((await run([18,14,14])).thirdReason, 'sentinel');
  const dispute = grading.classifyDispute(rating([5,10,20]), rating([7,10,17]), 'third', [10,20,30]);
  assert.deepEqual(dispute, {maxItemDiff:3,sentinelFlag:true,needThird:true,thirdReason:'sentinel'});
  assert.ok(grading.classifyDispute(rating([8]), rating([10]), 'third', [15]).sentinelFlag);
  assert.equal(warning(pair, null, 60, limits), '');
  assert.equal(warning(third, null, 60, limits), 'critical');
  const m = measure([{seconds:5, result:[pair,third]}], 2, 100, 60, limits);
  assert.deepEqual([m.thirdGap,m.disputed,m.thirds,m.warn], [5,1,1,1]);
  const check = (original, points) => compareGraded(original, single, points, false, 60, limits);
  assert.equal(check(47, [16,16,15]).status, '相差不超过 5 分');
  assert.equal(check(48, [16,16,16]).status, '相差超过 5 分，请老师核实');
  assert.equal(check(46, [18,14,14]).status, '同一步相差至少 4 分，请老师核实');
  const mixedSingle = {...single, a:rating([8,14,20])};
  assert.equal(compareGraded(42, mixedSingle, [6,15,21], false, 60, [10,20,30]).status, '同一步相差至少 2 分，请老师核实');
  assert.equal(warning(null, check(44, [16,14,14]), 60, limits), '');
  assert.match(report({max:60, question:'1', step:1, mergeMode:'single', rows:[]}), /历史单评[\s\S]*差异 ≤ 5 分/);

  // Fixed IDs from the pre-WO-10 policy builder, independent of current rule text.
  const dir = path.join(tmp, 'wo10', 'records'), file = path.resolve(dir, '../job.json');
  fs.mkdirSync(dir, {recursive:true});
  function draft(points, mergeMode = 'balanced') {
    const criteria = points.map((points,i)=>({key:String(i),points,rule:'依据'}));
    fs.writeFileSync(file, JSON.stringify({source:'local',exam:'测试',question:'1',maxScore:points.reduce((a,b)=>a+b),prompt:'题干',answer:'答案',criteria}));
    return policy.draft(dir, {scope:policy.hash('scope'), binding:policy.hash('binding'), jobHash:policy.identity(policy.load(file)), mergeMode});
  }
  assert.equal(draft([5,5,5]).id, '61cc3242e844e7a0d269c7b4e010ff0aa4f2e46bd33b1f7ef3da3c2f5ebc0233');
  assert.equal(draft([10,10,5], 'high').id, '873ac552902dcbc12f11631c2d5cbced20b93ee801b8f153298afcb6aa3719ed');
  assert.equal(draft([5,5,5], {merge:'weighted',highShare:70,rounding:'down',thirdPair:'same'}).id,
    '4d4998344639950aaa3447817ecd9bb63bbc192e99c04e70bc6917431d7971f7');
  const current = draft(limits);
  assert.match(current.rules, /≤ 2 分取高分.*> 5 分三评.*单分项差 ≥ 4/);
  assert.throws(()=>draft(limits,'single'),/双评/);
  fs.writeFileSync(current.receipt, JSON.stringify(current));
  assert.equal(draft(limits).id, current.id);
  const legacy = 'db532ba25e818ed04963c44f57b1810b65b90f63eb3d734e21fc068a3c954ab4';
  fs.writeFileSync(current.receipt, JSON.stringify({maxScore:60, id:legacy, mergeMode:'balanced'}));
  assert.equal(draft(limits).id,current.id);
  const fileName=path.join(dir,current.scope+'.json');
  const record={binding:current.binding,policy:legacy,state:'已核对'};
  fs.writeFileSync(fileName,JSON.stringify([record]));
  assert.equal(draft(limits).id,current.id);
  fs.writeFileSync(path.join(dir,legacy+'-confirmed.json'),JSON.stringify({...current,id:legacy,adaptive:undefined}));
  const old = draft(limits);
  assert.equal(old.id, legacy);
  for(const patch of [{binding:policy.hash('other')},{state:'试评'},{policy:current.id,revisions:[record]}]){
    fs.writeFileSync(fileName,JSON.stringify([{...record,...patch}]));
    assert.equal(draft(limits).id,current.id);
  }
  assert.equal((await run([16,16,15], old)).thirdReason, 'totGap');
};
