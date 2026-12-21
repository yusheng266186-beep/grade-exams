'use strict';
// Stratified 20%-30% blind post-grading audit using the exact same A/B/C pipeline as formal grading,
// plus single-paper slow retry (300s) for rare complex papers and anomaly image export (never auto-edits scores).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { hash } = require('./policy.cjs');
const { save: writeJson } = require('./records.cjs');
const { screenAndGrade } = require('./grading.cjs');

const strataNames = ['零分', '非零且低于满分的 50%', '50%–80% 分段', '达到 80% 且未满分', '满分'];

function band(s, max) {
  if (!Number.isFinite(s) || s < 0 || s > max) throw Error('存在无效成绩');
  return s === 0 ? 0 : s < max * 0.5 ? 1 : s < max * 0.8 ? 2 : s < max ? 3 : 4;
}

function choose(all, seed, max, auditRate = 0.25) {
  if (!all.length || new Set(all.map(r => r.id)).size !== all.length) throw Error('记录为空或重复');
  const rate = Math.min(1, Math.max(0.05, auditRate));
  const rank = r => hash(seed + '|' + r.id);
  const picked = new Map();
  const counts = [];
  for (const r of all.filter(x => x.sentinelFlag)) picked.set(r.id, r);
  for (let i = 0; i < strataNames.length; i++) {
    const pool = all.filter(r => band(r.score, max) === i);
    const bandRate = i === 0 && pool.length <= 15 ? 1 : rate;
    const target = Math.ceil(bandRate * pool.length);
    const already = pool.filter(r => picked.has(r.id));
    const remainEligible = pool.filter(r => !picked.has(r.id)).sort((a, b) => rank(a).localeCompare(rank(b)));
    const added = remainEligible.slice(0, Math.max(0, target - already.length));
    for (const r of added) picked.set(r.id, r);
    counts.push({ name: strataNames[i], rate: bandRate, total: pool.length, target, selected: already.length + added.length });
  }
  const sample = [...picked.values()].sort((a, b) => hash('mix' + rank(a)).localeCompare(hash('mix' + rank(b))));
  return { counts, sample, rate };
}

function maxItemGap(origPts, revPts) {
  if (!Array.isArray(origPts) || !Array.isArray(revPts) || origPts.length !== revPts.length) return 0;
  return Math.max(...origPts.map((v, i) => Math.abs(v - revPts[i])));
}

function representativeRater(graded) {
  const cands = [graded?.c, graded?.a, graded?.b].filter(r => r && !r.hold && Array.isArray(r.points));
  if (!cands.length) return null;
  if (typeof graded?.score !== 'number') return cands[0];
  return cands.reduce((best, cur) => (Math.abs(cur.total - graded.score) < Math.abs(best.total - graded.score) ? cur : best));
}

function compareGraded(original, graded, origPoints = null, origSentinel = false) {
  if (!graded || graded.hold || graded.score == null) {
    const why = graded?.errorReason || '无法判读';
    return { graded: graded || null, review: null, gap: null, itemGap: null, status: '回评异常（' + why + '），请人工核实' };
  }
  const revScore = graded.score;
  const rep = representativeRater(graded);
  const revPoints = rep?.points || null;
  const note = rep?.note || graded.c?.note || graded.a?.note || graded.b?.note || '';
  const review = { total: revScore, points: revPoints, note };
  const gap = Math.abs(original - revScore);
  const itemGap = origPoints && revPoints ? maxItemGap(origPoints, revPoints) : 0;
  let status = gap === 0 ? '一致' : '差异在2分内';
  if (gap > 2) status = '实锤分差超过2分，请人工核实';
  else if (original === 0 && revScore > 0) status = '零分复核非零，请人工核实';
  else if (itemGap >= 2) status = '分项偏差≥2，请人工核实';
  else if (origSentinel && !graded.needThird) status = '正批分项哨兵标黄，请人工核实';
  return { graded, review, gap, itemGap, status };
}

