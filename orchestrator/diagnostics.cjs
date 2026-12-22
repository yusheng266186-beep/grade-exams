'use strict';
// Environment vision pre-check and gentle concurrency ladder probe (zero student data).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { PRIO_HEDGE, PRIO_PRIMARY, getMaxConcurrency, inRateLimitBackoff, runCliLane } = require('./cli-runner.cjs');
const { findBin, log, resolveNodeBin } = require('./config.cjs');
const { extractJsonObject } = require('./prompt-and-validate.cjs');
const { redact } = require('./diagnostic-logs.cjs');
const { makeSyntheticPng } = require('./synthetic.cjs');

const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));

async function cmdCheckEnv(engine, modelDisplay, modelCliId, effort, gradeCjs) {
  log(`=== 环境与主引擎预检 (engine=${engine}, model=${modelDisplay} [${modelCliId}], effort=${effort}) ===`);
  const nodeBin = resolveNodeBin(path.dirname(gradeCjs));
  const nodeV = execFileSync(nodeBin, ['-v'], { encoding: 'utf8' }).trim();
  const gradeV = execFileSync(nodeBin, [gradeCjs, '--version'], { encoding: 'utf8' }).trim();
  log(`Node: ${nodeV} (${nodeBin}) | Engine Script: ${gradeV}`);

  if (engine === 'doubao') {
    const bin = findBin('doubao') || 'doubao';
    const auth = spawnSync(bin, ['auth', 'status', '--verify'], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 20000,
      shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin),
    });
    log(auth.status === 0 ? '豆包账号已验证' : '豆包登录校验未通过');
    if (auth.status !== 0) {
      throw Object.assign(Error('豆包登录校验未通过，请先扫码登录。'),{reason:'authFailed'});
    }
  } else {
    const bin = findBin('codebuddy') || 'codebuddy';
    const ver = spawnSync(process.env.JW_CLI_ROOT ? nodeBin : bin, process.env.JW_CLI_ROOT ? [bin, '--version'] : ['--version'], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 15000,
      shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin),
    });
    log(`codebuddy version: ${String(ver.stdout || '').trim()}`);
  }

  const td = fs.mkdtempSync(path.join(os.tmpdir(), 'grade_v3_envcheck_'));
  try {
    const img = path.join(td, '01.png');
    makeSyntheticPng(img, '739');
    const toolHint = engine === 'codebuddy' ? 'ViewImage 工具' : 'Read 工具（若支持 thumbnail_size 请传 "full"）';
    const prompt = `请使用 ${toolHint}查看图片 ${img}，只输出 JSON：{"digits":"你看到的3个数字"}，严禁猜测。`;
    const r = await runCliLane(engine, td, prompt, ['01.png'], modelCliId, effort, 60, 'envcheck', null, new AbortController().signal);
    if(r.reason)throw Object.assign(Error('服务鉴权或额度检查未通过。'),{reason:r.reason,resetAt:r.resetAt});
    const parsed = r.structured || extractJsonObject(r.text);
    const digits = String(parsed?.digits ?? '').replace(/[^0-9]/g, '');
    const ok = r.rc === 0 && Boolean(r.sessionId) && r.missing.length === 0 && digits === '739';
    log(`合成图识图预检: ok=${ok} t=${r.elapsed.toFixed(1)}s read=${r.readOk}/1`);
    if (!ok) {
      throw Error(`所选引擎/模型 (${engine} / ${modelCliId} / ${effort}) 未通过合成图高清识图验证！`);
    }
    log('✅ 环境、登录态与高清看图预检全部通过！');
    return {engine,model:modelDisplay,effort,elapsed:r.elapsed};
  } finally {
    fs.rmSync(td, { recursive: true, force: true });
  }
}

