'use strict';
// Exchange packet dispatcher (priority slots, deadline-aware timeouts, instant promise wake, no-RL hedge) & grade.cjs host.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PRIO_HEDGE, PRIO_PRIMARY, PRIO_THIRD, inRateLimitBackoff, runCliLane } = require('./cli-runner.cjs');
const { ENGINE_DEFAULTS, log, resolveNodeBin } = require('./config.cjs');
const { buildPrompt, collectExpectedFiles, extractJsonObject, validatePayload } = require('./prompt-and-validate.cjs');

const { writeDiagnostic, laneSummary, redact, cleanupDiagnosticLogs } = require('./diagnostic-logs.cjs');

function writeReply(packetDir, payload) {
  if (!fs.existsSync(packetDir)) return;
  const tmpPath = path.join(packetDir, 'result.tmp');
  const outPath = path.join(packetDir, 'result.json');
  fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
  fs.renameSync(tmpPath, outPath);
}

async function handleExchangePacket(reqPath, job, engine, modelDisplay, modelCliId, effort, logDir, hedgeAfter, stop) {
  const packetDir = path.dirname(reqPath);
  const tag = path.basename(packetDir);
  const tStart = Date.now();
  const hedge = { attempted: 0, started: 0, skipped: 0, won: 0 };
  const lanes = [];
  let ticket, phase, role, outcome = 'error';
  try {
    if (!fs.existsSync(reqPath)) return;
    const req = JSON.parse(fs.readFileSync(reqPath, 'utf8').replace(/^\uFEFF/, ''));
    const op = req.operation;
    ticket = req.ticket;
    phase = op === 'probe' ? 'probe' : req.phase || (req.trial ? 'trial' : 'formal');
    if (!['formal','trial','audit','revision','probe'].includes(phase)) throw Error('评分阶段无效');
    role = ['A','B','C'].includes(req.role) ? req.role : '';
    const expectedFiles = collectExpectedFiles(req);
    if (req.model !== modelDisplay || req.effort !== effort) {
      log(`[${tag}] ERROR: model/effort mismatch`);
      writeReply(packetDir, { ticket, ok: false, error: 'model/effort mismatch', retryable: false });
      return;
    }

    const prompt = buildPrompt(req, packetDir, job, engine);
    const slowMode = Boolean(req.slowMode) || phase === 'audit' || phase === 'revision';
    const deadlineMs = typeof req.deadlineMs === 'number' ? req.deadlineMs : null;
    const remBudget = deadlineMs !== null ? (deadlineMs - Date.now()) / 1000 : null;

    const third = role === 'C';
    const multiPage = op === 'score' && req.images.some(x => Array.isArray(x.files) && x.files.length > 1);
    const prio = third ? PRIO_THIRD : PRIO_PRIMARY;
    const extended = phase === 'trial' || req.batchSize === 1;
    let primaryTimeout = op === 'probe' ? 45 : slowMode ? (third ? 180 : 280) : extended ? (third ? 185 : 235) : 140;
    const hedgeTimeout = slowMode ? (third ? 120 : 160) : (third ? 50 : 120);
    let hedgeDelay = third ? 30 : Number(hedgeAfter);
    if (remBudget !== null) {
      if (remBudget < 18) {
        writeReply(packetDir, { ticket, ok: false, error: 'batch deadline nearly reached', retryable: false, timedOut: true });
        return;
      }
      primaryTimeout = Math.min(primaryTimeout, remBudget - 2);
      hedgeDelay = Math.min(hedgeDelay, Math.max(12, primaryTimeout * 0.55));
    }

    if (multiPage) hedgeDelay = Math.max(75, hedgeDelay);
    const acP = new AbortController();
    const acH = new AbortController();
    let winner = null;
    let parsedWin = null;
    let primaryDone = false;
    let rateLimited = false, fault;
    let timedOut = false, hardFailure = false;
    let violation = false;
    let lastErr = '';

    let resolveWin;
    const winPromise = new Promise(r => { resolveWin = r; });

    const runLane = async (name, ac, toSec, lanePrio, idleOnly) => {
      const failAuth = failure => {
        fault = failure;
        (name === 'primary' ? acH : acP).abort();
      };
      const signal = stop ? AbortSignal.any([stop, ac.signal]) : ac.signal;
      try {
        // Defer the packet log until payload validation and winner selection.
        const r = await runCliLane(engine, packetDir, prompt, expectedFiles, modelCliId, effort, toSec, `${tag}_${name}`, null, signal, {
          priority: lanePrio, idleOnly,
          onAuthFailed: failAuth,
          onSpawn: () => { if (name === 'hedge') hedge.started++; },
          onIdleSkip: () => { if (name === 'hedge') hedge.skipped++; },
        });
        if (signal.aborted || winner) return;
        if (r.skippedIdle) {
          lanes.push(laneSummary(name, r, 'skipped'));
          return;
        }
        if (r.rateLimited) rateLimited = true;
        if (r.reason === 'authFailed') failAuth({ reason:r.reason, resetAt:r.resetAt });
        else if (r.reason && (!fault || fault.reason === 'rateLimited'))
          fault = { reason:r.reason, resetAt:r.resetAt, quota:r.quota };
        if (r.violation) violation = true;
        const missing = op !== 'probe' && r.missing?.length > 0;
        if (r.reason || r.rc !== 0 || !r.sessionId || missing || r.violation || r.rateLimited || r.timedOut) {
          if (r.timedOut) timedOut = true;
          else hardFailure = true;
          const reason = r.violation ? 'violation' : r.rateLimited ? 'rateLimit' : r.timedOut ? 'timeout' : missing ? 'missing' : 'process';
          lanes.push(laneSummary(name, r, reason));
          lastErr = fault?.reason || redact(r.errors?.join(' ') || reason).slice(0, 400);
          return;
        }
        const parsed = r.structured || extractJsonObject(r.text);
        const [ok, reason] = op === 'probe'
          ? [parsed?.vision === true, 'probe vision check failed']
          : validatePayload(op, parsed, req, job);
        if (!ok) {
          lanes.push(laneSummary(name, r, 'invalidJSON'));
          log(`[${tag}:${name}] JSON校验未通过`);
          lastErr = redact(reason).slice(0, 200);
          return;
        }
        lanes.push(laneSummary(name, r, null));
        winner = r;
        parsedWin = parsed;
        if (name === 'hedge') {
          hedge.won = 1;
          acP.abort();
        } else {
          acH.abort();
        }
        resolveWin(r);
      } catch (e) {
        if (!signal.aborted && !winner) {
          hardFailure = true;
          lastErr = redact(e.message).slice(0, 400);
          lanes.push(laneSummary(name, { rc: -1, errors: [lastErr] }, 'exception'));
        }
      } finally {
        if (name === 'primary') primaryDone = true;
      }
    };

    const pPrimary = runLane('primary', acP, primaryTimeout, prio, false);
    // Reviews can replace a failed lane, but never race a healthy slow one.
    if (slowMode || op === 'probe') await pPrimary;
    else {
      let timer;
      try {
        await Promise.race([pPrimary, new Promise(resolve => { timer = setTimeout(resolve, hedgeDelay * 1000); })]);
      } finally { clearTimeout(timer); }
    }

    let pHedge = null;
    if (op !== 'probe' && !winner && !violation && !stop?.aborted && fs.existsSync(packetDir)) {
      if (fault || rateLimited || inRateLimitBackoff()) {
        log(`[${tag}] 🛑 检测到限流退避期，严格禁止补发对冲。`);
      } else {
        let effHTo = hedgeTimeout;
        if (deadlineMs !== null) effHTo = Math.min(effHTo, (deadlineMs - Date.now()) / 1000 - 2);
        if (effHTo >= 16) {
          hedge.attempted++;
          const idleOnly = !primaryDone; // Slow primary still alive -> hedge uses idle slots only
          const elapsedS = ((Date.now() - tStart) / 1000).toFixed(1);
          if (primaryDone) {
            log(`[${tag}] 🔁 主路未通过校验/退出，立即补派独立会话 (${elapsedS}s)`);
          } else {
            log(`[${tag}] ⚡ 尝试慢路对冲（仅空闲槽位） (${elapsedS}s)`);
          }
          pHedge = runLane('hedge', acH, effHTo, idleOnly ? PRIO_HEDGE : prio, idleOnly);
        }
      }
    }

    // Deliver immediately as soon as either lane wins (do not block on loser cleanup),
    // or wait for both lanes to finish if neither succeeded.
    if (!winner) {
      const bothDone = Promise.allSettled(pHedge ? [pPrimary, pHedge] : [pPrimary]);
      await Promise.race([winPromise, bothDone]);
    }

    if (!winner || fault?.reason==='authFailed' || stop?.aborted || !fs.existsSync(packetDir)) {
      outcome = stop?.aborted ? 'cancelled' : 'failed';
      log(`[${tag}] FAILED or aborted after ${((Date.now() - tStart) / 1000).toFixed(1)}s (${lastErr})`);
      writeReply(packetDir, {
        ticket,
        ok: false,
        error: fault?.reason || lastErr || 'timeout or failed',
        ...fault,
        retryable: !fault && !rateLimited && !violation && !stop?.aborted && op !== 'probe',
        rateLimited,
        timedOut: timedOut && !hardFailure && !rateLimited && !fault,
      });
      return;
    }

    const replyObj = {
      ticket,
      session: `${ENGINE_DEFAULTS[engine].engineLabel}:${winner.sessionId}`,
      engine: ENGINE_DEFAULTS[engine].engineLabel,
      model: modelDisplay,
      modelCliId,
      effort,
      isolated: true,
      ...(op === 'probe' ? { vision: true } : { papers: parsedWin.papers }),
    };
    writeReply(packetDir, replyObj);
    outcome = 'success';
    log(`[${tag}] DONE t=${((Date.now() - tStart) / 1000).toFixed(1)}s read=${winner.readOk}/${winner.expected} phase=${phase} hedged=${hedge.started > 0} hedge_attempted=${hedge.attempted} hedge_started=${hedge.started} hedge_skipped=${hedge.skipped} hedge_won=${hedge.won > 0}`);
  } catch (e) {
    const error = redact(e.message).slice(0, 400);
    log(`[${tag}] EXCEPTION: ${error}`);
    if (ticket) writeReply(packetDir, { ticket, ok: false, error, retryable: false });
  } finally {
    writeDiagnostic(logDir, { engine, phase, role, outcome, ms: Date.now() - tStart, hedge, lanes });
  }
}

