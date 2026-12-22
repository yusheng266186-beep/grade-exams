'use strict';
// Formal grading batch loop, lease budget control, incremental evalCache reuse, and O(N) post-submit verification.
const fs = require('node:fs');
const path = require('node:path');
const { screenAndGrade, ratingTimedOut } = require('./grading.cjs');
const { approved, draft, confirmAudit, hash } = require('./policy.cjs');
const { ledger, legacy, effectiveScore, effectiveTeacher, mergedAudit, pending: isPending, done: isDone, nextSize, target } = require('./records.cjs');
const { openEvalCache, imageKey } = require('./eval-cache.cjs');
const { mode, historical } = require('./scoring.js');
const { timing, downloadSeconds } = require('./timing.cjs');
const { audit, representativeRater, sameAuditConfig } = require('./audit.cjs');

// Only an in-process retry of the same unsubmitted batch can reuse the check.
const retries=new WeakMap();
const MAX_CONSECUTIVE_TIMEOUTS = 3;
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

async function run({ page, dir, score, limit, n, pilot, provider = pilot, lanes = pilot?.lanes ?? 8, split = false, until, leave, prepare, stop, pauseAfterBatch, log = console.log, chunkSize = 3, mergeMode = 'balanced', sentinelMode = 'third', auditRate = 0.25, auditOptions = {auditRate,mergeMode,sentinelMode}, sessionState = null, activity, keepTrialImages = false, auditAtLimit = false }) {
  const info = await page('info');
  const scope = info.scope;
  const call = (op, arg = {}) => page(op, { ...arg, scope, binding: info.binding });
  let policy;
  const check = () => {
    const current = limit === -2 ? draft(dir, info) : approved(dir, info);
    requireOk(!policy || policy.id === current.id, '评分标准已改变');
    policy = current;
    return policy;
  };
  const judge = (role, rows, signal, callOpts) => score(role, rows, signal, check(), callOpts);
  const journal = ledger(dir, scope);
  const { records, save } = journal;
  const pending = () => records.filter(isPending);
  const cache = path.join(dir, scope + '-originals');
  const auditBatch = Math.min(30, Math.max(1, Math.floor(lanes / 2)) * chunkSize);

  const auditFile = path.join(dir, scope + '-audit.json');
  const rawAudit = fs.existsSync(auditFile) ? JSON.parse(fs.readFileSync(auditFile,'utf8')) : null;
  const previous = mergedAudit(rawAudit, records);
  requireOk(!previous?.binding || previous.binding===info.binding, '抽查记录与教师身份不符。');
  const reviews = new Map(previous?.rows.map(x=>[x.id,x]));
  const confirmed = records.filter(isDone);
  const plans = confirmed.flatMap(b=>b.plan);
  const decision = p => effectiveTeacher(p,reviews.get(p.id));
  const effective = p => effectiveScore(p,reviews.get(p.id));
  const verifyConfirmed = his => {
    const marks = new Map(his.marks.map(m=>[m.id,m.score]));
    requireOk(his.scope===scope && his.binding===info.binding && marks.size===his.count && confirmed.every(b=>b.binding===his.binding && b.plan.every(p=>marks.get(p.id)===effective(p))) &&
      [...reviews.values()].every(r=>!r.teacher || marks.get(r.id)===effectiveScore(r,r)), '教师或已有成绩变动，请核对再继续');
  };
  if (plans.some(p=>decision(p)?.pending) || rawAudit?.rows.some(r=>r.teacher?.pending)) {
    requireOk(limit===-1,'老师改分待查回，请先核对提交，不会重交。');
    return require('./post-actions.cjs').teacher({dir,page:call,log,verifyOnly:true});
  }

  const post = async (his, prepareAudit) => {
    check();
    requireOk(his.count > 0 && his.marks.length === his.count, '平台上尚无已阅记录可供抽查');
    verifyConfirmed(his);
    if (limit === -2) confirmAudit(dir, policy);
    const index = new Map();
    for (const [j, b] of records.filter(isDone).entries()) {
      if (b.binding !== his.binding) continue;
      for (const [k, p] of b.plan.entries()) {
        const resItem = b.result?.[k];
        const origPoints = representativeRater(resItem)?.points ?? null;
        index.set(p.id, { ...p, originalScore:p.score, score:effective(p), teacher:decision(p), label: '第' + (j + 1) + '批–' + String(k + 1).padStart(2, '0'), origPoints, sentinelFlag: Boolean(resItem?.sentinelFlag), thirdRated: Boolean(resItem?.c) });
      }
    }
    const all = his.marks.map((m, i) => {
      const local = index.get(m.id);
      if (local && local.score === m.score) {
        return { ...m, originalScore:local.originalScore, teacher:local.teacher, label: local.label + '（平台#' + (i + 1) + '）', sha: local.sha, ext: local.ext, pages: local.pages || null, origPoints: local.origPoints, sentinelFlag: local.sentinelFlag, thirdRated: local.thirdRated };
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
            if (it?.ok && it.id===recs[origIdx].id && it.score===recs[origIdx].score && Array.isArray(it.pngs) && it.pngs.length && it.pngs.every(p => /^data:image\/(png|jpeg);base64,/.test(p))) {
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
    await audit({ dir, scope, all, records, activity, prepare: prepareAudit, load: loadImg, loadBatch, score: judge, stop, log, policy, split, ...auditOptions, auditBatch, chunkSize, provider });
  };

  const checksum = marks => hash(JSON.stringify([...marks].sort((x, y) => x.id.localeCompare(y.id))));
  const verify = async (waitForSync = false) => {
    const batches = pending();
    if (!batches.length) {
      verifyConfirmed(info);
      log('没有待核对的提交');
      return;
    }
    let his;
    let markMap;
    for (const delayMs of waitForSync ? [0, 550, 1400] : [0]) {
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
      his = await call('history');
      verifyConfirmed(his);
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
  mode(mergeMode);
  mode(auditOptions.mergeMode);
  if (limit > 0) requireOk(!confirmed.some(b=>b.plan.some((p,i)=>!decision(p) && historical(b.mergeMode,b.result?.[i]))), '历史单评成绩须先按新标准重评（revision）。');
  check();
  legacy(dir, info, records, policy);
  if (fs.existsSync(path.join(dir, scope + '-revision.json'))) throw Error('细则变更尚未处理完，输入 M 继续');
  const pendingAuditRow = r => ['未开始', '已送评'].includes(r.status);
  if (limit === -2) {
    return post(info,prepare);
  }

  const runtime = sessionState || { n, consecutiveTimeouts: 0, trialImages: new Set() };
  const curBatch = runtime.n ?? n;
  requireOk(Number.isInteger(curBatch) && curBatch >= 1 && curBatch <= 30, '批量须为 1 至 30 份');
  const markMap = new Map(info.marks.map(m => [m.id, m.score]));
  verifyConfirmed(info);
  const used = new Set(markMap.keys());
  const images = new Set(confirmed.flatMap(b => b.plan.map(r => r.imgKey || r.sha)));
  let count = info.count;
  let prior = info.checksum;
  const formal = limit > 0;
  if (info.total <= count) {
    if (formal && (!previous || (limit === Infinity && (previous.totalPool < count || previous.rows.some(pendingAuditRow)||!sameAuditConfig(dir,previous,policy,provider,auditOptions))))) {
      log('全部答卷已批完但尚未完成结卷抽查，自动进入抽查。');
      return post(info,prepare);
    }
    throw Error('本题已完成，不重复阅卷');
  }
  requireOk(pilot || (policy.source==='local' && info.demo===true), '请先设置试评份数，并完成一次试评。');
  if (pilot) {
    const driver = require('./pilot.cjs');
    driver.validate(pilot);
    requireOk((!policy.engine||pilot.engine===policy.engine)&&(!policy.cliId||pilot.cliId===policy.cliId)&&
      (!provider?.cliId||pilot.cliId===provider.cliId)&&(pilot.serviceRoute||'internal')===(policy.serviceRoute||'internal')&&
      pilot.chunk===chunkSize&&pilot.split===split&&pilot.model===policy.model&&pilot.effort===policy.effort&&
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
  let releaseTrial;
  const attemptKey=(start,checksum,size)=>hash(JSON.stringify([dir,info.scope,policy.id,pilot,size,goal,start,checksum]));
  if (formal && pilot) {
    const retry=retries.get(runtime);
    retries.delete(runtime);
    if (retry?.key===attemptKey(count,prior,curBatch)) releaseTrial=retry.releaseTrial;
    else releaseTrial=require('./pilot.cjs').guard({dir,info,policy,config:pilot,records,log});
  }
  // Both a slow rating and an expired pre-submit deadline leave this batch unsent.
  const ratingTimeout = cause => {
    const streak = (runtime.consecutiveTimeouts || 0) + 1;
    runtime.consecutiveTimeouts = streak;
    if (streak === 2 && curBatch > 1 && (!pilot || limit === Infinity)) {
      runtime.n = Math.ceil(curBatch / 2);
      log('连续两批超时，接下来每批最多领 ' + runtime.n + ' 份。');
    }
    if (pilot && limit === Infinity && streak < MAX_CONSECUTIVE_TIMEOUTS) {
      retries.set(runtime,{key:attemptKey(count,prior,runtime.n ?? curBatch),releaseTrial});
    }
    return Object.assign(Error('本批评分超时，未提交。重新核对进度后，仅复用同一评分设置下图像完全匹配的结果。'),
      { code: 'RATING_TIMEOUT', consecutiveTimeouts: streak, cause });
  };
  const planned = Math.min(goal - count, limit === Infinity ? Infinity : curBatch);
  const partialAudit = auditAtLimit === true && limit === Infinity && goal < info.total;
  activity?.begin('grading', planned, formal && (count + planned === info.total || partialAudit));
  try { if (prepare) await prepare(); }
  catch(e){ if(e.reason)releaseTrial?.(); throw e; }
  const ratings = formal ? openEvalCache(dir, scope, policy, 'formal', log, provider) : null;
  const max = formal ? limit : 1;

  for (let i = 1; i <= max && !stop.aborted; i++) {
    if (pauseAfterBatch?.()) {
      if (i === 1) releaseTrial?.();
      return { paused: true };
    }
    check();
    const size = nextSize(curBatch, goal - count, policy.source === 'istudyway');
    const batch = activity?.batch(count - info.count, size, i);
    const snap = await call('read', { n: size, timing: timing(size), first: i === 1, checksum: prior });
    try {
      stop.throwIfAborted();
      requireOk(snap.rows.length > 0 && snap.rows.length <= size && snap.count === count && count + snap.rows.length <= goal && !snap.rows.some(o => used.has(o.id)), '进度异常或重复答卷');
      const begin = Date.now();
      // Image transfer to the worker uses the same clock as the platform page.
      // Always leave the submission margin intact, even after a slow transfer.
      const { scoring, submit } = timing(size);
      const deadline = begin + Math.floor((scoring - downloadSeconds(snap, size, begin)) * 1000);
      const submitBy = deadline + (submit - scoring) * 1000;
      const rawBudget = deadline - begin;
      requireOk(Number.isFinite(rawBudget) && rawBudget >= 45000, '领卷后剩余时间不足 60 秒。本批未提交，请检查网络并减少每批份数。');
      batch?.received(snap.rows.length, limit !== Infinity, policy.source === 'istudyway' ? deadline : null);
      const rows = snap.rows.map((o, j) => {
        const pngs = Array.isArray(o.pngs) && o.pngs.length ? o.pngs : [o.png];
        const imgKey = imageKey(pngs);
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
        result = await screenAndGrade(rows, (role, group) => judge(role, group, signal, { phase: formal ? 'formal' : 'trial', deadlineMs: deadline, batchSize: size }), log, policy.limits, policy.step, split, {
          chunkSize,
          batchCap: curBatch,
          mergeMode, adaptive: policy.adaptive,
          sentinelMode,
          onRating: batch?.rating,
          ...ratings,
          signal,
        });
      } catch (e) {
        if(e.reason)releaseTrial?.();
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
        if (!stop.aborted && !e.paperId && !e.rateLimited && (expired || ratingTimedOut(e))) throw ratingTimeout(e);
        throw e;
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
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
        const ratings = r.a.total + ' / ' + r.b.total + ' / ' + (r.c?.total ?? '—');
        log(r.id + '　' + ratings + ' → ' + r.score + tag);
      }
      if (stop.aborted) break;
      if (Date.now() >= deadline) throw ratingTimeout();
      check();
      const record = { jobHash: info.jobHash, binding: info.binding, policy: policy.id, engine: policy.engine ?? provider?.engine, model: policy.model, effort: policy.effort,
        cliId: provider?.cliId ?? policy.cliId, serviceRoute: provider?.serviceRoute ?? policy.serviceRoute, mergeMode, sentinelMode, before: prior, time: new Date().toISOString(), state: formal ? '已发起待核' : '试评', start: count, plan, result, seconds };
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
        after = await call('submit', { lease: snap.lease, plan, start: count, n: size, deadline: submitBy });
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
      // A completed rating or a progress poll alone must never renew the retry budget.
      if (verified.count > count) runtime.consecutiveTimeouts = 0;
      batch?.saved();
      count = verified.count;
      prior = verified.checksum;
      plan.forEach(p => used.add(p.id));
      ratings.forget(rows);
      log('已核对进度 ' + count + ' / ' + info.total + '，剩余 ' + (info.total - count) + ' 份。');
      if (stop.aborted) break;
      if (pauseAfterBatch?.()) return { paused: true };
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

module.exports = { run, readCachedPages, MAX_CONSECUTIVE_TIMEOUTS };
