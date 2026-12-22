#!/usr/bin/env node
'use strict';
// Zero-dependency automated unit test suite for both engine/* and orchestrator/*.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const policyMod = require(path.join(root, 'engine/policy.cjs'));
const gradingMod = require(path.join(root, 'engine/grading.cjs'));
const bridgeMod = require(path.join(root, 'engine/bridge.cjs'));
const auditMod = require(path.join(root, 'engine/audit.cjs'));
const browserMod = require(path.join(root, 'engine/browser.cjs'));

const cfgMod = require(path.join(root, 'orchestrator/config.cjs'));
const synMod = require(path.join(root, 'orchestrator/synthetic.cjs'));
const pvMod = require(path.join(root, 'orchestrator/prompt-and-validate.cjs'));
const cliMod = require(path.join(root, 'orchestrator/cli-runner.cjs'));

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function runAll() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grade-exams-test-'));
  try {
    // 1. policy.draft: binds model/effort, BOM compatibility, half-step wording
    const jobDir = path.join(tmp, 'job');
    const recDir = path.join(jobDir, 'records');
    fs.mkdirSync(recDir, { recursive: true });
    const jobFile = path.join(jobDir, 'job.json');
    fs.writeFileSync(
      jobFile,
      '\uFEFF' +
        JSON.stringify({
          source: 'istudyway',
          exam: 'Sample Exam',
          block: 'Q18',
          question: '18',
          maxScore: 17,
          step: 0.5,
          prompt: '给定椭圆方程并证明定值结论',
          answer: '标准解答与等价解法说明',
          criteria: [
            { key: '第1问', points: 5, rule: '求方程' },
            { key: '第2问', points: 12, rule: '证明定值' },
          ],
          notes: '严口径',
        })
    );
    const loaded = policyMod.load(jobFile);
    const baseInfo = {
      scope: policyMod.hash('scope-1'),
      binding: policyMod.hash('binding-1'),
      jobHash: policyMod.identity(loaded),
      scoring: { model: 'DeepSeek V4.1 Flash', effort: 'max' },
      mergeMode: 'balanced',
      sentinelMode: 'third',
      auditRate: 0.25,
    };
    const d1 = policyMod.draft(recDir, baseInfo);
    const d2 = policyMod.draft(recDir, { ...baseInfo, scoring: { model: 'DeepSeek V4.1 Flash', effort: 'high' } });
    const d3 = policyMod.draft(recDir, { ...baseInfo, scoring: { model: 'GLM 5.3 Flash', effort: 'max' } });
    assert.notEqual(d1.id, d2.id);
    assert.notEqual(d1.id, d3.id);
    assert.match(d1.rules, /1 < 分差 ≤ 2 取均值/);
    console.log('PASS [engine/policy]: id binding, UTF-8 BOM & balanced rules');

    for (const mergeMode of ['balanced', {merge:'weighted',highShare:70,rounding:'down',thirdPair:'same'}]) {
      const config={...baseInfo, mergeMode, scoring:{...baseInfo.scoring,engine:'doubao'}};
      const backup={...config,scoring:{...config.scoring,engine:'codebuddy'}};
      const old=policyMod.draft(recDir,config), current=policyMod.draft(recDir,backup);
      const {scope,binding,scoring:{model,effort,engine}}=config;
      const fields={scope,binding,job:loaded,rules:old.rules,model,effort};
      const extra=typeof mergeMode==='object'?{mergeMode:old.mergeMode}:{};
      assert.equal(old.id,policyMod.identity({...fields,engine,...extra}));
      assert.equal(current.rubricId,policyMod.identity({...fields,...extra}));
      assert.notEqual(old.id,current.id);
      const same=p=>policyMod.sameRubric(recDir,old.id,p);
      assert.ok(same(old));
      assert.ok(!same(current));
      const file=path.join(recDir,old.id+'-confirmed.json');
      const legacy={...old,receipt:undefined,file:undefined,rubricId:undefined};
      fs.writeFileSync(file,JSON.stringify(legacy));
      assert.ok(same(current));
      for(const change of [{scope:policyMod.hash('new')},{binding:policyMod.hash('new')},{mergeMode:'high'},
        {sentinelMode:'flag'},{scoring:{...backup.scoring,effort:'high'}},{scoring:{...backup.scoring,model:'GLM 5.4'}}])
        assert.ok(!same(policyMod.draft(recDir,{...backup,...change})));
      const modified=structuredClone(loaded);
      modified.criteria[0].rule+='（新要求）';
      fs.writeFileSync(jobFile,JSON.stringify(modified));
      assert.ok(!same(policyMod.draft(recDir,{...backup,jobHash:policyMod.identity(modified)})));
      fs.writeFileSync(jobFile,JSON.stringify(loaded));
      fs.writeFileSync(file,JSON.stringify({...legacy,rules:'changed',rubricId:current.rubricId}));
      assert.ok(!same(current));
      fs.writeFileSync(file,'{');
      assert.ok(!same(current));
      fs.unlinkSync(file);
    }
    console.log('PASS [engine/policy]: legacy receipts, engine handoff and strict rubric checks');

    // 2. grading.merge: half-step, balanced/high, equidistant third-rater rejection
    assert.equal(gradingMod.merge(2, 3.5, undefined, 0.5, 'balanced'), 3);
    assert.equal(gradingMod.merge(2, 3, undefined, 0.5, 'balanced'), 3);
    assert.equal(gradingMod.merge(2, 4, undefined, 1, 'balanced'), 3);
    assert.equal(gradingMod.merge(2, 4, undefined, 1, 'high'), 4);
    assert.equal(gradingMod.merge(5, 5, 5, 1, 'force_third'), 5);
    assert.equal(gradingMod.merge(2, 5, 4, 1, 'force_third'), 5);
    assert.throws(() => gradingMod.merge(2, 4, 3, 1, 'force_third'), /间隔相同/);
    assert.throws(() => gradingMod.merge(2, 5, undefined, 1, 'balanced'), /缺少三评/);
    console.log('PASS [engine/grading]: merge half-step & equidistant guard');

    // 3. grading.partitionRows: even tail distribution across concurrent pairs
    const mkRows = n => Array.from({ length: n }, (_, i) => ({ id: String(i + 1).padStart(2, '0') }));
    assert.deepEqual(gradingMod.partitionRows(mkRows(7), 3, 4).map(g => g.length), [2, 2, 2, 1]);
    assert.deepEqual(gradingMod.partitionRows(mkRows(12), 3, 4).map(g => g.length), [3, 3, 3, 3]);
    assert.deepEqual(gradingMod.partitionRows(mkRows(5), 3, 4).map(g => g.length), [2, 1, 1, 1]);
    assert.deepEqual(gradingMod.partitionRows(mkRows(2), 3, 4).map(g => g.length), [1, 1]);
    console.log('PASS [engine/grading]: partitionRows even tail split');

    // 4. bridge.record O(N) dedup + structured error reply
    const modelFile = path.join(tmp, 'models.jsonl');
    bridgeMod.record(modelFile, { session: 's-1', engine: 'codebuddy-cli', model: 'M', effort: 'max' }, { role: 'A' });
    assert.throws(() => bridgeMod.record(modelFile, { session: 's-1', engine: 'codebuddy-cli', model: 'M', effort: 'max' }, { role: 'B' }), /重复使用/);
    bridgeMod.record(modelFile, { session: 's-2', engine: 'codebuddy-cli', model: 'M', effort: 'max' }, { role: 'B' });
    assert.equal(fs.readFileSync(modelFile, 'utf8').trim().split('\n').length, 2);

    const exDir = path.join(tmp, 'packet-err');
    fs.mkdirSync(exDir, { recursive: true });
    const reqP = bridgeMod.request(
      { mode: 'exchange', model: 'M', effort: 'max' },
      exDir,
      AbortSignal.timeout(5000),
      { operation: 'score', role: 'A', model: 'M', effort: 'max', images: [], prompt: 'test' }
    );
    await sleep(60);
    const reqObj = JSON.parse(fs.readFileSync(path.join(exDir, 'request.json'), 'utf8'));
    fs.writeFileSync(
      path.join(exDir, 'result.json'),
      JSON.stringify({ ticket: reqObj.ticket, ok: false, error: 'rate limited 710022004', retryable: true, rateLimited: true })
    );
    let caught;
    try {
      await reqP;
    } catch (e) {
      caught = e;
    }
    assert.ok(caught && caught.retryable === true && caught.rateLimited === true);
    console.log('PASS [engine/bridge]: O(N) session dedup & structured error reply');

    // 5. audit helpers & report sections
    const checkedSample = auditMod.choose([
      ...Array.from({length:18},(_,i)=>({id:String(i),score:0})),
      ...Array.from({length:6},(_,i)=>({id:'top'+i,score:14,thirdRated:i<2}))
    ],'fixed',15,0.25);
    assert.equal(checkedSample.sample.filter(r=>!r.score).length,18);
    assert.equal(checkedSample.sample.filter(r=>r.thirdRated).length,2);
    const rep = auditMod.representativeRater({
      score: 4,
      a: { total: 2, points: [2, 0], note: 'A' },
      b: { total: 5, points: [3, 2], note: 'B' },
      c: { total: 10, points: [5, 5], note: 'C' },
    });
    assert.equal(rep.note, 'B');
    const cmp1 = auditMod.compareGraded(
      7,
      { score: 7, needThird: false, hold: false, a: { total: 7, points: [5, 2], note: '一致' }, b: { total: 7, points: [5, 2], note: '一致' } },
      [5, 2],
      true
    );
    assert.match(cmp1.status, /同一步给分差距较大/);
    const cmp2 = auditMod.compareGraded(
      0,
      { score: 1, needThird: false, hold: false, a: { total: 1, points: [1, 0], note: '有步骤' }, b: { total: 1, points: [1, 0], note: '有步骤' } },
      [0, 0],
      false
    );
    assert.match(cmp2.status, /原来是 0 分，抽查有分/);
    const md = auditMod.report({
      question: '第18题',
      max: 17,
      totalPool: 10,
      mergeMode: 'balanced',
      auditBatch: 12,
      chunkSize: 3,
      counts: [{ name: '零分', rate: 1, total: 1, target: 1, selected: 1 }],
      batches: [{ batchNo: 1, count: 2, chunkSize: 1, seconds: 10, within165s: true, thirdCount: 0, sentinelCount: 0, holdCount: 0, flaggedCount: 1 }],
      rows: [
        { id: 'aaaaaaaaaaaa', label: '#1', score: 0, ...cmp2 },
        { id: 'bbbbbbbbbbbb', label: '#2', score: 5, status: '未开始' },
        { id: 'cccccccccccc', label: '#3', score: 10, status: '一致', gap: 0, teacher: { score: 9 } },
      ],
    });
    assert.match(md, /## 需教师人工审核.*（1 份）/);
    assert.match(md, /## 教师裁定记录（1 份）/);
    assert.match(md, /## 待评或中断记录（1 份）/);
    console.log('PASS [engine/audit]: representativeRater, compareGraded & report grouping');

    // 6. browser Chromium UA regex
    assert.ok(browserMod.CHROMIUM_UA.test('Chrome/134.0'));
    assert.ok(browserMod.CHROMIUM_UA.test('Edg/134.0'));
    assert.ok(browserMod.CHROMIUM_UA.test('Brave/134.0'));
    console.log('PASS [engine/browser]: cross-Chromium UA matching');

    // 7. screenAndGrade: sentinel third, incremental cache, cache hit, slowRetry vs hard error
    const limits = [5, 5];
    const rows = [
      { id: '01', imgKey: 'k1', png: 'data:image/png;base64,abc' },
      { id: '02', imgKey: 'k2', png: 'data:image/png;base64,def' },
    ];
    let cacheUpdates = 0;
    const evalCache = new Map();
    const okAgent = async (role, batch) => ({
      papers: batch.map(r => {
        const isP1 = r.png.endsWith('abc');
        return {
          id: r.id,
          status: 'OK',
          points: role === 'A' && isP1 ? [5, 0] : role === 'B' && isP1 ? [2, 3] : role === 'C' ? [3, 3] : [4, 4],
          total: role === 'C' ? 6 : isP1 ? 5 : 8,
          note: role + '具体作答证据充分',
        };
      }),
    });
    const res1 = await gradingMod.screenAndGrade(rows, okAgent, () => {}, limits, 1, false, {
      chunkSize: 1,
      batchCap: 12,
      mergeMode: 'balanced',
      sentinelMode: 'third',
      evalCache,
      onCacheUpdate: () => { cacheUpdates++; },
    });
    assert.equal(res1[0].needThird, true);
    assert.equal(res1[0].thirdReason, 'sentinel');
    assert.equal(cacheUpdates, 2);

    let called = 0;
    const res2 = await gradingMod.screenAndGrade(
      rows,
      async () => { called++; throw Error('should not invoke'); },
      () => {},
      limits,
      1,
      false,
      { chunkSize: 1, batchCap: 12, mergeMode: 'balanced', sentinelMode: 'third', evalCache }
    );
    assert.equal(called, 0);
    assert.equal(res2[0].score, res1[0].score);

    const slowCalls = [];
    const flakyAgent = async (role, batch) => {
      if (batch.some(r => r.png.endsWith('def'))) throw Object.assign(Error('模型超时'), { retryable: true });
      return { papers: batch.map(r => ({ id: r.id, status: 'OK', points: [4, 4], total: 8, note: '快审依据充分' })) };
    };
    const slowAgent = async (role, batch) => {
      slowCalls.push({ role, len: batch.length });
      return { papers: batch.map(r => ({ id: r.id, status: 'OK', points: [3, 3], total: 6, note: '慢审依据充分' })) };
    };
    const res3 = await gradingMod.screenAndGrade(rows, flakyAgent, () => {}, limits, 1, false, {
      chunkSize: 1,
      batchCap: 12,
      mergeMode: 'balanced',
      sentinelMode: 'third',
      slowRetryOnTimeout: true,
      slowAgent,
    });
    assert.equal(res3[0].score, 8);
    assert.equal(res3[1].score, 6);
    assert.ok(slowCalls.length === 2 && slowCalls.every(x => x.len === 1));

    let slowHardCalls = 0;
    await assert.rejects(
      () =>
        gradingMod.screenAndGrade(
          rows,
          async () => { throw Object.assign(Error('model/effort mismatch'), { retryable: false }); },
          () => {},
          limits,
          1,
          false,
          { chunkSize: 1, batchCap: 12, slowRetryOnTimeout: true, slowAgent: async () => { slowHardCalls++; return { papers: [] }; } }
        ),
      /model\/effort mismatch/
    );
    assert.equal(slowHardCalls, 0);
    console.log('PASS [engine/grading]: screenAndGrade, incremental evalCache & slowMode');

    // 8. orchestrator/config: preset model map & explicit --model-cli-id enforcement
    assert.equal(cfgMod.resolveModelCliId('doubao', 'DeepSeek V4.1 Flash'), 'person-deepseek-v4-1-flash-261017');
    assert.equal(cfgMod.resolveModelCliId('doubao', 'GLM 5.3 Flash'), 'person-glm-5-3-flash-261111');
    assert.equal(cfgMod.resolveModelCliId('doubao', 'DeepSeek V4 Pro'), 'person-deepseek-v4-pro-ga-260813');
    assert.equal(cfgMod.resolveModelCliId('codebuddy', 'DeepSeek V4.1 Flash'), 'deepseek-v4.1-flash');
    assert.equal(cfgMod.resolveModelCliId('codebuddy', 'GLM 5.3 FlashX'), 'glm-5.3-flashx');
    assert.equal(cfgMod.resolveModelCliId('codebuddy', 'Hy4'), 'hy4std');
    assert.equal(cfgMod.resolveModelCliId('codebuddy', 'CustomModel', 'custom-id'), 'custom-id');
    assert.equal(cfgMod.resolveModelCliId('codebuddy', 'DeepSeek V4 Pro'), 'deepseek-v4-pro');
    assert.throws(() => cfgMod.resolveModelCliId('codebuddy', 'CustomModel'), /--model-cli-id/);
    assert.ok(cfgMod.resolveNodeBin(root));
    console.log('PASS [orchestrator/config]: preset model maps & unmapped rejection');

    // 9. orchestrator/synthetic: valid PNG signature & size
    const pngPath = path.join(tmp, 'syn-739.png');
    synMod.makeSyntheticPng(pngPath, '739');
    const pngBytes = fs.readFileSync(pngPath);
    assert.ok(pngBytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && pngBytes.length > 250);
    console.log('PASS [orchestrator/synthetic]: pure-Node PNG generation');

    // 10. orchestrator/prompt-and-validate: strict numeric validation & multipage files
    const valJob = { question: '18', step: 1, criteria: [{ key: 'q1', points: 5 }, { key: 'q2', points: 5 }] };
    const valReq = { images: [{ id: '01', file: '01_p1.png', files: ['01_p1.png', '01_p2.png'] }] };
    assert.deepEqual(pvMod.collectExpectedFiles(valReq), ['01_p1.png', '01_p2.png']);
    assert.equal(pvMod.validatePayload('score', { papers: [{ id: '01', status: 'OK', points: [true, 0], total: 1, note: '类型错误测试' }] }, valReq, valJob)[0], false);
    assert.equal(pvMod.validatePayload('score', { papers: [{ id: '01', status: 'HOLD', points: [0, 0], total: false, note: '占位错误测试' }] }, valReq, valJob)[0], false);
    assert.equal(pvMod.validatePayload('score', { papers: [{ id: '01', status: 'OK', points: [5, 3], total: 8, note: '推导完整第二问扣两分' }] }, valReq, valJob)[0], true);
    assert.equal(pvMod.validatePayload('score', { papers: [{ id: '01', status: 'HOLD', points: [0, 0], total: 0, note: '缺图无法辨认' }] }, valReq, valJob)[0], true);
    assert.deepEqual(pvMod.extractJsonObject('思考...\n```json\n{"digits":"739"}\n```'), { digits: '739' });
    console.log('PASS [orchestrator/prompt-and-validate]: JSON extraction, multipage & type safety');

    // 11. orchestrator/cli-runner: precise rate-limit detection & priority concurrency pool
    assert.equal(cliMod.isRateLimited({ rc: 0, text: '答案是 1429 和 429', errors: [], stderr: '' }), false);
    assert.equal(cliMod.isRateLimited({ rc: 1, text: '', errors: ['code 710022004 capacity_exceeded'], stderr: '' }), true);
    assert.equal(cliMod.isRateLimited({ rc: 1, text: '', errors: [], stderr: 'HTTP 429 Too Many Requests' }), true);

    cliMod.configureConcurrency(1);
    const ac = new AbortController();
    assert.equal(await cliMod.acquireSlot(cliMod.PRIO_PRIMARY, Date.now() + 5000, ac.signal, tmp, false), true);
    assert.equal(await cliMod.acquireSlot(cliMod.PRIO_HEDGE, Date.now() + 5000, ac.signal, tmp, true), false);

    const order = [];
    const pWait1 = (async () => {
      if (await cliMod.acquireSlot(cliMod.PRIO_PRIMARY, Date.now() + 5000, ac.signal, tmp, false)) {
        order.push('primary');
        cliMod.releaseSlot();
      }
    })();
    const pWait2 = (async () => {
      if (await cliMod.acquireSlot(cliMod.PRIO_THIRD, Date.now() + 5000, ac.signal, tmp, false)) {
        order.push('third');
        cliMod.releaseSlot();
      }
    })();
    await sleep(30);
    cliMod.releaseSlot();
    await Promise.all([pWait1, pWait2]);
    assert.deepEqual(order, ['third', 'primary']);
    console.log('PASS [orchestrator/cli-runner]: rate-limit precision & priority pool (C > A/B > idle hedge)');

    // 12. Keep the primary pending until the hedge starts, even for a 429.
    const realLane = cliMod.runCliLane;
    let lane;
    cliMod.runCliLane = (...args) => lane(...args);
    const { handleExchangePacket } = require('../orchestrator/session.cjs');
    cliMod.runCliLane = realLane;
    delete require.cache[require.resolve('../orchestrator/session.cjs')];
    async function packet(primary, hedge, role = 'A', budget = 164, extra = {}) {
      const dir = fs.mkdtempSync(path.join(tmp, 'packet-'));
      const file = path.join(dir, 'request.json');
      let now = Date.now();
      fs.writeFileSync(file, JSON.stringify({
        operation: 'score', role, ...baseInfo.scoring, images: [{ id: '01', file: '01.png' }],
        deadlineMs: now + budget * 1000, ...extra,
      }));
      let finishPrimary, hedgeTimeout, primaryTimeout, delay;
      lane = (...args) => {
        if (args[7].endsWith('_primary')) return new Promise(resolve => { primaryTimeout=args[6];finishPrimary = resolve; });
        hedgeTimeout = args[6];
        finishPrimary(primary);
        return hedge;
      };
      // Advance only the dispatcher's hedge delay, without waiting 30 or 60 seconds.
      const realNow = Date.now, realTimer = global.setTimeout;
      try {
        Date.now = () => now;
        global.setTimeout = (resolve, ms) => { delay=ms;now += ms; resolve();if(budget-ms/1000<18)finishPrimary(primary); };
        await handleExchangePacket(file, loaded, 'codebuddy', baseInfo.scoring.model, 'deepseek-v4.1-flash', 'max', null, 60);
      } finally {
        Date.now = realNow;
        global.setTimeout = realTimer;
      }
      const reply = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
      assert.equal(reply.ok, false);
      return { ...reply, hedgeTimeout, primaryTimeout, delay };
    }
    const invalid = { rc: 0, sessionId: 'primary', missing: [], text: '{broken' };
    const timeout = { rc: -1, timedOut: true, errors: ['timeout'] };
    const hard = { rc: 1, errors: ['invalid configuration'] };
    const essay={batchSize:1,images:[{id:'01',file:'1.png',files:['1.png','2.png','3.png']}]};
    for(const role of ['A','B','C']){
      const one=await packet(timeout,timeout,role,345,essay);
      assert.equal(one.primaryTimeout,role==='C'?185:235);
      assert.equal(one.delay,75000);
    }
    const tight=await packet(timeout,timeout,'A',90,essay);
    assert.equal(tight.primaryTimeout,88);
    assert.equal(tight.delay,75000);
    assert.equal(tight.hedgeTimeout,undefined);
    const group=await packet(timeout,timeout,'A',165,{batchSize:3,images:['01','02','03'].map(id=>({id,file:id+'.png'}))});
    assert.equal(group.primaryTimeout,140);
    assert.equal(group.delay,60000);
    const mixed = await packet(invalid, timeout);
    assert.equal(mixed.timedOut, true);
    assert.equal(mixed.rateLimited, false);
    assert.equal(mixed.hedgeTimeout, 164 - 60 - 2);
    const both = await packet(timeout, timeout, 'A', 200);
    assert.equal(both.timedOut, true);
    assert.equal(both.hedgeTimeout, 120);
    const third = await packet(timeout, { ...invalid, text: '{"papers":[]}' }, 'C');
    assert.equal(third.timedOut, true);
    assert.equal(third.hedgeTimeout, 50);
    const limited = await packet({ rc: 1, rateLimited: true, errors: ['429'] }, timeout);
    assert.equal(limited.rateLimited, true);
    assert.equal(limited.timedOut, false);
    assert.equal((await packet(hard, timeout)).timedOut, false);
    assert.equal((await packet(hard, hard)).timedOut, false);
    assert.equal((await packet(invalid, invalid)).timedOut, false);
    // Fast-forward any scheduled hedge timer. Reviews must wait for the
    // running primary, even after a nominal 90/130 s slow-lane threshold.
    for (const [phase,role,slowMode,expected] of [['audit','A',false,280],['revision','C',false,180],['formal','B',true,280]]) {
      const dir = fs.mkdtempSync(path.join(tmp, 'packet-'));
      const file = path.join(dir, 'request.json');
      fs.writeFileSync(file, JSON.stringify({ operation:'score', phase, role, slowMode, ...baseInfo.scoring,
        images:[{id:'01',file:'01.png'}] }));
      const lanes = [];
      lane = async (...args) => {
        lanes.push(args[6]);
        await new Promise(resolve => setImmediate(resolve));
        return {rc:0,sessionId:'offline',missing:[],structured:{papers:[{
          id:'01',status:'OK',points:[1,1],total:2,note:'离线样卷测试',
        }]}};
      };
      const realTimer = global.setTimeout;
      try {
        global.setTimeout = resolve => resolve();
        await handleExchangePacket(file, loaded, 'codebuddy', baseInfo.scoring.model, 'fake', 'max', null, 60);
      } finally { global.setTimeout = realTimer; }
      assert.deepEqual(lanes, [expected]);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'))).papers[0].total,2);
    }
    console.log('PASS [orchestrator/session]: mixed lane failures, remaining hedge budget and slow primary timeouts');

    // 13. commander.cjs CLI argument validation
    const cmdCjs = path.join(root, 'commander.cjs');
    for (const badArgs of [
      ['--mode', 'browser', '--max-concurrency', '0'],
      ['--mode', 'browser', '--batch-size', '31'],
      ['--mode', 'browser', '--hedge-after', '0'],
      ['--mode', 'browser', '--chunk-size', '5'],
      ['--mode', 'probe-concurrency', '--engine', 'codebuddy', '--levels', '0,8'],
      ['--mode', 'probe-concurrency', '--engine', 'codebuddy', '--levels', 'abc,8'],
    ]) {
      const r = spawnSync(process.execPath, [cmdCjs, ...badArgs], { encoding: 'utf8' });
      assert.notEqual(r.status, 0, `Expected non-zero for ${badArgs.join(' ')}`);
    }
    const helpRes = spawnSync(process.execPath, [cmdCjs, '--help'], { encoding: 'utf8' });
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /Pure Node\.js/);
    console.log('PASS [commander.cjs]: CLI argument bounds & help');

    {
      const {meter,serviceFailure,sum}=require('../orchestrator/usage.cjs');
      const m=meter();
      const stage={source:'model',id:'model:m',credits:1,usage:{input_tokens:10,output_tokens:2}};
      const event=(turn,extra={})=>m.observe({type:'system',subtype:'usage_update',session_id:'s',...extra,
        _meta:{'codebuddy.ai/turnUsage':{requestId:'r',...turn},...extra._meta}});
      event({kind:'stage',stage});
      event({kind:'stage',stage:{...stage,credits:2},delta:{credits:1}});
      event({kind:'stage',stage:{source:'tool',id:'generation-tool:image',credits:3}});
      assert.equal(m.read().credits,5);assert.equal(m.read().modelCalls,1);
      const final={kind:'snapshot',total:{credits:4.5,creditStatus:'known'},stages:[stage,{...stage,id:'model:n'}]};
      event(final);event(final,{type:'result',usage:{input_tokens:10,output_tokens:5,cache_read_input_tokens:2,cache_creation_input_tokens:3},
        _meta:{'codebuddy.ai/sessionCost':{total:{modelCalls:2,credits:4.5,hasCredits:true}}}});
      event({kind:'stage',stage:{...stage,credits:9}});
      assert.deepEqual(m.read(),{starts:0,credits:4.5,creditStatus:'known',tokens:20,tokenStatus:'known',modelCalls:2});
      event({kind:'stage',stage,requestId:'second'});
      event({kind:'stage',stage},{session_id:'s2'});
      assert.equal(m.read().credits,6.5);
      assert.equal(m.read().modelCalls,4);
      const unknown=meter();
      unknown.observe({type:'result',_meta:{'codebuddy.ai/sessionCost':{total:{credits:0,hasCredits:false,modelCalls:1}}}});
      assert.equal(unknown.read().credits,null);
      assert.equal(unknown.read().creditStatus,'unknown');
      const fallback=meter();
      fallback.observe({type:'result',_meta:{'codebuddy.ai/sessionCost':{total:{credits:0.75,hasCredits:true,modelCalls:1,usage:{inputTokens:25,outputTokens:3,cacheReadTokens:6,cacheWriteTokens:7}}}}});
      assert.equal(fallback.read().tokens,41);assert.equal(fallback.read().credits,.75);
      assert.equal(sum([unknown.read(),fallback.read()]).creditStatus,'partial');
      for(const quality of ['partial','unknown','known']){
        const t=meter();
        t.observe({type:'result',_meta:{'codebuddy.ai/turnUsage':{kind:'snapshot',total:{creditStatus:quality,credits:quality==='partial'?2:0}},
          'codebuddy.ai/sessionCost':{total:{hasCredits:true,credits:0}}}});
        assert.equal(t.read().creditStatus,quality);
        assert.equal(t.read().credits,quality==='partial'?2:quality==='unknown'?null:0);
      }
      for(const r of [{errors_info:[{status:429}]},{errors_info:{error:{code:6004}}},{code:'6004'},{errors:['业务码 6004']},{stderr:'HTTP 429'}]){
        assert.equal(cliMod.isRateLimited(r),true);
        assert.equal(serviceFailure(r).reason,'rateLimited');
      }
      assert.equal(cliMod.isRateLimited({rc:0,text:'6004',result:'429'}),false);
      const denied=serviceFailure({errors_info:[{code:6004,quota:{remaining:0,resetAt:1800000000}}]});
      assert.equal(denied.reason,'quotaExhausted');assert.equal(denied.quota,0);
      assert.equal(denied.resetAt,new Date(1800000000000).toISOString());
      assert.equal(serviceFailure({errors_info:[{status:401}]}).reason,'authFailed');
      assert.equal(serviceFailure({errors_info:[{status:429,message:'积分不足'}]}).reason,'quotaExhausted');
      for(const reason of ['authFailed','quotaExhausted','rateLimited']){
        const reply=await packet({rc:1,reason,rateLimited:reason!=='authFailed'},timeout);
        assert.equal(reply.reason,reason);assert.equal(reply.retryable,false);assert.equal(reply.timedOut,false);
      }
      console.log('PASS [WO-08] stream usage, deduplication, partial credits, service failure routing');
    }
    await require('./wo06.cjs')(tmp);
    {
      // WO-07. The original plan and model evidence are immutable. Only confirmed
      // decisions affect a grade, including in a workspace with legacy audit rows.
      const {effectiveScore,effectiveTeacher,ledger,keyOf,save}=require('../engine/records.cjs');
      const {teacher}=require('../engine/post-actions.cjs');
      const {phrase}=require('../engine/review.js');
      const oldRow={teacher:{score:0}};
      assert.equal(effectiveScore({score:8}),8);
      assert.equal(effectiveScore({score:8},oldRow),0);
      assert.equal(effectiveScore({score:8},{teacher:{score:7,pending:true}}),8);
      const plan={score:8,teacher:{score:5,pending:true,old:0}};
      assert.equal(effectiveTeacher(plan,oldRow),plan.teacher);
      assert.equal(effectiveScore(plan,oldRow),0);
      plan.teacher.pending=false;
      assert.equal(effectiveScore(plan,oldRow),5);
      const {scope,binding,jobHash}=baseInfo;
      const base=path.join(recDir,scope);
      save(base+'-approval.json',{id:d1.id});
      fs.mkdirSync(base+'-originals');
      const pages=['first page','second page'].map(txt=>{
        const sha=policyMod.hash(txt);
        fs.writeFileSync(path.join(base+'-originals',sha+'.jpg'),txt);
        return {sha,ext:'.jpg'};
      });
      const marks=[{id:'a',score:8},{id:'b',score:5},{id:'external',score:4}];
      const original={state:'已核对',binding,jobHash,policy:d1.id,
        plan:marks.slice(0,2).map(m=>({...m,...pages[0],pages})),result:[{score:8},{score:5}]};
      save(base+'.json',[original]);
      const read=()=>ledger(recDir,scope).records[0];
      let writes=0,mode='',total=3;
      async function page(op,args){
        if(op==='history')return {...baseInfo,marks:structuredClone(marks),count:marks.length,total,step:.5,maxScore:17,checksum:keyOf(marks)};
        const mark=marks.find(m=>m.id===args.id);
        assert.deepEqual(args.shas,pages.map(x=>x.sha));
        assert.equal(args.old,mark.score);
        if(op==='inspect')return {index:1,score:mark.score};
        assert.equal(op,'correct');
        const t=read().plan.find(p=>p.id===args.id).teacher;
        assert.ok(t.pending);
        assert.equal(t.old,mark.score);
        if(mode==='notSent')throw Object.assign(Error('not sent'),{notSent:true});
        writes++;
        mark.score=args.score;
        if(mode==='lost'){marks[2].score=5;throw Error('lost');}
        if(mode==='unclear')throw Error('lost');
      }
      const change=(old,score,paperId='a')=>teacher({page,dir:recDir,log:()=>{},paperId,score,phrase:phrase(old,score)});
      total=4;await assert.rejects(teacher({page,dir:recDir}),/已完成/);
      await assert.rejects(change(8,8.25),/步长/);
      await assert.rejects(change(7,9),/确认短语/);
      await assert.rejects(change(4,9,'external'),/平台人工/);
      marks[1].score=7;await assert.rejects(change(8,9),/查回成绩不匹配/);marks[1].score=5;
      save(base+'.json',[original,{state:'已发起待核',plan:[]}]);
      await assert.rejects(change(8,9),/未核清/);
      save(base+'.json',[original]);
      const lastPage=path.join(base+'-originals',pages[1].sha+'.jpg');
      fs.unlinkSync(lastPage);
      await assert.rejects(change(8,9),/平台人工处理/);
      fs.writeFileSync(lastPage,'tampered');
      await assert.rejects(change(8,9),/校验失败/);
      fs.writeFileSync(lastPage,'second page');
      assert.equal(writes,0);
      mode='notSent';await assert.rejects(change(8,9),/not sent/);
      assert.deepEqual(read(),original);
      mode='unclear';await change(8,0);
      assert.equal(read().plan[0].teacher.pending,false);
      assert.ok(!fs.existsSync(base+'-audit.json'));
      const before=read();
      mode='notSent';await assert.rejects(change(0,5),/not sent/);
      assert.deepEqual(read(),before);
      mode='lost';await assert.rejects(change(0,5.5),/禁止重交/);
      assert.equal(effectiveScore(read().plan[0]),0);
      await assert.rejects(change(0,9),/禁止重交/);
      assert.equal(writes,2);
      marks[2].score=4;
      const recovered=await change(0,9);
      assert.ok(recovered.recovered);
      assert.equal(writes,2);
      total=3;
      const final=read();
      assert.equal(effectiveScore(final.plan[0]),5.5);
      assert.equal(final.plan[0].teacher.history[0].score,0);
      assert.equal(final.plan[0].teacher.source,'direct');
      delete final.plan[0].teacher;
      assert.deepEqual(final,original);
      const legacyAudit={policy:d1.id,rows:[{label:'曾核定',id:'b',score:5,status:'请核实',teacher:{score:6,at:'2025-02-03',pending:false}}]};
      marks[1].score=6;
      save(base+'-audit.json',legacyAudit);
      mode='';await change(6,7,'b');
      const inherited=read().plan[1].teacher;
      assert.deepEqual(inherited.history,[{old:5,source:'audit',...legacyAudit.rows[0].teacher}]);
      assert.equal(inherited.old,6);
      assert.deepEqual(JSON.parse(fs.readFileSync(base+'-audit.json')),legacyAudit);
      assert.match(fs.readFileSync(base+'-抽查.md','utf8'),/老师定分 7 分/);
      console.log('PASS [WO-07] effective grades, re-adjudication, rollback, full verification and legacy evidence');
    }
    {
      const {monitorSite}=require('../desktop/test/fixture.cjs');
      const progress='/testpaper-customer-3.0/tpMarkingMonitor/findMarkingProgressList';
      const average='/testpaper-customer-3.0/tpMarkingMonitor/findTeacherAvgScoreByBlockAndType';
      const s=monitorSite(),read=async arg=>structuredClone(await s.call('peerStats',arg));
      const p=await read();
      assert.deepEqual(s.calls,[
        {url:progress,data:{tableSuffix:'_2026',fkPaperId:'paper',accordingFlag:1}},
        {url:average,data:{tableSuffix:'_2026',paperId:'paper',type:1,markingBlockAttrId:'attr'}}
      ]);
      assert.equal(p.currentIndex,2);
      assert.equal(p.blocks.length,3);
      assert.deepEqual(p.summaries[2],{completedCount:8,totalCount:40,percent:20,groupAvg:8,sampleCount:2,myAvg:5,delta:-3});
      assert.deepEqual(p.blocks[2].teachers.map(t=>[t.isMe,t.avgScore]),[[false,9],[true,5],[false,null],[false,3]]);
      assert.deepEqual(Object.keys(p.blocks[2]).sort(),'blockName nickName blockNum blockScore distributeWay type markingBlockAttrId completedCount totalCount teachers'.split(' ').sort());
      assert.deepEqual(Object.keys(p.blocks[2].teachers[0]).sort(),'teacherName completedCount totalCount avgScore isMe'.split(' ').sort());
      assert.doesNotMatch(JSON.stringify(p),/private|13900001111|1001|1002|teacherId|phone|account|employeeNo|email/i);
      assert.ok(p.blocks[0].teachers.every(t=>t.avgScore===null));
      const other={blockAttrId:'other-attr',markingType:2};
      assert.ok((await read({...other,markingType:1})).unavailable);
      assert.ok((await read({binding:'different'})).unavailable);
      assert.equal(s.calls.length,2);
      const one=await read(other);
      assert.deepEqual(s.calls.slice(2),[{url:average,data:{tableSuffix:'_2026',paperId:'paper',type:2,markingBlockAttrId:'other-attr'}}]);
      assert.deepEqual(one.blocks[0].teachers.map(t=>t.avgScore),[5,9]);
      assert.equal(one.summaries[0].groupAvg,23/3);
      assert.deepEqual(s.events,[]);
      s.data.averages=[{markingTeacherId:1001,avgScore:'0'},{markingTeacherId:1002,avgScore:null},{markingTeacherId:'other',avgScore:false}];
      const zero=(await read()).summaries[2];
      assert.deepEqual([zero.groupAvg,zero.myAvg,zero.delta,zero.sampleCount],[0,null,null,1]);
      s.data.averages=[{markingTeacherId:1001,avgScore:6.8},{markingTeacherId:1002,avgScore:8.4}];
      s.data.progress[1].typeList[1].teacherList[0].completedCount=1;
      assert.equal((await read()).summaries[2].delta,.8);
      const reloaded=monitorSite();
      assert.match((await reloaded.call('peerStats',other)).message,/先刷新/);
      assert.equal(reloaded.calls.length,0);
      reloaded.owner.tableSuffix=null;
      await reloaded.call('peerStats');
      assert.ok(reloaded.calls.every(req=>req.data.tableSuffix===''));
      reloaded.owner.fkMarkingTeacherId='another';
      assert.ok((await reloaded.call('peerStats',other)).unavailable);
      assert.equal(reloaded.calls.length,2);
      for(const bad of [{success:0,message:'private',data:[]},[],{list:[]},null]){
        s.data.averages=bad;
        const partial=await read();
        assert.ok(partial.message&&!partial.message.includes('private'));
        assert.equal(partial.summaries[2].groupAvg,null);
        assert.ok((await read(other)).unavailable);
        const denied=monitorSite();denied.data.progress=bad;
        const result=await denied.call('peerStats');
        assert.ok(result.unavailable);
        assert.doesNotMatch(JSON.stringify(result),/private/);
        assert.equal(denied.calls.length,1);
      }
      for(const [field,value] of [['markingBlockId','different'],['markingBlockAttrId','unrelated'],['type',2]]){
        const mismatch=monitorSite(),block=mismatch.data.progress[1];
        (field==='markingBlockId'?block:block.typeList[1])[field]=value;
        assert.ok((await mismatch.call('peerStats')).unavailable);
        assert.equal(mismatch.calls.length,1);
      }
      for(const path of [progress,average])for(const bad of ['http://www.istudyway.com.cn'+path,'https://example.org'+path,path+'?x',path+'#go',path+'/../saveRepeatResult']){
        const x=monitorSite();
        x.rdurl[path.split('/').pop()]=bad;
        assert.ok((await x.call('peerStats')).unavailable);
        assert.equal(x.calls.length,path===progress?0:1);
        assert.deepEqual(x.events,[]);
      }
      const x=monitorSite();
      x.location.protocol='http:';
      assert.ok((await x.call('peerStats')).unavailable);
      assert.equal(x.calls.length,0);
      console.log('PASS [WO-09] bound, read-only peer monitor, numeric joins, privacy, partial and denied statistics');
    }
    await require('./wo10.cjs')(tmp);
    console.log('PASS [WO-10] adaptive gaps, historical ratings, cache isolation and historical policies');
    await require('./wo11.cjs')(tmp);
    await require('./wo14.cjs')(tmp);
    await require('./wo15.cjs')(tmp);
    console.log('\nALL 26 TEST SUITES PASSED!');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

runAll().catch(e => {
  console.error(e);
  process.exit(1);
});