function report(state) {
  const rows = state.rows;
  const pct = state.totalPool ? ((rows.length / state.totalPool) * 100).toFixed(1) + '%' : '—';
  const doneRows = rows.filter(r => r.graded || r.review);
  const batches = state.batches || [];
  const list = [
    '# ' + state.question + ' · 批后分层随机抽查与正批流程同口径回评报告（满分 ' + state.max + '）',
    '',
    '抽查总量：**' + rows.length + ' / ' + (state.totalPool || rows.length) + '**（占比 **' + pct + '**）。本次回评**完整复用正批评审流程**（尾数均分并发 A 正序一评 + B 倒序二评 + 总分差>2 或分项偏差≥2 哨兵自动三评 C + `' + (state.mergeMode || 'balanced') + '` 合分；极少数超时复杂卷自动单卷放宽至 300s 独立慢审），**绝不自动改分**，异常卷已导出原图交教师裁定。',
  ];
  if (batches.length) {
    const secs = batches.map(b => b.seconds).sort((a, b) => a - b);
    const avgSec = (secs.reduce((s, x) => s + x, 0) / secs.length).toFixed(1);
    const p95Sec = secs[Math.min(secs.length - 1, Math.floor(secs.length * 0.95))].toFixed(1);
    const maxSec = secs[secs.length - 1].toFixed(1);
    const ok165 = batches.filter(b => b.within165s).length;
    const totalThird = doneRows.filter(r => r.graded?.needThird).length;
    const thirdByTot = doneRows.filter(r => r.graded?.thirdReason === 'totGap').length;
    const thirdBySent = doneRows.filter(r => r.graded?.thirdReason === 'sentinel').length;
    const exactCnt = doneRows.filter(r => r.gap === 0 && !r.status.includes('核实')).length;
    const le1Cnt = doneRows.filter(r => r.gap != null && r.gap <= 1 && !r.status.includes('核实')).length;
    const le2Cnt = doneRows.filter(r => r.gap != null && r.gap <= 2 && !r.status.includes('核实')).length;
    const flagCnt = rows.filter(r => r.status.includes('核实')).length;
    list.push(
      '',
      '## 一、正批同口径压测与质量看板',
      '',
      '- **并发规格**：每批 `' + state.auditBatch + '` 份 / 常规每片 `' + state.chunkSize + '` 份并行双评（共 ' + batches.length + ' 批）',
      '- **纯评分耗时**：均值 **' + avgSec + 's** / P95 **' + p95Sec + 's** / 最慢 **' + maxSec + 's**；满足正批 165s 红线 **' + ok165 + ' / ' + batches.length + ' 批**',
      '- **双评三评统计**：已评 ' + doneRows.length + ' 份，三评触发 **' + totalThird + ' 份**（总分差>2 触发 ' + thirdByTot + ' 份，分项哨兵≥2 触发 ' + thirdBySent + ' 份）',
      '- **与平台原分一致性**：完全一致 **' + exactCnt + '** 份（' + (doneRows.length ? ((exactCnt * 100) / doneRows.length).toFixed(1) : '0') + '%）、分差 ≤1 分 **' + le1Cnt + '** 份（' + (doneRows.length ? ((le1Cnt * 100) / doneRows.length).toFixed(1) : '0') + '%）、分差 ≤2 分 **' + le2Cnt + '** 份（' + (doneRows.length ? ((le2Cnt * 100) / doneRows.length).toFixed(1) : '0') + '%）、需人工审核 **' + flagCnt + '** 份',
      '',
      '| 批次 | 份数 | 纯评分耗时 | 165s红线 | 三评触发 | 哨兵命中 | 需人工核实 |',
      '|---:|---:|---:|:---:|---:|---:|---:|',
      ...batches.map(b => '| 第' + b.batchNo + '批 | ' + b.count + ' | ' + b.seconds.toFixed(1) + 's | ' + (b.within165s ? '✅ 达标' : '⚠️ 超时') + ' | ' + b.thirdCount + ' | ' + b.sentinelCount + ' | ' + b.flaggedCount + ' |')
    );
  }
  list.push(
    '',
    '## 二、分层随机抽样覆盖',
    '',
    '| 分组 | 总卷数 | 目标比例 | 实际抽查 |',
    '|---|---:|---:|---:|',
    ...state.counts.map(o => '| ' + [o.name, o.total, Math.round(o.rate * 100) + '%', o.selected].join(' | ') + ' |')
  );
  if (state.policy) list.push('', '确认细则版本 `' + state.policy.slice(0, 12) + '`');
  const clean = t => String(t ?? '').replace(/[\r\n|<>]/g, ' ').slice(0, 220);
  const isFinishedRow = x => !['未开始', '已送评'].includes(x.status) && !x.teacher;
  const sections = [
    ['需教师人工审核（分差>2 / 零分非零 / 分项偏差≥2 / 哨兵待审 / 回评异常）', x => !x.teacher && x.status.includes('核实')],
    ['教师裁定记录', x => Boolean(x.teacher)],
    ['待评或中断记录', x => ['未开始', '已送评'].includes(x.status)],
    ['零分卷抽查记录（复核一致）', x => isFinishedRow(x) && x.score === 0 && !x.status.includes('核实')],
    ['其他抽查记录（差异 ≤ 2 分）', x => isFinishedRow(x) && x.score > 0 && !x.status.includes('核实')],
  ];
  for (const [name, pred] of sections) {
    const group = rows.filter(pred).sort((a, b) => (b.gap ?? 99) - (a.gap ?? 99) || a.score - b.score || a.label.localeCompare(b.label, 'zh-CN', { numeric: true }));
    list.push('', '## ' + name + '（' + group.length + ' 份）', '');
    if (!group.length) {
      list.push('无。');
      continue;
    }
    list.push('| 位置 | 原分 | 一评(A) | 二评(B) | 三评(C) | 回评合分 | 分差 | 结论 | 分项与依据 |', '|---|---:|---:|---:|---:|---:|---:|---|---|');
    for (const x of group) {
      const g = x.graded;
      const aStr = g?.a ? (g.a.hold ? 'HOLD' : String(g.a.total)) : '—';
      const bStr = g?.b ? (g.b.hold ? 'HOLD' : String(g.b.total)) : '—';
      const cStr = g?.c ? (g.c.hold ? 'HOLD' : String(g.c.total)) : '—';
      const revTot = x.review?.total ?? '—';
      const ptsInfo = [
        x.origPoints ? '原分项' + JSON.stringify(x.origPoints) : '',
        g?.a?.points ? 'A' + JSON.stringify(g.a.points) : '',
        g?.b?.points ? 'B' + JSON.stringify(g.b.points) : '',
        g?.c?.points ? 'C' + JSON.stringify(g.c.points) : '',
        x.review?.note ?? x.reason ?? '',
        x.savedImage ? '原图:' + path.basename(x.savedImage) : '',
      ].filter(Boolean).join(' | ');
      list.push('| ' + [x.label, x.score, aStr, bStr, cStr, revTot, x.gap ?? '—', x.status, ptsInfo].map(clean).join(' | ') + ' |');
    }
  }
  return list.join('\n') + '\n';
}

