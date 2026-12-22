'use strict';
// Universal Exam Grading Engine v3.0 — CLI Entry Point (modularized into ./engine/*.cjs).
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const rl = require('node:readline/promises');

const { resolveBrowser } = require('./engine/browser.cjs');
const attach = require('./engine/platform.cjs');
const localSource = require('./engine/local-source.cjs');
const { load, identity, confirm, approved, formalAuditRate } = require('./engine/policy.cjs');
const recordsMod = require('./engine/records.cjs');
const { detect, connect } = require('./engine/bridge.cjs');
const { modelAgent } = require('./engine/grading.cjs');
const { run } = require('./engine/runner.cjs');
const { revise, teacher } = require('./engine/post-actions.cjs');

const jobDir = path.resolve(process.argv[2] || '.');
const dir = path.join(jobDir, 'records');
const owner = crypto.randomUUID();

function acquireLock(dirOverride = dir) {
  return lockRecords(dirOverride);
}

function lockRecords(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, '.active');
  if (fs.existsSync(file)) {
    const pid = Number(fs.readFileSync(file, 'utf8'));
    let active = true;
    try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') active = false; }
    if (active) throw Error('本目录已有一个运行窗口，请使用原窗口。');
    fs.unlinkSync(file);
  }
  fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
  process.on('exit', () => {
    try { if (fs.readFileSync(file, 'utf8') === String(process.pid)) fs.unlinkSync(file); } catch {}
  });
}

function checkContinuity(meta) {
  const base = path.join(dir, meta.scope);
  const recs = fs.existsSync(base + '.json') ? JSON.parse(fs.readFileSync(base + '.json', 'utf8')) : [];
  const doneCnt = recs.filter(b => recordsMod.done(b) && b.binding === meta.binding).reduce((sum, b) => sum + b.plan.length, 0);
  const audited = fs.existsSync(base + '-audit.json');
  console.log('同任务本地已核对 ' + doneCnt + ' 份，抽查文件' + (audited ? '已存在' : '未发现') + '。');
  if (meta.count !== doneCnt) console.log('平台已阅与本地记录相差 ' + Math.abs(meta.count - doneCnt) + ' 份。若为续批，请确认使用原作业目录。');
}

function parseArgs(argv) {
  const current = argv.includes('--current');
  const split = argv.includes('--split');
  const limits = {}, flags = [], scoring = {};
  const opts = { trialCount:10, lanes:4, batch: 2, chunkSize: 1, mergeMode: 'balanced', sentinelMode: 'third', auditRate: 0.25, calibrateCount: 6 };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === '--current' || f === '--split') continue;
    if (['--model', '--effort', '--adapter'].includes(f)) {
      const key = f.slice(2), value = argv[++i]?.trim();
      if (!value || value.startsWith('--') || key in scoring) throw Error(f + ' 需要一个明确的值');
      scoring[key] = value;
      continue;
    }
    if (f === '--trial-count' || f === '--max-concurrency') {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || (f==='--trial-count' ? (v<10||v>20) : (v<1||v>24))) throw Error(f+' 超出范围，试评 10 至 20 份，并发 1 至 24。');
      opts[f==='--trial-count'?'trialCount':'lanes']=v;
      continue;
    }
    if (f === '--batch') {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v < 1 || v > 30) throw Error('--batch 须为 1 至 30 的整数');
      opts.batch = v;
      continue;
    }
    if (f === '--chunk-size') {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v < 1 || v > 4) throw Error('--chunk-size 须为 1 至 4 的整数');
      opts.chunkSize = v;
      continue;
    }
    if (f === '--merge') {
      const v = argv[++i]?.trim();
      if (!['balanced', 'high'].includes(v)) throw Error('--merge 须为 balanced 或 high');
      opts.mergeMode = v;
      continue;
    }
    if (f === '--sentinel') {
      const v = argv[++i]?.trim();
      if (!['third', 'flag'].includes(v)) throw Error('--sentinel 须为 third 或 flag');
      opts.sentinelMode = v;
      continue;
    }
    if (f === '--audit-rate') {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v < 0.05 || v > 1) throw Error('--audit-rate 须在 0.05 至 1 之间（推荐 0.20–0.30）');
      opts.auditRate = v;
      continue;
    }
    if (f === '--calibrate') {
      flags.push('--calibrate');
      if (argv[i + 1] && /^\d+$/.test(argv[i + 1])) opts.calibrateCount = Math.min(20, Math.max(1, Number(argv[++i])));
      continue;
    }
    if (f === '--until' || f === '--leave') {
      if (Object.keys(limits).length || !/^\d+$/.test(argv[i + 1] || '')) throw Error('只设置一个停批目标，例 --leave 10 或 --until 180');
      limits[f.slice(2)] = Number(argv[++i]);
    } else {
      flags.push(f);
    }
  }
  return { current, split, limits, flags, scoring, opts };
}

