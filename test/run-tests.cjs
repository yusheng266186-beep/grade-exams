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
    assert.throws(() => cfgMod.resolveModelCliId('codebuddy', 'DeepSeek V4 Pro'), /--model-cli-id/);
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

    // 12. commander.cjs CLI argument validation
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

    console.log('\nALL 12 TEST SUITES PASSED!');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

runAll().catch(e => {
  console.error(e);
  process.exit(1);
});
