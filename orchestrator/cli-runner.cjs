'use strict';
// Single-primary CLI process runner with lock-free priority concurrency pool (C > A/B > idle hedge),
// strict 710022004/429 backoff, non-blocking stderr drain, process-tree cleanup, and realpath vision audit.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { cleanupDiagnosticLogs, writeDiagnostic, laneSummary } = require('./diagnostic-logs.cjs');
const { findBin, log } = require('./config.cjs');

const PRIO_THIRD = 0;   // C (third review) gets top priority
const PRIO_PRIMARY = 1; // A / B normal primary lanes
const PRIO_HEDGE = 2;   // Hedge runs only when an idle slot exists and no higher priority waits

let maxSlots = 8;
let activeSlots = 0;
let waitSeq = 0;
let lastLaunchMs = 0;
let rateLimitUntilMs = 0;
const waiters = []; // sorted by (priority, seq)

const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));

function configureConcurrency(maxConcurrency) {
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw RangeError('--max-concurrency 必须为 >= 1 的正整数');
  }
  maxSlots = maxConcurrency;
  drainWaiters();
  log(`启用全局优先级并发池: --max-concurrency ${maxConcurrency}（三评 C 优先 > A/B 主路 > 空闲对冲，含 710022004/429 自动退避）`);
}

function getMaxConcurrency() {
  return maxSlots;
}

function inRateLimitBackoff() {
  return Date.now() < rateLimitUntilMs;
}

function triggerGlobalBackoff(seconds) {
  const target = Date.now() + seconds * 1000;
  if (target > rateLimitUntilMs) rateLimitUntilMs = target;
}

function drainWaiters() {
  while (activeSlots < maxSlots && waiters.length > 0) {
    const next = waiters.shift();
    if (next.cancelled) continue;
    activeSlots++;
    next.grant();
  }
}

async function acquireSlot(priority, deadlineMs, cancelSignal, workDir, idleOnly = false, onIdleSkip) {
  const aborted = () => Boolean(cancelSignal?.aborted) || Date.now() >= deadlineMs || !fs.existsSync(workDir);
  if (aborted()) return false;

  if (idleOnly) {
    if (Date.now() < rateLimitUntilMs) return false;
    if (activeSlots >= maxSlots || waiters.length > 0) {
      onIdleSkip?.();
      return false;
    }
    activeSlots++;
  } else if (activeSlots < maxSlots && waiters.length === 0) {
    activeSlots++;
  } else {
    const granted = await new Promise(resolve => {
      const entry = { priority, seq: ++waitSeq, cancelled: false, grant: null };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (cancelSignal) cancelSignal.removeEventListener('abort', onCancel);
      };
      const onCancel = () => {
        if (entry.cancelled) return;
        entry.cancelled = true;
        cleanup();
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        drainWaiters();
        resolve(false);
      };
      entry.grant = () => {
        cleanup();
        resolve(true);
      };
      // Insert preserving priority asc, then FIFO seq asc.
      let pos = waiters.length;
      while (pos > 0 && (waiters[pos - 1].priority > priority || (waiters[pos - 1].priority === priority && waiters[pos - 1].seq > entry.seq))) {
        pos--;
      }
      waiters.splice(pos, 0, entry);
      const timer = setTimeout(onCancel, Math.max(10, deadlineMs - Date.now()));
      if (cancelSignal) cancelSignal.addEventListener('abort', onCancel, { once: true });
    });
    if (!granted) return false;
  }

  // Enforce 250ms launch stagger and global rate-limit backoff AFTER holding slot.
  while (true) {
    if (aborted()) {
      releaseSlot();
      return false;
    }
    const now = Date.now();
    const earliest = Math.max(lastLaunchMs + 250, rateLimitUntilMs);
    if (now >= earliest) {
      lastLaunchMs = now;
      return true;
    }
    await sleep(Math.min(earliest - now, 300));
  }
}

function releaseSlot() {
  activeSlots = Math.max(0, activeSlots - 1);
  drainWaiters();
}

function resolveWindowsCmdJsTarget(cmdPath) {
  // npm-installed .cmd shims wrap a node script; invoking node directly avoids cmd.exe quoting/newline limits.
  try {
    const content = fs.readFileSync(cmdPath, 'utf8');
    const dir = path.dirname(cmdPath);
    const m = content.match(/"%dp0%\\([^"]+\.(?:cjs|mjs|js))"/i) || content.match(/"%~dp0\\([^"]+\.(?:cjs|mjs|js))"/i);
    if (m) {
      const target = path.resolve(dir, m[1].replace(/\\/g, path.sep));
      if (fs.existsSync(target)) return target;
    }
  } catch {}
  return null;
}