async function runCalibrate(edge, opts, destination = jobDir) {
  console.log('只读样卷尺度校准：连接专窗读取平台已阅分布并导出样卷原图（绝不领卷、绝不改分）。');
  const pv = await edge.page('preview');
  const target = { question: pv.question, block: pv.block, maxScore: pv.maxScore, step: pv.hasHalfScores ? 0.5 : 1 };
  const meta = await edge.page('info', { scope: pv.scope, binding: pv.binding, target });
  console.log('题号 ' + pv.question + '　满分 ' + pv.maxScore + '　已阅 ' + meta.count + ' / ' + meta.total);
  if (!meta.count) {
    console.log('平台尚无已阅答卷，无需样卷校准。');
    return;
  }
  const calDir = path.join(destination, 'calibration');
  fs.mkdirSync(calDir, { recursive: true, mode: 0o700 });
  const dist = {};
  for (const m of meta.marks) dist[m.score] = (dist[m.score] || 0) + 1;
  const avg = (meta.marks.reduce((s, x) => s + x.score, 0) / meta.count).toFixed(2);
  const pools = [
    meta.marks.filter(m => m.score === 0),
    meta.marks.filter(m => m.score > 0 && m.score < pv.maxScore * 0.4),
    meta.marks.filter(m => m.score >= pv.maxScore * 0.4 && m.score < pv.maxScore * 0.75),
    meta.marks.filter(m => m.score >= pv.maxScore * 0.75),
  ];
  const chosen = [], seen = new Set();
  const sortedPools = pools.map(pl => [...pl].sort((a, b) => a.id.localeCompare(b.id)));
  // Round-robin across all non-empty strata so high-score band is never skipped (even at calibrateCount=6).
  for (let round = 0; chosen.length < opts.calibrateCount; round++) {
    let added = false;
    for (const pl of sortedPools) {
      const it = pl[round];
      if (it && !seen.has(it.id) && chosen.length < opts.calibrateCount) {
        seen.add(it.id);
        chosen.push(it);
        added = true;
      }
    }
    if (!added) break;
  }
  const samples = [];
  for (let idx = 0; idx < chosen.length; idx++) {
    const it = chosen[idx];
    const fetched = await edge.page('fetchImage', { scope: pv.scope, binding: pv.binding, target, id: it.id });
    const pngs = fetched.pngs?.length ? fetched.pngs : [fetched.png];
    const files = [];
    for (let pi = 0; pi < pngs.length; pi++) {
      const data = Buffer.from(pngs[pi].split(',')[1], 'base64');
      const suf = pngs.length === 1 ? '' : '-p' + (pi + 1);
      const fn = 'cal-' + String(idx + 1).padStart(2, '0') + '-score' + it.score + suf + (data[0] === 0x89 ? '.png' : '.jpg');
      const fp = path.join(calDir, fn);
      fs.writeFileSync(fp, data, { mode: 0o600 });
      files.push('calibration/' + fn);
    }
    samples.push({ platformIndex: fetched.index, score: it.score, file: files[0], ...(files.length > 1 ? { files } : {}) });
  }
  const outFile = path.join(calDir, 'calibration-summary.json');
  fs.writeFileSync(outFile, JSON.stringify({ question: pv.question, maxScore: pv.maxScore, total: meta.total, graded: meta.count, avg: Number(avg), dist, samples }, null, 2), { mode: 0o600 });
  console.log('已阅均分 ' + avg + '，导出 ' + samples.length + ' 份校准样卷至 ' + outFile);
}

