'use strict';
// Exchange packet dispatcher (priority slots, deadline-aware timeouts, instant promise wake, no-RL hedge) & grade.cjs host.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PRIO_HEDGE, PRIO_PRIMARY, PRIO_THIRD, inRateLimitBackoff, runCliLane } = require('./cli-runner.cjs');
const { ENGINE_DEFAULTS, log, resolveNodeBin } = require('./config.cjs');
const { buildPrompt, collectExpectedFiles, extractJsonObject, validatePayload } = require('./prompt-and-validate.cjs');

const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));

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
  try {
    if (!fs.existsSync(reqPath)) return;
    const req = JSON.parse(fs.readFileSync(reqPath, 'utf8').replace(/^\uFEFF/, ''));
    const { operation: op, ticket } = req;
    const expectedFiles = collectExpectedFiles(req);
    if (req.model !== modelDisplay || req.effort !== effort) {
      log(`[${tag}] ERROR: model/effort mismatch (${req.model}/${req.effort})`);
      writeReply(packetDir, { ticket, ok: false, error: 'model/effort mismatch', retryable: false });
      return;
    }

    const prompt = buildPrompt(req, packetDir, job, engine);
    const role = String(req.role || '');
    const slowMode = Boolean(req.slowMode);
    const deadlineMs = typeof req.deadlineMs === 'number' ? req.deadlineMs : null;
    const remBudget = deadlineMs !== null ? (deadlineMs - Date.now()) / 1000 : null;

    let primaryTimeout;
    let hedgeDelay;
    let hedgeTimeout;
    let prio;
    if (op === 'probe') {
      [primaryTimeout, hedgeDelay, hedgeTimeout, prio] = [45, 25, 40, PRIO_PRIMARY];
    } else if (slowMode) {
      [primaryTimeout, hedgeDelay, hedgeTimeout] = role === 'C' ? [180, 90, 120] : [280, 130, 160];
      prio = role === 'C' ? PRIO_THIRD : PRIO_PRIMARY;
    } else if (role === 'C') {
      [primaryTimeout, hedgeDelay, hedgeTimeout, prio] = [60, 30, 40, PRIO_THIRD];
    } else {
      [primaryTimeout, hedgeDelay, hedgeTimeout, prio] = [125, Number(hedgeAfter), 85, PRIO_PRIMARY];
    }

    if (remBudget !== null) {
      if (remBudget < 12) {
        writeReply(packetDir, { ticket, ok: false, error: 'batch deadline nearly reached', retryable: false, timedOut: true });
        return;
      }
      primaryTimeout = Math.min(primaryTimeout, Math.max(15, remBudget - 2));
      hedgeDelay = Math.min(hedgeDelay, Math.max(12, primaryTimeout * 0.55));
    }

    const acP = new AbortController();
    const acH = new AbortController();
    const tStart = Date.now();
    let winner = null;
    let parsedWin = null;
    let primaryDone = false;
    let rateLimited = false;
    let timedOut = false, otherFailure = false;
    let hedged = false;
    let hedgeWon = false;
    let lastErr = '';

    let resolveWin;
    const winPromise = new Promise(r => { resolveWin = r; });

    const runLane = async (name, ac, toSec, lanePrio, idleOnly) => {
      try {
        const r = await runCliLane(engine, packetDir, prompt, expectedFiles, modelCliId, effort, toSec, `${tag}_${name}`, logDir, stop ? AbortSignal.any([stop, ac.signal]) : ac.signal, {
          priority: lanePrio,
          idleOnly,
        });
        if (r.rateLimited) rateLimited = true;
        if (r.timedOut) timedOut = true;
        else if (!idleOnly || !r.errors?.includes('skipped or cancelled waiting slot')) otherFailure = true;
        if (r.rc !== 0 || !r.sessionId || (op !== 'probe' && r.missing.length)) {
          lastErr = (r.errors || []).map(String).join('; ') || `rc=${r.rc} missing=${JSON.stringify(r.missing)}`;
          return;
        }
        const parsed = r.structured || extractJsonObject(r.text);
        if (op === 'probe') {
          if (!parsed || typeof parsed !== 'object' || parsed.vision !== true) {
            lastErr = `probe vision check failed: ${JSON.stringify(parsed)}`;
            return;
          }
        } else {
          const [ok, reason] = validatePayload(op, parsed, req, job);
          if (!ok) {
            log(`[${tag}:${name}] JSON校验未通过: ${reason}`);
            lastErr = reason;
            return;
          }
        }
        if (!winner) {
          winner = r;
          parsedWin = parsed;
          if (name === 'hedge') {
            hedgeWon = true;
            acP.abort();
          } else {
            acH.abort();
          }
          resolveWin(r);
        }
      } finally {
        if (name === 'primary') primaryDone = true;
      }
    };

    const pPrimary = runLane('primary', acP, primaryTimeout, prio, false);
    // Wake immediately on primary finish/win OR when hedgeDelay elapses.
    await Promise.race([winPromise, pPrimary, sleep(hedgeDelay * 1000)]);

    let pHedge = null;
    if (!winner && !stop?.aborted && fs.existsSync(packetDir)) {
      if (rateLimited || inRateLimitBackoff()) {
        log(`[${tag}] 🛑 检测到限流退避期，严格禁止补发对冲。`);
      } else {
        let effHTo = hedgeTimeout;
        if (deadlineMs !== null) effHTo = Math.min(effHTo, Math.max(15, (deadlineMs - Date.now()) / 1000 - 2));
        if (effHTo >= 15) {
          hedged = true;
          const idleOnly = !primaryDone; // Slow primary still alive -> hedge uses idle slots only
          const elapsedS = ((Date.now() - tStart) / 1000).toFixed(1);
          if (primaryDone) {
            log(`[${tag}] 🔁 主路未通过校验/退出，立即补派独立会话 (${elapsedS}s)`);
          } else {
            log(`[${tag}] ⚡ 触发慢路对冲补派（空闲槽位优先） (${elapsedS}s)`);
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

    if (!winner || !fs.existsSync(packetDir)) {
      log(`[${tag}] FAILED or aborted after ${((Date.now() - tStart) / 1000).toFixed(1)}s (${lastErr})`);
      writeReply(packetDir, {
        ticket,
        ok: false,
        error: lastErr || 'timeout or failed',
        retryable: !rateLimited && op !== 'probe',
        rateLimited,
        timedOut: timedOut && !otherFailure && !rateLimited,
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
    log(
      `[${tag}] DONE t=${((Date.now() - tStart) / 1000).toFixed(1)}s sid=${winner.sessionId} read=${winner.readOk}/${winner.expected} slow=${slowMode} hedged=${hedged} hedge_won=${hedgeWon}`
    );
  } catch (e) {
    log(`[${tag}] EXCEPTION: ${e?.stack || e}`);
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

  const proc = spawn(nodeBin, cmdArgs, {
    cwd: path.dirname(args.gradeCjs),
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
    lastTrialDup: false,
    hadPauseError: false,
    timeoutRecoveries: 0,
  };

  let promptQueue = Promise.resolve();
  const sendInput = val => {
    log(`>>> SEND: ${JSON.stringify(val)}`);
    if (proc.stdin.writable) proc.stdin.write(val + '\n');
  };

  const handleLine = line => {
    if (line) log(`[grade.cjs] ${line}`);
    if (line.includes('请用 S 登记教师已确认的细则')) state.needConfirmS = true;
    else if (line.includes('继续使用教师已确认的细则') || line.includes('已确认本次评分标准')) state.policyConfirmed = true;
    else if (line.includes('已暂停。本批评分超时，未提交')) state.lastPauseTimeout = true;
    else if (line.includes('已暂停。')) state.hadPauseError = true;

    if (line.includes('图片与本批或上一批完全相同')) {
      state.lastTrialDup = true;
    } else if (!line.includes('没有待核对') && ['请核实', '需要人工核对', '仍有待核对', '待核对批次', '回执未完全匹配'].some(k => line.includes(k))) {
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
      if (state.lastTrialDup) {
        log('>>> 检测到平台释放后重发了同一批试评卷，自动结束试运行避免重复盲测。');
        sendInput('q');
        return;
      }
      if (state.actionCount < args.trialRounds && !state.lastPauseHold && !state.hadPauseError) {
        state.actionCount++;
        log(`>>> 启动试运行第 ${state.actionCount}/${args.trialRounds} 轮（不提交）...`);
        sendInput('1');
        return;
      }
      sendInput('q');
      return;
    }
    if (state.actionCount === 0) {
      state.actionCount++;
      sendInput({ once: '2', full: '3', verify: 'v' }[args.mode] || 'q');
      return;
    }
    if (args.mode === 'full' && state.lastPauseTimeout && !state.lastPauseHold && state.timeoutRecoveries < 3) {
      state.timeoutRecoveries++;
      state.lastPauseTimeout = false;
      log(`>>> 本批评分超时（续批时仅复用图像和评分条件均匹配的结果），3秒后自动续跑 (${state.timeoutRecoveries}/3)...`);
      await sleep(3000);
      sendInput('3');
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

module.exports = { handleExchangePacket, runGradeSession };