function buildCliLaunchSpec(engine, packetDir, modelCliId, effort, prompt, textOnly = false) {
  let baseBin;
  let args;
  let stdinPrompt = null;

  if (engine === 'doubao') {
    baseBin = 'doubao';
    args = [
      '-C', packetDir,
      '--model', modelCliId,
      '--effort', effort,
      '--permission-mode', textOnly ? 'ask_always' : 'always_allow',
      '--output-format', 'stream-json',
      '-p', prompt,
    ];
  } else if (engine === 'codebuddy') {
    baseBin = 'codebuddy';
    args = [
      '-p',
      '--model', modelCliId,
      '--effort', effort,
      '--tools', textOnly ? '' : 'ViewImage',
      '--output-format', 'stream-json',
      '--no-session-persistence',
      '--max-turns', textOnly ? '1' : '24',
      ...(textOnly ? [] : ['-y']),
      prompt,
    ];
  } else {
    throw Error(`Unsupported engine: ${engine}`);
  }

  const resolved = findBin(baseBin) || baseBin;
  if (process.env.JW_CLI_ROOT && engine === 'codebuddy') {
    args.unshift('--strict-mcp-config', '--setting-sources', 'user');
    return { exe: process.execPath, args: [resolved, ...args], shell: false, stdinPrompt: null };
  }
  if (process.env.JW_CLI_ROOT && engine === 'doubao') {
    args[args.indexOf('--permission-mode') + 1] = textOnly ? 'ask_always' : 'ask_risky';
    return { exe: resolved, args: [...args.slice(0, -1), '-'], shell: false, stdinPrompt: prompt };
  }
  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(resolved)) {
    const jsTarget = resolveWindowsCmdJsTarget(resolved);
    if (jsTarget) {
      return { exe: process.execPath, args: [jsTarget, ...args], shell: false, stdinPrompt: null };
    }
    // Fallback for non-node .cmd wrappers: pass multiline prompt via stdin instead of cmd.exe argv.
    if (engine === 'doubao') {
      const altArgs = [...args.slice(0, -1), '-'];
      return { exe: resolved, args: altArgs, shell: true, stdinPrompt: prompt };
    }
    const altArgs = args.slice(0, -1);
    return { exe: resolved, args: altArgs, shell: true, stdinPrompt: prompt };
  }
  return { exe: resolved, args, shell: false, stdinPrompt };
}

const {meter,serviceFailure}=require('./usage.cjs');
const cliContext=require('./cli-context.cjs');
const {sanitize}=require('./diagnostic-logs.cjs');
const inflight=new Set();
const drainUsage=()=>Promise.allSettled([...inflight]);
function isRateLimited(r) {
  return serviceFailure(r).rateLimited;
}

function emptyErrorResult(elapsed, expectedFiles, errMsg, rateLimited = false) {
  return {
    rc: -1,
    elapsed,
    sessionId: null,
    text: '',
    structured: null,
    missing: [...expectedFiles],
    readOk: 0,
    expected: expectedFiles.length,
    otherTools: [],
    errors: [errMsg],
    stderr: '',
    readsDoneSec: null,
    lastEv: 'abort@0.0s',
    thinkingChars: 0,
    rateLimited,
  };
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {}
  }
}