async function cmdProbeConcurrency(engine, modelDisplay, modelCliId, effort, levels, chunkSize, outFile, opts = {}) {
  const laneTimeout = opts.laneTimeout ?? 110;
  const p95Limit = opts.p95Limit ?? 95;
  const hedgeAfter = opts.hedgeAfter ?? 60;
  const cooldownSec = opts.cooldownSec ?? 20;

  const cap = getMaxConcurrency();
  let effLevels = levels.filter(lvl => lvl <= cap);
  if (!effLevels.length) effLevels = [cap];
  if (effLevels.length < levels.length) {
    log(`⚠️ 已按当前 --max-concurrency ${cap} 裁剪探测档位：[${levels.join(',')}] → [${effLevels.join(',')}]（避免超出池上限造成假并发）`);
  }
  log(
    `=== 真实带图并发上限探测 (engine=${engine}, model=${modelCliId}, effort=${effort}, ` +
      `levels=[${effLevels.join(',')}], chunk=${chunkSize}, lane_timeout=${laneTimeout}s, p95_limit=${p95Limit}s, hedge=${hedgeAfter}s, cooldown=${cooldownSec}s) ===`
  );

  const results = [];
  let bestLevel = 0;
  let bestRow = null;

  for (let idxLvl = 0; idxLvl < effLevels.length; idxLvl++) {
    const lvl = effLevels[idxLvl];
    if (idxLvl > 0 && cooldownSec > 0) {
      log(`  [冷却] 等待 ${cooldownSec}s 释放上一档 RPM 滑动窗口，避免触发风控...`);
      await sleep(cooldownSec * 1000);
    }

    const td = fs.mkdtempSync(path.join(os.tmpdir(), `grade_v3_conc_${lvl}_`));
    try {
      const expectedCodes = ['739', '482', '615', '904'].slice(0, chunkSize);

      const checkProbeRes = (r, imgPaths) => {
        const parsed = r.structured || extractJsonObject(r.text);
        let exactOk = false;
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.items)) {
          const byFile = new Map();
          for (const it of parsed.items) {
            if (it && typeof it === 'object') {
              byFile.set(path.basename(String(it.file || '')), String(it.digits || '').replace(/[^0-9]/g, ''));
            }
          }
          exactOk = imgPaths.every(([fn, , code]) => byFile.get(fn) === code);
        }
        return [r.rc === 0 && Boolean(r.sessionId) && r.missing.length === 0 && exactOk, exactOk];
      };

      const runWorker = async w => {
        const wdir = path.join(td, `w${w}`);
        fs.mkdirSync(wdir, { recursive: true });
        const imgPaths = expectedCodes.map((code, idx) => {
          const fn = `${String(idx + 1).padStart(2, '0')}.png`;
          const fp = path.join(wdir, fn);
          makeSyntheticPng(fp, code);
          return [fn, fp, code];
        });
        const imgListTxt = imgPaths.map(([fn, fp]) => `- ${fn} (路径: ${fp})`).join('\n');
        const toolHint = engine === 'codebuddy' ? 'ViewImage 工具' : 'Read 工具（若支持 thumbnail_size 请传 "full"）';
        const prompt =
          `请使用 ${toolHint}一次性读取下列全部测试图片，` +
          '禁止调用 Bash。图中数字非常清晰，逐图识别 3 位数字并严格只输出 JSON（无需长篇推导）：' +
          '{"items":[{"file":"01.png","digits":"000"}]}\n' +
          imgListTxt;
        const expectedFns = imgPaths.map(([fn]) => fn);

        const acP = new AbortController();
        const acH = new AbortController();
        const tW0 = Date.now();
        let winner = null;
        let primaryRes = null;
        let primaryDone = false;
        let primaryRl = false;
        let hedged = false, hedgeAttempted = false, hedgeSkipped = false;
        let hedgeWon = false;

        let resolveWin;
        const winPromise = new Promise(r => { resolveWin = r; });

        const runLane = async (name, ac, toSec, prio, idleOnly) => {
          const r = await runCliLane(engine, wdir, prompt, expectedFns, modelCliId, effort, toSec, `c${lvl}_w${w}_${name}`, null, ac.signal, {
            maxRlRetries: 0,
            priority: prio,
            idleOnly,
            onSpawn: () => { if (name === 'hedge') hedged = true; },
            onIdleSkip: () => { hedgeSkipped = true; },
          });
          const [passed, exactOk] = checkProbeRes(r, imgPaths);
          r.passed = passed;
          r.visionOk = exactOk;
          if (name === 'primary') {
            primaryRes = r;
            primaryDone = true;
            primaryRl = Boolean(r.rateLimited);
          }
          if (passed && !winner) {
            r.wallWorker = (Date.now() - tW0) / 1000;
            winner = r;
            if (name === 'hedge') {
              hedgeWon = true;
              acP.abort();
            } else {
              acH.abort();
            }
            resolveWin(r);
          }
          return r;
        };

        const pPrimary = runLane('primary', acP, laneTimeout, PRIO_PRIMARY, false);
        let timer;
        try {
          await Promise.race([winPromise, pPrimary, new Promise(resolve => { timer = setTimeout(resolve, hedgeAfter * 1000); })]);
        } finally { clearTimeout(timer); }

        let pHedge = null;
        if (!winner && !primaryDone && !primaryRl && !inRateLimitBackoff()) {
          hedgeAttempted = true;
          const rem = Math.max(35, laneTimeout - (Date.now() - tW0) / 1000);
          pHedge = runLane('hedge', acH, rem, PRIO_HEDGE, true);
        }

        await pPrimary;
        if (pHedge) await pHedge;

        const win = winner || primaryRes;
        win.hedgeAttempted = hedgeAttempted;
        win.hedgeSkipped = hedgeSkipped;
        win.hedged = hedged;
        win.hedgeWon = hedgeWon;
        win.elapsedTotal = win.wallWorker ?? (Date.now() - tW0) / 1000;
        return win;
      };

      const t0 = Date.now();
      const laneRes = await Promise.all(Array.from({ length: lvl }, (_, i) => runWorker(i + 1)));
      const wall = (Date.now() - t0) / 1000;
      const sids = new Set(laneRes.map(r => r.sessionId).filter(Boolean));
      const okCnt = laneRes.filter(r => r.passed).length;
      const visCnt = laneRes.filter(r => r.visionOk).length;
      const fault=laneRes.find(r=>r.reason);
      if(fault)throw Object.assign(Error('并发测试遇到服务限制。'),{reason:fault.reason,resetAt:fault.resetAt});
      const rlCnt = laneRes.filter(r => r.rateLimited).length;
      const hedgedCnt = laneRes.filter(r => r.hedged).length;
      const hedgeWonCnt = laneRes.filter(r => r.hedgeWon).length;
      for (const r of laneRes) {
        if (!r.passed) {
          log(`    [fail detail] rc=${r.rc} rl=${r.rateLimited} t=${r.elapsedTotal.toFixed(1)}s reads_done=${r.readsDoneSec} missing=${JSON.stringify(r.missing)} err=${redact(JSON.stringify(r.errors)).slice(0,400)}`);
        }
      }
      const times = laneRes.map(r => r.elapsedTotal).sort((a, b) => a - b);
      const tMin = times[0];
      const tMed = times[Math.floor(times.length / 2)];
      const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
      const tMax = times[times.length - 1];
      const allOk = okCnt === lvl && sids.size === lvl;
      const estBatch = lvl >= 2 ? Math.min(30, Math.max(1, Math.floor(lvl / 2) * chunkSize)) : 1;
      const throughput = Number((estBatch / (wall / 60)).toFixed(1));
      const row = {
        concurrency: lvl,
        chunk_size: chunkSize,
        ok: okCnt,
        vision_ok: visCnt,
        rate_limited: rlCnt,
        unique_sessions: sids.size,
        hedge_attempted: laneRes.filter(r => r.hedgeAttempted).length,
        hedge_skipped: laneRes.filter(r => r.hedgeSkipped).length,
        hedged: hedgedCnt,
        hedge_won: hedgeWonCnt,
        wall_sec: Number(wall.toFixed(1)),
        min_sec: Number(tMin.toFixed(1)),
        med_sec: Number(tMed.toFixed(1)),
        p95_sec: Number(p95.toFixed(1)),
        max_sec: Number(tMax.toFixed(1)),
        all_passed: allOk,
        est_batch_size: estBatch,
        est_papers_per_min: throughput,
      };
      results.push(row);
      log(
        `  [并发=${String(lvl).padStart(2)}] 成功 ${okCnt}/${lvl} (识图 ${visCnt}/${lvl}, 限流 ${rlCnt}, 独立会话 ${sids.size}, 对冲 ${hedgedCnt}/胜出 ${hedgeWonCnt}) | ` +
          `总耗时 ${wall.toFixed(1)}s (min=${tMin.toFixed(1)}s / med=${tMed.toFixed(1)}s / P95=${p95.toFixed(1)}s / max=${tMax.toFixed(1)}s) | ` +
          `推算单批 ${estBatch} 份 (${throughput} 份/分)`
      );
      if (allOk && p95 <= p95Limit && wall <= laneTimeout + 10) {
        bestLevel = lvl;
        bestRow = row;
        if (estBatch >= 30) {
          log(`  ✅ 已覆盖平台单批最大 30 份满载所需并发 (${lvl} 路)，无需继续加压。`);
          break;
        }
      } else {
        log(`  ⚠️ 并发=${lvl} 触及安全上限（成功=${okCnt}/${lvl}, 限流=${rlCnt}, P95=${p95.toFixed(1)}s, 总耗时=${wall.toFixed(1)}s），停止继续加压。`);
        break;
      }
    } finally {
      fs.rmSync(td, { recursive: true, force: true });
    }
  }

  const recBatch = bestLevel >= 2 ? Math.min(30, Math.max(2, Math.floor(bestLevel / 2) * chunkSize)) : 0;
  const recHedge = Math.max(55, Math.min(80, Math.floor((bestRow ? bestRow.p95_sec : 45) * 1.4)));
  const report = {
    engine,
    model_display: modelDisplay,
    model_cli_id: modelCliId,
    effort,
    chunk_size: chunkSize,
    lane_timeout_sec: laneTimeout,
    p95_limit_sec: p95Limit,
    max_safe_concurrency: bestLevel,
    recommended_batch_size: recBatch,
    recommended_hedge_after_sec: recHedge,
    trials: results,
  };
  if (outFile) {
    fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
  }
  if (bestLevel < 2) {
    throw Error(`并发探测未通过任何可用档位（C_max=${bestLevel}），请先检查账号限流或网络状态。`);
  }
  log(`=== 探测结论: 最大安全并发 C_max=${bestLevel} → 推荐 --batch-size ${recBatch} --chunk-size ${chunkSize} --max-concurrency ${bestLevel} --hedge-after ${recHedge} ===`);
  return report;
}

module.exports = { cmdCheckEnv, cmdProbeConcurrency };
