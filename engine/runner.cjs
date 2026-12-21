'use strict';
// Formal grading batch loop, 165s budget control, incremental evalCache reuse, and O(N) post-submit verification.
const fs = require('node:fs');
const path = require('node:path');
const { screenAndGrade, ratingTimedOut } = require('./grading.cjs');
const { approved, hash } = require('./policy.cjs');
const { ledger, legacy, pending: isPending, done: isDone, nextSize, target, save: atomicSave } = require('./records.cjs');
const { sameAudit } = require('./scoring.js');
const { audit, representativeRater } = require('./audit.cjs');

// Only an in-process retry of the same unsubmitted batch can reuse the check.
const retries=new WeakMap();
function requireOk(ok, msg) {
  if (!ok) throw Error(msg);
}

function readCachedPages(cache, rec) {
  const pageList = Array.isArray(rec.pages) && rec.pages.length ? rec.pages : (rec.sha ? [{ sha: rec.sha, ext: rec.ext }] : []);
  if (!pageList.length) return null;
  const out = [];
  for (const pg of pageList) {
    if (!pg.sha || !/^[a-f0-9]{64}$/.test(pg.sha)) return null;
    const f = path.join(cache, pg.sha + (pg.ext === '.jpg' ? '.jpg' : '.png'));
    if (!fs.existsSync(f)) return null;
    const img = fs.readFileSync(f);
    if (hash(img) !== pg.sha) return null;
    out.push('data:image/' + (img[0] === 0x89 ? 'png' : 'jpeg') + ';base64,' + img.toString('base64'));
  }
  return out;
}