async function start() {
  console.log('通用阅卷 3.0　Node ' + process.versions.node);
  if (process.argv[2] === '--version') return;
  if (!globalThis.WebSocket || !AbortSignal.any) throw Error('缺少 WebSocket 或 AbortSignal.any，请使用随包运行环境或 Node 22.23.2 / 24');
  const file = path.join(jobDir, 'job.json');
  if (['--browser', '--edge'].includes(process.argv[2]) && process.argv.length === 3) {
    await resolveBrowser();
    console.log('阅卷专窗已就绪。登录并打开目标题后，可在任何包目录用 --prepare 接手。');
    return;
  }
  const { current, split, limits, flags, scoring, opts } = parseArgs(process.argv.slice(3));
  if (!process.argv[2] || process.argv[2].startsWith('-') || flags.length > 1 || flags.some(x => !['--prepare', '--check', '--validate', '--status', '--calibrate', '--audit-all'].includes(x))) {
    throw Error('请指定作业目录，可选 --prepare、--status、--check、--validate、--calibrate 或 --audit-all 其一');
  }
  const prepare = flags.includes('--prepare');
  const calibrate = flags.includes('--calibrate');
  const auditAll = flags.includes('--audit-all');
  if (!prepare && !calibrate && !auditAll && flags.length) {
    if (flags[0] === '--status') return recordsMod.status(dir);
    load(file);
    if (flags[0] === '--check') {
      console.log('已选择评分通道 ' + detect(scoring).mode + '（批量 ' + opts.batch + ' / 分片 ' + opts.chunkSize + ' / 合分 ' + opts.mergeMode + ' / 哨兵 ' + opts.sentinelMode + ' / 抽查 ' + Math.round(opts.auditRate * 100) + '%）。只检查配置，未验证独立会话和模型权限。');
    } else {
      console.log('任务配置通过。未连接、未评分。');
    }
    return;
  }

  const desktopFile = path.join(jobDir,'desktop.json');
  const desktop = fs.existsSync(desktopFile) && JSON.parse(fs.readFileSync(desktopFile,'utf8'));
  if (desktop?.readOnly) throw Error('这是只读复查副本，不能直接批阅或改分。');
  acquireLock();
  let edge, input, preview;
  try {
    if (calibrate) {
      edge = await attach({ current });
      await runCalibrate(edge, opts);
      return;
    }
    if (prepare) {
      console.log('读取题目和进度，等待教师确定细则。预检不会发起领卷或提交。');
      if (current) console.log('正在连接日常浏览器，可能逐次弹出授权提示。');
      edge = await attach({ current });
      preview = await edge.page('preview');
      const { question, block, maxScore, count, total, hasHalfScores, batchMethods, routes, historyOpen } = preview;
      console.log('题号 ' + question + '　题块 ' + block + '　满分 ' + maxScore + '　已阅 ' + count + ' / ' + total);
      if (count < total && historyOpen) console.log('领卷前请回到普通单份页面。');
      if (total - count > 1 && !batchMethods) console.log('当前页面未提供批量阅卷接口，请核对阅卷入口。');
      if (total - count === 1 && !['singleGet', 'singleSend'].every(k => routes?.includes(k))) console.log('请核对当前页面是否提供单卷接口。');
      let existing;
      if (fs.existsSync(file)) {
        try { existing = load(file); } catch (e) { console.log('请核对现有配置。' + e.message); }
      } else {
        const template = { source: 'istudyway', exam: '', question, block, maxScore, step: hasHalfScores ? 0.5 : 1, prompt: '', answer: '', criteria: [{ key: '', points: maxScore, rule: '' }] };
        fs.writeFileSync(file, JSON.stringify(template, null, 2), { mode: 0o600, flag: 'wx' });
        console.log('已按平台题目生成模板 ' + file + '。请补齐考试、题干、答案、跨问连带错口径和评分项，并核对步长。');
      }
      if (existing?.source === 'istudyway' && existing.question === question && existing.block === block && existing.maxScore === maxScore) {
        console.log('沿用作业目录的题目配置，进入菜单。');
      } else {
        input = rl.createInterface({ input: process.stdin, output: process.stdout });
        if ((await input.question('请核对考试与题目。准备好 job.json 后输入继续，其他输入直接退出 > ')).trim() !== '继续') return;
      }
    }

    const job = load(file);
    const jobHash = identity(job);
    const { question, block, maxScore, step } = job;
    const { model, effort } = scoring;
    const online = job.source === 'istudyway';
    if (prepare && !online) throw Error('在线预检与配置来源不一致');
    console.log(job.exam + '　' + question + '　满分 ' + maxScore + '　步长 ' + step + '　' + (model || '待阅卷人指定模型') + ' / ' + (effort || '待阅卷人指定思考程度'));
    console.log(online ? (current ? '已选择原浏览器窗口。' : '使用本机阅卷专窗。') : '本地模式，成绩只写入作业目录。');
    edge ??= online ? await attach({ current }) : localSource(dir, job);

    let channel;
    // The standalone exchange only learns the engine identity during the probe.
    const provider = {
      serviceRoute:process.env.JW_PILOT_ROUTE||undefined,
      get engine() { return process.env.JW_PILOT_ENGINE || channel?.reportedEngine; },
      cliId: process.env.JW_PILOT_CLI_ID || scoring.adapter || null,
    };
    const target = { question, block, maxScore, step };
    const auditOptions={mergeMode:opts.mergeMode,sentinelMode:opts.sentinelMode,auditRate:opts.auditRate};
    let formalRate;
    const invoke = async (op, arg = {}) => {
      if (!['history', 'discard', 'fetchImage'].includes(op) && identity(load(file)) !== jobHash) throw Error('配置已变，请重新启动并确认');
      const data = await edge.page(op, { ...arg, target, owner });
      if(op==='info')formalRate??=formalAuditRate(dir,data.scope,opts.auditRate);
      if (desktop?.binding && (data.scope && data.scope!==desktop.scope || data.binding && data.binding!==desktop.binding))
        throw Error('请切回本题所属的教师和题目。');
      return { ...data, jobHash, maxScore, step, scoring: { model, effort, engine:process.env.JW_PILOT_ENGINE||undefined, cliId:provider.cliId, serviceRoute:provider.serviceRoute },
        ...auditOptions,...(formalRate!==opts.auditRate?{formalRate,auditOptions}:{}) };
    };

    input ??= rl.createInterface({ input: process.stdin, output: process.stdout });
    const sessionState = { n: opts.batch, consecutiveTimeouts: 0, trialImages: new Set() };
    let controller = null;
    if (split) console.log('逐卷并行模式，每位评分员只收到一份答卷。');
    input.on('SIGINT', () => {
      if (controller) { controller.abort(); console.log('正在停止，已发出的提交仍需核对。'); }
      else { input.close(); edge.close(); }
    });

    const meta = await invoke('info', preview ? { scope: preview.scope, binding: preview.binding } : {});
    const page = (op, arg = {}) => invoke(op, { ...arg, scope: meta.scope, binding: meta.binding });
    const waiting = () => {
      const f = path.join(dir, meta.scope + '.json');
      return fs.existsSync(f) && JSON.parse(fs.readFileSync(f, 'utf8')).some(recordsMod.pending);
    };
    if (waiting()) {
      console.log('上次有提交待核，先查平台记录。');
      try { await run({ page, dir, limit: -1 }); } catch (e) { console.log(e.message); }
    }
    checkContinuity(meta);

    const makeScorer = sig => {
      let connecting;
      const prepareCh = async () => {
        if (channel) return;
        connecting ??= (async () => {
          const sel = detect(scoring);
          await connect(sel, dir, sig, opts.lanes);
          if(process.env.JW_PILOT_AUTH){
            const authMode=process.env.JW_PILOT_AUTH==='api'?'api':'qr';
            sel.attribution={profileId:authMode==='api'?'env':'qr',authMode,switchedAt:null,serviceRoute:provider.serviceRoute};
          }
          channel = sel;
        })();
        await connecting;
      };
      const scoreFn = async (role, rows, signal, policy, callOpts) => {
        await prepareCh();
        return modelAgent(channel, signal, policy, path.join(dir, meta.scope + '-models.jsonl'))(role, rows, callOpts);
      };
      return { prepareCh, scoreFn };
    };

    if (auditAll) {
      try { approved(dir, meta); } catch {
        console.log('全量回评启动前需先确认当前 v3.0 细则与质控规则：');
        if (!(await confirm(dir, meta, input, true))) { console.log('未确认细则，已退出。'); return; }
      }
      controller = new AbortController();
      const { prepareCh, scoreFn } = makeScorer(controller.signal);
      await run({ page, dir, score: scoreFn, prepare: prepareCh, provider, n: sessionState.n, split, stop: controller.signal, limit: -2, lanes: opts.lanes, chunkSize: opts.chunkSize, mergeMode: opts.mergeMode, sentinelMode: opts.sentinelMode, auditRate: opts.auditRate, sessionState });
      return;
    }

    let reminder;
    try { approved(dir, meta); reminder = '继续使用教师已确认的细则。'; } catch { reminder = '请用 S 登记教师已确认的细则。'; }
    console.log('已阅 ' + meta.count + ' / ' + meta.total + '　' + reminder);
    const limitTo = recordsMod.target(meta.total, limits);
    if (limitTo < meta.total) console.log('本次最多批到 ' + limitTo + ' 份，保留 ' + (meta.total - limitTo) + ' 份未阅。');
    const action = online ? '正式提交到平台' : '只保存到本地';

    while (edge.alive()) {
      const s = (await input.question('\n' + action + '　每批 ' + sessionState.n + ' 份（输入 b<1-30> 可调；分片 ' + opts.chunkSize + ' / 合分 ' + opts.mergeMode + ' / 哨兵 ' + opts.sentinelMode + '）\nS 确认细则　1 试评 ' + opts.trialCount + ' 份（不提交）　2 正式一批　3 连续批完\nV 查回　X 核销未入账批次　M 细则变更回评\nR 抽查(' + Math.round(opts.auditRate * 100) + '%)　T 教师裁定　Q 退出\n请选择 > ')).trim().toLowerCase();
      if (s === 'q') break;
      if (/^b([1-9]|[12]\d|30)$/.test(s) || /^([4-9]|[12]\d|30)$/.test(s)) { sessionState.n = Number(s.replace(/^b/, '')); continue; }
      if (s === 'x') { try { await recordsMod.voidBatch({ dir, page, input }); } catch (e) { console.log(e.message); } continue; }
      if (s === 't') { try { await teacher({ dir, page, input }); } catch (e) { console.log(e.message + '。如改分已发出，再选 T 只查回，禁止重交。'); } continue; }
      if (s === 's') { try { console.log((await confirm(dir, await page('info'), input)) ? '已确认本次评分标准。' : '未新增确认。'); } catch (e) { console.log(e.message); } continue; }
      if (!['1', '2', '3', 'v', 'r', 'm'].includes(s)) continue;
      controller = new AbortController();
      try {
        const { prepareCh, scoreFn } = makeScorer(controller.signal);
        const pilot = require('./engine/pilot.cjs').config({
          model,effort,serviceRoute:provider.serviceRoute,hedgeAfter:Number(process.env.JW_PILOT_HEDGE||60),engine:process.env.JW_PILOT_ENGINE || (scoring.adapter?'adapter':'exchange'),
          cliId:process.env.JW_PILOT_CLI_ID || scoring.adapter || null,split,
          batch:sessionState.n,chunk:opts.chunkSize,lanes:opts.lanes,trialCount:opts.trialCount,
          mergeMode:opts.mergeMode,sentinel:opts.sentinelMode});
        const cfg = { page, dir, pilot, score: scoreFn, prepare: prepareCh, provider, n: sessionState.n, split, stop: controller.signal, chunkSize: opts.chunkSize, mergeMode: opts.mergeMode, sentinelMode: opts.sentinelMode, auditRate: opts.auditRate, sessionState, ...limits };
        if (s === 'm') await revise({ ...cfg, input });
        else await run({ ...cfg, limit: { 1: 0, 2: 1, 3: Infinity, v: -1, r: -2 }[s] });
      } catch (e) {
        console.log('已暂停。' + e.message + (waiting() ? '\n本批仍待核对，输入 V 查回。' : ''));
      } finally {
        controller = null;
      }
    }
  } finally {
    input?.close();
    edge?.close();
  }
}

module.exports = { acquireLock, runCalibrate };
if (require.main === module) start().catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