function hashTag(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

const readTools = new Set(['read', 'readfile', 'viewimage', 'readimage', 'openimage']);
const writeTool = /^(?:(?:write|edit|create|delete|remove|append|move|rename|patch|replace|modify|save)(?:file|files|textfile|image|document|directory|text|content)?|writetofile|filewrite|fileedit|multiedit|notebookedit|applypatch|strreplace|strreplaceeditor)$/;
const commandTool = /^(?:bash|powershell|shell|terminal|cmd|command|exec|execute|(?:exec|run|execute)?(?:shell|bash|terminal|powershell|cmd|code|script|python|process)?commands?|(?:exec|run|execute)(?:shell|bash|terminal|powershell|cmd|code|script|python|process))$/;

function runCliLaneOnce(engine, workDir, prompt, expectedFiles, modelCliId, effort, timeoutSec, tag, cancelSignal, opts) {
  return new Promise(resolve => {
    const textOnly = opts.textOnly === true;
    const spec = buildCliLaunchSpec(engine, workDir, modelCliId, effort, prompt, textOnly);
    const realWorkDir = fs.realpathSync.native(workDir);
    const expectedSet = new Set(expectedFiles);
    const t0 = Date.now();

    const id = require('node:crypto').randomUUID(), counter = meter();
    let spawned = false;
    const child = spawn(spec.exe, spec.args, {
      env: cliContext.cliEnv(engine),
      cwd: workDir,
      detached: process.platform !== 'win32',
      windowsHide: true,
      shell: spec.shell,
      stdio: [spec.stdinPrompt != null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });

    child.once('spawn', () => {
      spawned = true;
      cliContext.report({kind:'start',id});
      opts.onSpawn?.();
    });
    if (spec.stdinPrompt != null && child.stdin) {
      child.stdin.on('error', () => {}); // Broken pipe when an interrupted CLI exits early.
      child.stdin.end(spec.stdinPrompt, 'utf8');
    }

    let stderrTxt = '', stderrBuffer = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderrBuffer += chunk;
      const lines = stderrBuffer.split(/\r?\n/);
      stderrBuffer = lines.pop().slice(-65536);
      for (const line of [...lines, stderrBuffer]) if (line.trim()) observeFailure({stderr:line});
      if (stderrTxt.length < 8192) stderrTxt += chunk.slice(0, 8192 - stderrTxt.length);
    });

    let sessionId = null;
    let finalText = '';
    let structuredOut = null;
    const assistantTexts = [];
    const readCalls = new Map();
    const readOk = new Set();
    const otherTools = [];
    const errors = [], errors_info = [];
    let resultFault, firstFaultMs = null, resultSeen = false;
    function observeFailure(event) {
      if (resultFault?.reason === 'authFailed') return;
      const fault = serviceFailure(event);
      if (!fault.reason) return;
      firstFaultMs ??= Date.now() - t0;
      if (!resultFault || resultFault.reason === 'rateLimited' || fault.reason === 'authFailed') resultFault = fault;
      if (fault.reason === 'authFailed') {
        resultIsError = true;
        clearTimeout(timeoutTimer);
        killProcessTree(child);
        opts.onAuthFailed?.(fault);
      }
    }
    let resultIsError = false;
    let tReadsDone = null;
    let lastEvType = '';
    let tLastEv = 0;
    let thinkingChars = 0;

    let violation = null;
    function rejectTool(reason) {
      violation = reason;
      errors.push(reason);
      killProcessTree(child);
    }

    function toolUse(blk) {
      if (violation) return;
      const name = String(blk?.name || blk?.function?.name || '');
      const tool = name.toLowerCase().split(/__|[.:/]/).at(-1).replace(/[-_]/g, '');
      if (textOnly) {
        otherTools.push(name || 'tool');
        return rejectTool('text-only tool call');
      }
      if (readTools.has(tool)) {
        const tid = String(blk.id || blk.tool_call_id || '');
        try {
          let inp = blk.input ?? blk.arguments ?? blk.function?.arguments;
          if (typeof inp === 'string') inp = JSON.parse(inp);
          const paths = [inp.image_path, inp.file_path, inp.path, inp.imagePath, inp.filePath].filter(v => v != null);
          if (!paths.length || new Set(paths).size !== 1) throw Error();
          const fp = paths[0];
          // Keep the original path for the OS, including any symlink/.. components.
          const target = path.isAbsolute(fp) ? fp : workDir + path.sep + fp;
          const resolved = fs.realpathSync.native(target);
          const base = path.basename(resolved);
          if (path.dirname(resolved) !== realWorkDir || !expectedSet.has(base) ||
              base !== path.basename(fp) || !fs.lstatSync(target).isFile()) throw Error();
          readCalls.set(tid, base);
        } catch {
          otherTools.push('unselected page');
          rejectTool('unauthorized image path');
        }
        return;
      }
      otherTools.push(name || 'unknown');
      if (writeTool.test(tool) || commandTool.test(tool) || /^assistant(?:_a\d+)?$/.test(tag)) rejectTool('unauthorized tool call');
    }

    function handleLine(rawLine) {
      const line = rawLine.trim();
      if (!line) return;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return false;
      }
      if (!ev || resultFault?.reason === 'authFailed') return;
      if (counter.observe(ev)) cliContext.report({kind:'update',id,usage:counter.read()});
      if (violation) return;
      tLastEv = (Date.now() - t0) / 1000;
      if (ev.session_id && !sessionId) sessionId = String(ev.session_id);
      const et = ev.type;
      lastEvType = String(et || '');
      resultSeen ||= et === 'result';
      if (ev.errors_info) errors_info.push(...[ev.errors_info].flat());
      observeFailure(ev);
      if (resultFault?.reason === 'authFailed') return;
      if (et === 'tool_use' || et === 'tool_call') {
        toolUse(ev.tool_call || ev);
      } else if (et === 'assistant') {
        for (const call of Array.isArray(ev.message?.tool_calls) ? ev.message.tool_calls : []) toolUse(call);
        for (const blk of Array.isArray(ev.message?.content) ? ev.message.content : []) {
          const bt = blk?.type;
          if (bt === 'thinking') {
            thinkingChars += String(blk.thinking || blk.text || '').length;
          } else if (bt === 'tool_use' || bt === 'tool_call') {
            toolUse(blk);
          } else if (bt === 'text' && blk.text) {
            assistantTexts.push(blk.text);
          }
        }
      } else if (et === 'user') {
        for (const blk of Array.isArray(ev.message?.content) ? ev.message.content : []) {
          if (blk?.type === 'tool_result') {
            const tid = String(blk.tool_use_id || '');
            if (readCalls.has(tid) && !blk.is_error) {
              readOk.add(readCalls.get(tid));
              if (tReadsDone === null && expectedFiles.length && expectedFiles.every(f => readOk.has(f))) {
                tReadsDone = (Date.now() - t0) / 1000;
              }
            }
          }
        }
      } else if (et === 'result') {
        if (ev.session_id) sessionId = String(ev.session_id);
        if (ev.is_error || resultFault?.reason) {
          resultIsError = true;
          const errs = Array.isArray(ev.errors) && ev.errors.length ? ev.errors : [String(ev.result || 'result error')];
          errors.push(...errs);
        } else {
          if (ev.structured_output && typeof ev.structured_output === 'object' && !Array.isArray(ev.structured_output)) {
            structuredOut = ev.structured_output;
          }
          if (ev.result && typeof ev.result === 'object' && typeof ev.result.content === 'string') {
            finalText = ev.result.content;
          } else if (typeof ev.result === 'string') {
            finalText = ev.result;
          }
        }
      }
    }

    let stdoutBuf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdoutBuf += chunk;
      let nl;
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        handleLine(stdoutBuf.slice(0, nl));
        stdoutBuf = stdoutBuf.slice(nl + 1);
      }
      // Some fatal events are flushed without a newline before the CLI stalls.
      if (stdoutBuf.trimEnd().endsWith('}') && handleLine(stdoutBuf) !== false) stdoutBuf = '';
    });

    const onAbort = () => killProcessTree(child);
    if (cancelSignal) {
      if (cancelSignal.aborted) killProcessTree(child);
      else cancelSignal.addEventListener('abort', onAbort, { once: true });
    }
    let timedOut = false;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      errors.push(`timeout after ${timeoutSec.toFixed(0)}s`);
      killProcessTree(child);
    }, Math.max(1000, timeoutSec * 1000));
    const dirWatch = setInterval(() => {
      if (!fs.existsSync(workDir)) killProcessTree(child);
    }, 400);

    let finished = false;
    const finish = exitCode => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      clearInterval(dirWatch);
      if (cancelSignal) cancelSignal.removeEventListener('abort', onAbort);
      if (stdoutBuf.trim()) handleLine(stdoutBuf);

      const elapsed = (Date.now() - t0) / 1000;
      if (!finalText && !resultIsError && assistantTexts.length) {
        finalText = assistantTexts[assistantTexts.length - 1];
      }
      const missing = expectedFiles.filter(f => !readOk.has(f));

      const rc = violation || resultIsError || timedOut || cancelSignal?.aborted ? (exitCode || 1) : (exitCode ?? -1);
      const failure=violation?{rateLimited:false}:resultFault?.reason?resultFault:
        {...resultFault,...serviceFailure({errors,errors_info,stderr:stderrTxt,rc})};
      const usage=counter.read();
      if(spawned)cliContext.report({kind:'finish',id,usage,...failure,
        connected:failure.reason==='authFailed'?false:!rc&&!failure.reason&&sessionId?true:undefined});
      resolve(sanitize({
        rc:failure.reason?rc||1:rc, violation, usage, ...failure, errors_info,
        timedOut: timedOut && !failure.reason,
        firstFaultMs, resultSeen, exitCode, closeMs: Date.now() - t0,
        elapsed,
        sessionId,
        text: finalText,
        structured: structuredOut,
        missing,
        readOk: readOk.size,
        expected: expectedFiles.length,
        otherTools,
        errors,
        stderr: cliContext.removeSecret(stderrTxt).slice(0, 400),
        readsDoneSec: tReadsDone !== null ? Number(tReadsDone.toFixed(1)) : null,
        lastEv: `${lastEvType}@${tLastEv.toFixed(1)}s`,
        thinkingChars,
      },cliContext.removeSecret));
    };

    child.on('error', err => {
      errors.push(err.message || String(err));
      finish(-1);
    });
    child.on('close', code => finish(code));
  });
}