async function runGradeSession(args, engine, modelCliId) {
  const jobPath = path.join(args.jobDir, 'job.json');
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8').replace(/^\uFEFF/, ''));
  const logDir = path.join(args.jobDir, 'records', 'commander_logs');
  fs.mkdirSync(logDir, { recursive: true });
  const nodeBin = resolveNodeBin(path.dirname(args.gradeCjs));

  const cmdArgs = [
    args.gradeCjs,
    args.jobDir,
    '--model', args.model,
    '--effort', args.effort,
    '--batch', String(args.batchSize),
    '--trial-count', String(args.trialCount),
    '--max-concurrency', String(args.maxConcurrency),
    '--chunk-size', String(args.chunkSize),
    '--merge', args.merge,
    '--sentinel', args.sentinel,
    '--audit-rate', String(args.auditRate),
  ];
  if (args.mode === 'audit-all') cmdArgs.push('--audit-all');
  if (args.until !== null) cmdArgs.push('--until', String(args.until));
  if (args.leave !== null) cmdArgs.push('--leave', String(args.leave));

  log(
    `Starting v3.0 session (engine=${engine || 'none'}, mode=${args.mode}, batch=${args.batchSize}, chunk=${args.chunkSize}, merge=${args.merge}, sentinel=${args.sentinel}, audit=${Math.round(args.auditRate * 100)}%)`
  );

  const {cleanEnv,publicInfo}=require('./cli-context.cjs');
  const proc = spawn(nodeBin, cmdArgs, {
    cwd: path.dirname(args.gradeCjs),
    env: {...cleanEnv(process.env),JW_PILOT_ROUTE:publicInfo().serviceRoute||'',JW_PILOT_AUTH:publicInfo().authMode||'',JW_PILOT_ENGINE:engine||'',JW_PILOT_CLI_ID:modelCliId||'',JW_PILOT_HEDGE:String(args.hedgeAfter)},
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const dispatched = new Set();
  const state = {
    policyConfirmed: false,
    actionCount: 0,
    needConfirmS: false,
    lastPauseTimeout: false,
    lastPauseHold: false,
    hadPauseError: false,
  };

  let promptQueue = Promise.resolve();
  const sendInput = val => {
    log(`>>> SEND: ${JSON.stringify(val)}`);
    if (proc.stdin.writable) proc.stdin.write(val + '\n');
  };

  const handleLine = line => {
    if (line) log(`[grade.cjs] ${line}`);
    if (line.includes('需重新试评。')) state.hadPauseError=true;
    if (line.includes('请用 S 登记教师已确认的细则')) state.needConfirmS = true;
    else if (line.includes('继续使用教师已确认的细则') || line.includes('已确认本次评分标准')) state.policyConfirmed = true;
    else if (line.includes('已暂停。本批评分超时，未提交')) state.lastPauseTimeout = true;
    else if (line.includes('已暂停。')) state.hadPauseError = true;

    if (!line.includes('没有待核对') && ['请核实', '需要人工核对', '仍有待核对', '待核对批次', '回执未完全匹配'].some(k => line.includes(k))) {
      state.lastPauseHold = true;
    } else if (line.includes('已核对进度')) {
      state.lastPauseTimeout = false;
      state.lastPauseHold = false;
      state.hadPauseError = false;
    }

    const marker = '独立任务就绪 ';
    const idx = line.indexOf(marker);
    if (idx >= 0 && engine) {
      let reqPath = null;
      try {
        reqPath = JSON.parse(line.slice(idx + marker.length).trim());
      } catch {}
      if (reqPath && !dispatched.has(reqPath)) {
        dispatched.add(reqPath);
        void handleExchangePacket(reqPath, job, engine, args.model, modelCliId, args.effort, logDir, args.hedgeAfter);
      }
    }
  };

  const handlePrompt = async promptLine => {
    const pm = promptLine.match(/教师确认请输入「(确认\s+[0-9a-f]{8})」/);
    if (pm) {
      sendInput(args.confirmPolicy ? pm[1] : '');
      return;
    }
    if (!promptLine.includes('请选择 > ')) return;
    if (state.needConfirmS && !state.policyConfirmed && args.confirmPolicy) {
      sendInput('s');
      return;
    }
    if (args.mode === 'trial') {
      sendInput(state.actionCount++===0?'1':'q');
      return;
    }
    if (state.actionCount === 0) {
      state.actionCount++;
      sendInput({ once: '2', full: '3', verify: 'v' }[args.mode] || 'q');
      return;
    }
    sendInput('q');
  };

  let buf = '';
  const feedOutput = chunk => {
    buf += chunk;
    while (true) {
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        handleLine(line);
        continue;
      }
      if (buf.endsWith('请选择 > ') || (buf.endsWith('> ') && buf.includes('教师确认请输入「'))) {
        const promptLine = buf;
        buf = '';
        promptQueue = promptQueue.then(() => handlePrompt(promptLine));
      }
      break;
    }
  };

  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', feedOutput);
  proc.stderr.on('data', feedOutput);

  const onSigInt = () => {
    try { proc.kill('SIGINT'); } catch {}
  };
  process.on('SIGINT', onSigInt);

  const rc = await new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', code => {
      if (buf.trim()) handleLine(buf.replace(/\r$/, ''));
      resolve(code ?? 1);
    });
  }).finally(() => {
    process.off('SIGINT', onSigInt);
    try { proc.stdin.end(); } catch {}
  });

  log(`grade.cjs exited with code ${rc}`);
  if (rc !== 0) return rc;
  if (state.lastPauseHold || state.hadPauseError || state.lastPauseTimeout) return 2;
  return 0;
}

module.exports = { handleExchangePacket, runGradeSession, cleanupDiagnosticLogs };