async function run({ page, dir, score, limit, n, pilot, split = false, until, leave, prepare, stop, log = console.log, chunkSize = 3, mergeMode = 'balanced', sentinelMode = 'third', auditRate = 0.25, auditOptions = {auditRate,mergeMode,sentinelMode}, sessionState = null, activity, keepTrialImages = false, auditAtLimit = false }) {
  const info = await page('info');
  const scope = info.scope;
  const call = (op, arg = {}) => page(op, { ...arg, scope, binding: info.binding });
  let policy;
  const check = () => {
    const current = approved(dir, info);
    requireOk(!policy || policy.id === current.id, '评分标准已改变');
    policy = current;
    return policy;
  };
  const judge = (role, rows, signal, callOpts) => score(role, rows, signal, check(), callOpts);
  const journal = ledger(dir, scope);
  const { records, save } = journal;
  const pending = () => records.filter(isPending);
  const cache = path.join(dir, scope + '-originals');
  const evalCacheFile = path.join(dir, scope + '-eval-cache.json');
  const cacheTag = p => p.id + '|' + (p.model || '') + '|' + (p.effort || '');

  const loadEvalCache = p => {
    try {
      if (!fs.existsSync(evalCacheFile)) return new Map();
      const obj = JSON.parse(fs.readFileSync(evalCacheFile, 'utf8'));
      if (obj.cacheKey !== cacheTag(p)) return new Map();
      return new Map(Object.entries(obj.items || {}));
    } catch {
      return new Map();
    }
  };
  const saveEvalCache = (p, map) => {
    try {
      if (!map.size) {
        fs.rmSync(evalCacheFile, { force: true });
        return;
      }
      atomicSave(evalCacheFile, { cacheKey: cacheTag(p), policy: p.id, model: p.model, effort: p.effort, items: Object.fromEntries(map) });
    } catch (e) {
      log('⚠️ 本地评分缓存写入失败（不影响当前主流程）：' + e.message);
    }
  };

  const post = async (his, prepareAudit) => {
    check();
    requireOk(his.count > 0 && his.marks.length === his.count, '平台上尚无已阅记录可供抽查');
    const index = new Map();
    for (const [j, b] of records.filter(isDone).entries()) {
      if (b.policy !== policy.id && !(b.binding === his.binding && b.jobHash === his.jobHash)) continue;
      for (const [k, p] of b.plan.entries()) {
        const resItem = b.result?.[k];
        const origPoints = representativeRater(resItem)?.points ?? null;
        index.set(p.id, { ...p, label: '第' + (j + 1) + '批–' + String(k + 1).padStart(2, '0'), origPoints, sentinelFlag: Boolean(resItem?.sentinelFlag), thirdRated: Boolean(resItem?.c) });
      }
    }
    const all = his.marks.map((m, i) => {
      const local = index.get(m.id);
      if (local && local.score === m.score) {
        return { ...m, label: local.label + '（平台#' + (i + 1) + '）', sha: local.sha, ext: local.ext, pages: local.pages || null, origPoints: local.origPoints, sentinelFlag: local.sentinelFlag, thirdRated: local.thirdRated };
      }
      return { ...m, label: '平台已阅#' + (i + 1), sha: null, ext: null, pages: null, origPoints: null, sentinelFlag: false };
    });
    const loadImg = async r => {
      const localPages = readCachedPages(cache, r);
      if (localPages) return localPages;
      requireOk(policy.source === 'istudyway', '本地原图缓存缺失');
      const fetched = await call('fetchImage', { id: r.id });
      return fetched.pngs?.length ? fetched.pngs : [fetched.png];
    };
    // Batch loader: uses local full-page cache first, then fetches missing papers with ONE shared platform history() call.
    const loadBatch = async (recs, slice) => {
      const out = new Array(recs.length);
      const missingIdx = [];
      for (let idx = 0; idx < recs.length; idx++) {
        const localPages = readCachedPages(cache, recs[idx]);
        if (localPages) out[idx] = { ok: true, x: slice[idx], pngs: localPages };
        else missingIdx.push(idx);
      }
      if (missingIdx.length) {
        if (policy.source === 'istudyway') {
          const resp = await call('fetchImagesBatch', { ids: missingIdx.map(idx => recs[idx].id) });
          const items = resp?.items || [];
          missingIdx.forEach((origIdx, k) => {
            const it = items[k];
            if (it?.ok && Array.isArray(it.pngs) && it.pngs.length && it.pngs.every(p => /^data:image\/(png|jpeg);base64,/.test(p))) {
              out[origIdx] = { ok: true, x: slice[origIdx], pngs: it.pngs };
            } else {
              out[origIdx] = { ok: false, x: slice[origIdx] };
            }
          });
        } else {
          for (const origIdx of missingIdx) out[origIdx] = { ok: false, x: slice[origIdx] };
        }
      }
      return out;
    };
    await audit({ dir, scope, all, activity, prepare: prepareAudit, load: loadImg, loadBatch, score: judge, stop, log, policy, split, ...auditOptions, auditBatch: Math.max(1, Math.min(30, n || 12)), chunkSize });
  };

  const checksum = marks => hash(JSON.stringify([...marks].sort((x, y) => x.id.localeCompare(y.id))));
  const verify = async (waitForSync = false) => {
    const batches = pending();
    if (!batches.length) {
      log('没有待核对的提交');
      return;
    }
    let his;
    let markMap;
    for (const delayMs of waitForSync ? [0, 550, 1400] : [0]) {
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
      his = await call('history');
      markMap = new Map(his.marks.map(m => [m.id, m.score]));
      for (const b of pending()) {
        const planIds = new Set(b.plan.map(p => p.id));
        const before = his.marks.filter(m => !planIds.has(m.id));
        if (
          b.binding === his.binding &&
          before.length === b.start &&
          checksum(before) === b.before &&
          his.count === b.start + b.plan.length &&
          b.plan.every(p => markMap.get(p.id) === p.score)
        ) {
          b.state = '已核对';
          b.checkedAt = new Date().toISOString();
        }
      }
      if (!pending().length) break;
    }
    save();
    for (const b of pending()) {
      const missing = [], different = [];
      for (const [i, p] of b.plan.entries()) {
        if (!markMap.has(p.id)) missing.push(i + 1);
        else if (markMap.get(p.id) !== p.score) different.push(i + 1 + ' 号（预期 ' + p.score + '，查回 ' + markMap.get(p.id) + '）');
      }
      if (missing.length) log('本次提交中尚未查到的卷号 ' + missing.join('、'));
      if (different.length) log('本次提交中成绩不同的卷 ' + different.join('、'));
    }
    requireOk(!pending().length, '回执未完全匹配或既有记录变化，请核对，不自动重交');
    log('已查回并逐份核对 ' + batches.reduce((s, b) => s + b.plan.length, 0) + ' 份成绩');
    return his;
  };

  if (limit === -1) return verify();
  if (pending().length) {
    await verify();
    return;
  }
  check();
  legacy(dir, info, records, policy);
  if (fs.existsSync(path.join(dir, scope + '-revision.json'))) throw Error('细则变更尚未处理完，输入 M 继续');
  const pendingAuditRow = r => ['未开始', '已送评'].includes(r.status);
  if (limit === -2) {
    const previous = path.join(dir, scope + '-audit.json');
    if (fs.existsSync(previous)) {
      const st = JSON.parse(fs.readFileSync(previous, 'utf8'));
      if (st.rows?.some(r => r.teacher)) {
        requireOk(sameAudit(st,auditOptions),'有老师已定分的答卷。为保留老师的决定，本次未替换原抽查。');
        log('抽查已结束，教师裁定请选 T 核对。报告 ' + path.join(dir, scope + '-抽查.md'));
        return;
      }
    }
    return post(info,prepare);
  }

  const runtime = sessionState || { n, consecutiveTimeouts: 0, trialImages: new Set() };
  let curBatch = runtime.n ?? n;
  requireOk(Number.isInteger(curBatch) && curBatch >= 1 && curBatch <= 30, '批量须为 1 至 30 份');
  const confirmed = records.filter(isDone);
  requireOk(confirmed.every(b => b.policy === policy.id), '细则已调整，请先用 M 复评旧批次');
  const markMap = new Map(info.marks.map(m => [m.id, m.score]));
  requireOk(confirmed.every(b => b.binding === info.binding && b.plan.every(p => markMap.get(p.id) === p.score)), '教师或已有成绩变动，请核对再继续');
  const used = new Set(markMap.keys());
  const images = new Set(confirmed.flatMap(b => b.plan.map(r => r.imgKey || r.sha)));
  let count = info.count;
  let prior = info.checksum;
  const formal = limit > 0;
  const evalCache = formal ? loadEvalCache(policy) : new Map();
  if (info.total <= count) {
    const audFile = path.join(dir, scope + '-audit.json');
    const previous = fs.existsSync(audFile) ? JSON.parse(fs.readFileSync(audFile, 'utf8')) : null;
    if (formal && (!previous || (limit === Infinity && (previous.rows.some(pendingAuditRow)||!sameAudit(previous,auditOptions))))) {
      log('全部答卷已批完但尚未完成结卷抽查，自动进入抽查。');
      return post(info,prepare);
    }
    throw Error('本题已完成，不重复阅卷');
  }
  requireOk(pilot || (policy.source==='local' && info.demo===true), '请先设置试评份数，并完成一次试评。');
  if (pilot) {
    const driver = require('./pilot.cjs');
    driver.validate(pilot);
    requireOk(pilot.chunk===chunkSize&&pilot.split===split&&pilot.model===policy.model&&pilot.effort===policy.effort&&
      pilot.sentinel===sentinelMode&&JSON.stringify(pilot.mergeMode)===JSON.stringify(mergeMode)&&curBatch<=pilot.batch,
      '设置与当前批阅任务不一致，请重新试评。');
    if (!formal) return driver.trial({dir,info,policy,config:pilot,n:curBatch,call,judge,check,prepare,
      activity,stop,log,journal,images,used,readCachedPages});
  }
  const goal = target(info.total, { until, leave });
  if (count >= goal) {
    log('已达到停批目标 ' + goal + ' 份，没有领卷。');
    return;
  }
  const attemptKey=(start,checksum)=>hash(JSON.stringify([dir,info.scope,policy.id,pilot,curBatch,goal,start,checksum]));
  if (formal && pilot) {
    const retry=retries.get(runtime);
    retries.delete(runtime);
    if (retry!==attemptKey(count,prior)) require('./pilot.cjs').guard({dir,info,policy,config:pilot,records});
  }
  const planned = Math.min(goal - count, limit === Infinity ? Infinity : curBatch);
  const partialAudit = auditAtLimit === true && limit === Infinity && goal < info.total;
  activity?.begin('grading', planned, formal && (count + planned === info.total || partialAudit));
  if (prepare) await prepare();
  const max = formal ? limit : 1;

  for (let i = 1; i <= max && !stop.aborted; i++) {
    check();
    const size = nextSize(curBatch, goal - count, policy.source === 'istudyway');
    const batch = activity?.batch(count - info.count, size, i);
    const snap = await call('read', { n: size, first: i === 1, checksum: prior });
    try {
      stop.throwIfAborted();
      requireOk(snap.rows.length > 0 && snap.rows.length <= size && snap.count === count && count + snap.rows.length <= goal && !snap.rows.some(o => used.has(o.id)), '进度异常或重复答卷');
      const begin = Date.now();
      // Image transfer to the worker uses the same clock as the platform page.
      // Always leave the submission margin intact, even after a slow transfer.
      const deadline = Math.min(begin + snap.time * 1000, snap.expiresAt ?? Infinity) - 15000;
      const rawBudget = deadline - begin;
      requireOk(Number.isFinite(rawBudget) && rawBudget >= 45000, '领卷后剩余时间不足 60 秒。本批未提交，请检查网络并减少每批份数。');
      batch?.received(snap.rows.length, limit !== Infinity, policy.source === 'istudyway' ? deadline : null);
      const rows = snap.rows.map((o, j) => {
        const pngs = Array.isArray(o.pngs) && o.pngs.length ? o.pngs : [o.png];
        const imgKey = hash(pngs.map(x => x.split(',')[1]).join('|'));
        return { id: String(j + 1).padStart(2, '0'), png: pngs[0], pngs, imgKey };
      });
      const seenPool = formal ? images : new Set([...images, ...runtime.trialImages]);
      for (const row of rows) {
        requireOk(!seenPool.has(row.imgKey), '图片与本批或上一批完全相同，暂停核实');
        seenPool.add(row.imgKey);
        if (formal) images.add(row.imgKey);
        else runtime.trialImages.add(row.imgKey);
      }
      log('本批领到 ' + rows.length + ' 份，最多可用 ' + Math.floor(rawBudget / 1000) + ' 秒评分。');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), rawBudget);
      const signal = AbortSignal.any([stop, controller.signal]);
      let result;
      try {
        signal.throwIfAborted();
        result = await screenAndGrade(rows, (role, group) => judge(role, group, signal, { deadlineMs: deadline }), log, policy.limits, policy.step, split, {
          chunkSize,
          batchCap: curBatch,
          mergeMode,
          sentinelMode,
          onRating: batch?.rating,
          evalCache: formal ? evalCache : null,
          onCacheUpdate: formal ? () => saveEvalCache(policy, evalCache) : null,
        });
        if (formal) saveEvalCache(policy, evalCache);
      } catch (e) {
        if (formal) saveEvalCache(policy, evalCache);
        if (e.paperId) {
          const row = rows.find(x => x.id === e.paperId);
          if (row) {
            const pages = row.pngs?.length ? row.pngs : [row.png];
            const saved = [];
            for (let pi = 0; pi < pages.length; pi++) {
              const data = Buffer.from(pages[pi].split(',')[1], 'base64');
              const suf = pages.length === 1 ? '' : '-p' + (pi + 1);
              const file = path.join(dir, '待核实-' + hash(data).slice(0, 12) + suf + (data[0] === 0x89 ? '.png' : '.jpg'));
              fs.writeFileSync(file, data, { mode: 0o600 });
              saved.push(file);
            }
            log('本批尚未提交，原始卷号 ' + row.id + '，请核实 ' + saved.join(' , ') + '（重领时仅复用评分条件与图像都匹配的结果）');
          }
        }
        const expired = controller.signal.aborted && (e === controller.signal.reason || e.name === 'AbortError');
        if (!stop.aborted && (expired || ratingTimedOut(e))) {
          runtime.consecutiveTimeouts = (runtime.consecutiveTimeouts || 0) + 1;
          if (pilot && limit===Infinity) {
            if (runtime.consecutiveTimeouts>=2) throw Error('连续两批超时，已停止。请减少每批份数，再重新试评。');
            retries.set(runtime,attemptKey(count,prior));
          } else if (!pilot && runtime.consecutiveTimeouts >= 2 && curBatch > 1) {
            const nextN = Math.ceil(curBatch / 2);
            log('连续两批超时，接下来每批最多领 ' + nextN + ' 份。');
            curBatch = nextN;
            runtime.n = nextN;
            runtime.consecutiveTimeouts = 0;
          }
          throw Object.assign(Error('本批评分超时，未提交。重新核对进度后，仅复用同一评分设置下图像完全匹配的结果。'), { code: 'RATING_TIMEOUT', cause: e });
        }
        throw e;
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
      runtime.consecutiveTimeouts = 0;
      const seconds = (Date.now() - begin) / 1000;
      const plan = snap.rows.map(({ id, fingerprint }, j) => {
        const p = { id, fingerprint, score: result[j].score, imgKey: rows[j].imgKey };
        if (formal || keepTrialImages) {
          fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
          const pages = [];
          for (const rawPng of rows[j].pngs) {
            const img = Buffer.from(rawPng.split(',')[1], 'base64');
            const sha = hash(img);
            const ext = img[0] === 0x89 ? '.png' : '.jpg';
            fs.writeFileSync(path.join(cache, sha + ext), img, { mode: 0o600 });
            pages.push({ sha, ext });
          }
          p.sha = pages[0].sha;
          p.ext = pages[0].ext;
          if (pages.length > 1) p.pages = pages;
        }
        return p;
      });
      log('本批评分用时 ' + seconds.toFixed(1) + ' 秒。');
      for (const r of result) {
        const tag = r.sentinelFlag ? ' [分项哨兵]' : r.fromCache ? ' [缓存复用]' : '';
        log(r.id + '　' + r.a.total + ' / ' + r.b.total + ' / ' + (r.c?.total ?? '—') + ' → ' + r.score + tag);
      }
      if (stop.aborted) break;
      if (Date.now() >= deadline) throw Object.assign(Error('本批评分超时，未提交。请先核对进度。'), { code: 'RATING_TIMEOUT' });
      check();
      const record = { jobHash: info.jobHash, binding: info.binding, policy: policy.id, model: policy.model, effort: policy.effort, mergeMode, sentinelMode, before: prior, time: new Date().toISOString(), state: formal ? '已发起待核' : '试评', start: count, plan, result, seconds };
      records.push(record);
      save();
      if (!formal) {
        batch?.saved();
        log('试评结束，未填分');
        break;
      }
      stop.throwIfAborted();
      check();
      batch?.submitting();
      let after;
      try {
        after = await call('submit', { lease: snap.lease, plan, start: count, n: size, deadline });
      } catch (e) {
        if (e.notSent) {
          record.state = '未发出';
          save();
          throw Error('本批尚未提交。' + e.message);
        }
        log('提交未收到完整回执，正在查回。' + e.message);
      }
      if (after?.count === count + plan.length) {
        record.state = '进度更新待核';
        save();
      }
      batch?.verifying();
      const verified = await verify(policy.source === 'istudyway');
      batch?.saved();
      count = verified.count;
      prior = verified.checksum;
      plan.forEach(p => used.add(p.id));
      for (const row of rows) evalCache.delete(row.imgKey);
      saveEvalCache(policy, evalCache);
      log('已核对进度 ' + count + ' / ' + info.total + '，剩余 ' + (info.total - count) + ' 份。');
      if (stop.aborted) break;
      if (count === info.total) {
        await post(verified);
        break;
      }
      if (count >= goal) {
        log('已按目标停在 ' + count + ' 份，保留 ' + (info.total - count) + ' 份未阅。');
        if (partialAudit) {
          log('开始抽查已查回的答卷，不领取新卷，不改分。');
          await post(verified);
        }
        break;
      }
    } finally {
      await call('discard', { lease: snap.lease }).catch(() => {});
    }
  }
}

module.exports = { run, readCachedPages };