async function audit({ dir, scope, all, activity, load, loadBatch, score, stop, log = console.log, policy, split = false, auditRate = 0.25, auditBatch = 12, chunkSize = 3, mergeMode = 'balanced', sentinelMode = 'third' }) {
  if (!/^[a-z0-9-]{1,70}$/.test(scope)) throw Error('无法核对题目标识');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const max = policy.maxScore;
  const file = path.join(dir, scope + '-audit.json');
  const output = path.join(dir, scope + '-抽查.md');
  const reviewDir = path.join(dir, 'audit-review');
  const digest = hash(JSON.stringify(all.map(r => [r.id, r.score]).sort()));
  const save = () => {
    writeJson(file, state);
    fs.writeFileSync(output, report(state), { mode: 0o600 });
  };
  const stepBatch = Math.max(1, Math.min(30, auditBatch || 12));
  const shardSize = split ? 1 : chunkSize || 3;
  let state;
  if (fs.existsSync(file)) {
    const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (prev.policy === policy?.id && prev.digest === digest) {
      state = prev;
      state.batches ??= [];
      state.auditBatch = stepBatch;
      state.chunkSize = shardSize;
      state.mergeMode = mergeMode;
      state.sentinelMode = sentinelMode;
    } else if (prev.totalPool && prev.totalPool < all.length && !prev.rows?.some(r => r.teacher)) {
      const arch = path.join(dir, scope + '-audit-partial-' + prev.totalPool + '.json');
      fs.renameSync(file, arch);
      log('检测到半程旧抽查（' + prev.totalPool + ' 份），已归档至 ' + path.basename(arch) + '，为当前 ' + all.length + ' 份启动全量抽查。');
    } else {
      throw Error('成绩清单已有变化，请人工对照上次抽查报告，不重复回评');
    }
  }
  if (!state) {
    const seed = crypto.randomBytes(16).toString('hex');
    const { counts, sample } = choose(all, seed, max, auditRate);
    state = {
      max, question: policy.question, policy: policy.id, digest, seed, totalPool: all.length,
      auditRate, auditBatch: stepBatch, chunkSize: shardSize, mergeMode, sentinelMode, counts, batches: [],
      rows: sample.map(({ id, label, score: sc, origPoints, sentinelFlag }) => ({
        id, label, score: sc, origPoints: origPoints || null, sentinelFlag: !!sentinelFlag, status: '未开始',
      })),
    };
  }
  // Read-only audit: safely reset interrupted in-flight rows back to pending instead of permanently failing them.
  let resumed = 0;
  for (const x of state.rows) {
    if (x.status === '已送评') {
      x.status = '未开始';
      resumed++;
    }
  }
  if (resumed) log('恢复上次中断的回评答卷 ' + resumed + ' 份，将重新盲评。');
  save();
  const byId = new Map(all.map(x => [x.id, x]));
  const pending = state.rows.filter(x => x.status === '未开始');
  activity?.begin('audit', pending.length);
  if (!pending.length) {
    log('抽查已全部完成（' + state.rows.length + ' / ' + all.length + ' 份）。报告 ' + output);
    return state;
  }
  let batchNo = state.batches.length;
  for (let i = 0; i < pending.length; i += stepBatch) {
    stop.throwIfAborted();
    batchNo++;
    const slice = pending.slice(i, i + stepBatch);
    const batch = activity?.batch(i, slice.length, batchNo);
    let loadedList;
    if (typeof loadBatch === 'function') {
      loadedList = await loadBatch(slice.map(x => byId.get(x.id)), slice);
    } else {
      loadedList = new Array(slice.length);
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, slice.length) }, async () => {
          while (cursor < slice.length) {
            const idx = cursor++;
            const x = slice[idx];
            try {
              const loaded = await load(byId.get(x.id));
              const pngs = Array.isArray(loaded) ? loaded : [loaded];
              if (!pngs.length || !pngs.every(p => /^data:image\/(png|jpeg);base64,/.test(p))) throw Error('无图');
              loadedList[idx] = { ok: true, x, pngs };
            } catch {
              loadedList[idx] = { ok: false, x };
            }
          }
        })
      );
    }
    const group = [];
    const source = [];
    for (const item of loadedList) {
      if (item.ok) {
        source.push(item.x);
        group.push({ id: String(group.length + 1).padStart(2, '0'), png: item.pngs[0], pngs: item.pngs });
      } else {
        Object.assign(item.x, compareGraded(item.x.score, null), { reason: '原图缺失或校验失败，请查看平台原卷。' });
      }
    }
    stop.throwIfAborted();
    for (const x of source) x.status = '已送评';
    save();
    batch?.received(group.length);
    if (!group.length) { batch?.saved(); continue; }
    log('回评第 ' + batchNo + ' 批，' + group.length + ' 份（正批同款：常规每片 ' + shardSize + ' 份，尾数自动均分，合分 ' + mergeMode + '，哨兵 ' + sentinelMode + '）');
    const tGrade0 = Date.now();
    const signal = AbortSignal.any([stop, AbortSignal.timeout(195000)]);
    const slowAgent = (role, sub) => score(role, sub, AbortSignal.any([stop, AbortSignal.timeout(320000)]), { slowMode: true });
    let gradedList;
    try {
      gradedList = await screenAndGrade(group, (role, sub) => score(role, sub, signal), log, policy.limits, policy.step, split, {
        onRating: batch?.rating,
        chunkSize: shardSize,
        batchCap: stepBatch,
        mergeMode,
        sentinelMode,
        toleratePaperError: true,
        slowRetryOnTimeout: true,
        slowAgent,
        stop,
      });
    } catch (e) {
      for (const x of source) x.status = '未开始';
      save();
      throw Error('抽查中断（本批已重置为未开始，可直接续跑）：' + e.message);
    }
    const seconds = (Date.now() - tGrade0) / 1000;
    const within165s = seconds <= 165;
    let thirdCount = 0, sentinelCount = 0, holdCount = 0, flaggedCount = 0;
    log('回评第 ' + batchNo + ' 批完成，纯评分耗时 ' + seconds.toFixed(1) + ' 秒（正批 165s 红线：' + (within165s ? '✅ 达标' : '⚠️ 超时') + '）');
    for (const [j, g] of gradedList.entries()) {
      const x = source[j];
      const cmp = compareGraded(x.score, g, x.origPoints, x.sentinelFlag);
      Object.assign(x, cmp);
      if (g.needThird) thirdCount++;
      if (g.sentinelFlag) sentinelCount++;
      if (g.hold) holdCount++;
      const tag = cmp.status.includes('核实') ? ' ⚠️[' + cmp.status + ']' : g.slowRetried ? ' [慢审完成]' : g.sentinelFlag ? ' [分项哨兵]' : '';
      log('  ' + x.label + '　原分 ' + x.score + ' | A=' + (g.a?.total ?? 'H') + ' / B=' + (g.b?.total ?? 'H') + ' / C=' + (g.c?.total ?? '—') + ' → 合分 ' + (g.score ?? '—') + '（差 ' + (cmp.gap ?? '—') + '）' + tag);
      if (cmp.status.includes('核实')) {
        flaggedCount++;
        fs.mkdirSync(reviewDir, { recursive: true, mode: 0o700 });
        const pages = group[j].pngs?.length ? group[j].pngs : [group[j].png];
        const savedFiles = [];
        for (let pi = 0; pi < pages.length; pi++) {
          const data = Buffer.from(pages[pi].split(',')[1], 'base64');
          const suffix = pages.length === 1 ? '' : '-p' + (pi + 1);
          const imgFile = path.join(reviewDir, '待审-' + x.id.slice(0, 10) + '-原' + x.score + '回' + (g.score ?? 'X') + suffix + (data[0] === 0x89 ? '.png' : '.jpg'));
          fs.writeFileSync(imgFile, data, { mode: 0o600 });
          savedFiles.push(imgFile);
        }
        x.savedImage = savedFiles[0];
        if (savedFiles.length > 1) x.savedImages = savedFiles;
      }
    }
    state.batches.push({ batchNo, count: group.length, chunkSize: shardSize, seconds: Number(seconds.toFixed(1)), within165s, thirdCount, sentinelCount, holdCount, flaggedCount });
    save();
    batch?.saved();
  }
  log('回评抽查完成 ' + state.rows.length + ' / ' + all.length + ' 份，实锤需人工审核 ' + state.rows.filter(x => x.status.includes('核实')).length + ' 份。报告 ' + output);
  return state;
}

module.exports = { choose, compareGraded, representativeRater, audit, report, band };