async function runCliLane(engine, workDir, prompt, expectedFiles, modelCliId, effort, timeoutSec, tag, logDir, cancelSignal, opts = {}) {
  const maxRlRetries = opts.maxRlRetries ?? 3;
  const priority = opts.priority ?? PRIO_PRIMARY;
  const idleOnly = Boolean(opts.idleOnly);
  const tOverall = Date.now();
  const deadlineMs = tOverall + timeoutSec * 1000;
  let lastRes = null;

  for (let attempt = 0; attempt <= maxRlRetries; attempt++) {
    const remSec = (deadlineMs - Date.now()) / 1000;
    if (remSec < 15 || cancelSignal?.aborted) break;
    let skippedIdle = false;
    const gotSlot = await acquireSlot(priority, deadlineMs - 10000, cancelSignal, workDir, idleOnly, () => {
      skippedIdle = true;
      opts.onIdleSkip?.();
    });
    if (!gotSlot) {
      const missed = !idleOnly && !cancelSignal?.aborted && Date.now() >= deadlineMs - 10000;
      return lastRes || { ...emptyErrorResult((Date.now() - tOverall) / 1000, expectedFiles, 'skipped or cancelled waiting slot'), timedOut: missed, skippedIdle };
    }
    let res;
    try {
      const effTimeout = (deadlineMs - Date.now()) / 1000;
      if (effTimeout < 10 || cancelSignal?.aborted) {
        return lastRes || { ...emptyErrorResult((Date.now() - tOverall) / 1000, expectedFiles, 'timeout waiting for a free slot'), timedOut: !cancelSignal?.aborted };
      }
      const attemptRun = runCliLaneOnce(
        engine, workDir, prompt, expectedFiles, modelCliId, effort,
        effTimeout, attempt ? `${tag}_a${attempt}` : tag, cancelSignal, opts
      );
      inflight.add(attemptRun);
      try { res = await attemptRun; } finally { inflight.delete(attemptRun); }
    } finally {
      releaseSlot();
    }
    if (logDir) {
      const failure = res.violation ? 'violation' : res.rateLimited ? 'rateLimit' : res.timedOut ? 'timeout' :
        cancelSignal?.aborted ? 'cancelled' : res.rc || !res.sessionId ? 'process' : res.missing.length ? 'missing' : null;
      writeDiagnostic(logDir, { engine, lane: laneSummary('cli', res, failure) });
    }
    lastRes = res;
    if (res.reason !== 'rateLimited' || attempt >= maxRlRetries || cancelSignal?.aborted) return res;

    const backoff = Math.min(30, 8 * (attempt + 1) + (hashTag(tag) % 5));
    log(`[${tag}] ⏳ 触发短时限流，退避 ${backoff.toFixed(1)}s 后重试 (${attempt + 1}/${maxRlRetries})...`);
    triggerGlobalBackoff(backoff * 0.7);
    const endSleep = Date.now() + backoff * 1000;
    while (Date.now() < endSleep && !cancelSignal?.aborted && fs.existsSync(workDir)) {
      await sleep(Math.min(300, endSleep - Date.now()));
    }
  }
  return lastRes || emptyErrorResult((Date.now() - tOverall) / 1000, expectedFiles, 'aborted');
}

module.exports = {
  PRIO_THIRD,
  PRIO_PRIMARY,
  PRIO_HEDGE,
  cleanupDiagnosticLogs,
  configureConcurrency,
  getMaxConcurrency,
  inRateLimitBackoff,
  triggerGlobalBackoff,
  acquireSlot,
  releaseSlot,
  buildCliLaunchSpec,
  isRateLimited, serviceFailure, drainUsage,
  runCliLane,
};
