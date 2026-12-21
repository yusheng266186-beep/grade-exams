'use strict';
// Stratified post-grading audit, with its own sampling and score-combination rules,
// plus single-paper slow retry (300s) for rare complex papers and anomaly image export (never auto-edits scores).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const scoring = require('./scoring.js');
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
  const rate = Math.min(1, Math.max(0.01, auditRate));
  const rank = r => hash(seed + '|' + r.id);
  const picked = new Map();
  const counts = [];
  for (const r of all.filter(x => x.sentinelFlag || x.thirdRated || x.mustReview)) picked.set(r.id, r);
  for (let i = 0; i < strataNames.length; i++) {
    const pool = all.filter(r => band(r.score, max) === i);
    const bandRate = i === 0 ? 1 : rate;
    const target = Math.ceil(Number((bandRate * pool.length).toFixed(10)));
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
  let status = gap === 0 ? '一致' : '相差不超过 2 分';
  if (gap > 2) status = '相差超过 2 分，请老师核实';
  else if (original === 0 && revScore > 0) status = '原来是 0 分，抽查有分，请老师核实';
  else if (itemGap >= 2) status = '同一步相差至少 2 分，请老师核实';
  else if (graded.sentinelFlag && !graded.needThird) status = '抽查时同一步相差至少 2 分，请老师核实';
  else if (origSentinel && !graded.needThird) status = '正式评分时同一步给分差距较大，请老师核实';
  return { graded, review, gap, itemGap, status };
}

function report(state) {
  const rows = state.rows;
  const waiting = r => ['未开始', '已送评'].includes(r.status);
  const flagged = r => !r.teacher && r.status.includes('核实');
  const pending = rows.filter(waiting).length;
  const checks = rows.filter(flagged).length;
  const list = [
    '# ' + state.question + ' · 抽查报告（满分 ' + state.max + ' 分）',
    '',
    '已阅 ' + (state.totalPool ?? rows.length) + ' 份，选出 ' + rows.length + ' 份抽查。已完成 ' + (rows.length - pending) + ' 份，' + checks + ' 份需要老师核实。',
    '',
    '抽查不会自动改分。' + (checks ? '请先对照原图、评分细则和下方的差异，再决定是否需要改分。' : '也可以到「成绩与复核」逐份查看原图和评分依据。'),
  ];
  if (pending) list.push('', '还有 ' + pending + ' 份未评完。回到原题点「开始或继续抽查」。');
  if (state.step) list.push('', '抽查给分规则　' + scoring.describe(state.mergeMode, state.step),
    '', '每个分数段至少抽查 ' + Math.round(state.auditRate * 100) + '%。零分卷、评过三次和同一步分差较大的卷全部检查。');
  if (state.reused) list.push('', '其中 ' + state.reused + ' 份沿用上次相同规则的抽查结果。');
  list.push('', '分差是原分和抽查分的差值，表中只显示相差多少分。第三次为空表示没有加评。');
  const clean = t => String(t ?? '').replace(/[\r\n|<>]/g, ' ').slice(0, 220);
  const isFinishedRow = x => !['未开始', '已送评'].includes(x.status) && !x.teacher;
  const sections = [
    ['需教师人工审核', flagged],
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
    list.push('| 答卷 | 原分 | 第一次 | 第二次 | 第三次 | 抽查分 | 分差 | 结论 | 各步得分和依据 |', '|---|---:|---:|---:|---:|---:|---:|---|---|');
    for (const x of group) {
      const g = x.graded;
      const results = [g?.a, g?.b, g?.c];
      const totals = results.map(r => r?.hold ? '未能判分' : r?.total ?? '—');
      const detail = [
        x.origPoints && '原来各步得分 ' + x.origPoints.join('、'),
        ...results.map((r, i) => r?.points && '第 ' + (i + 1) + ' 次 ' + r.points.join('、')),
        x.review?.note ?? x.reason,
        x.savedImage && '原图 ' + path.basename(x.savedImage),
      ].filter(Boolean).join('。');
      const status = x.teacher ? '老师定分 ' + x.teacher.score + ' 分' + (x.teacher.pending ? '，待核对' : '，已核对') : scoring.status(x.status);
      list.push('| ' + [x.label, x.score, ...totals, x.review?.total ?? '—', x.gap ?? '—', status, detail].map(clean).join(' | ') + ' |');
    }
  }
  list.push('', '## 每个分数段抽了多少份', '', '| 分数段 | 已阅份数 | 计划抽查比例 | 选中份数 |', '|---|---:|---:|---:|',
    ...state.counts.map(o => '| ' + [o.name, o.total, Math.round(o.rate * 100) + '%', o.selected].join(' | ') + ' |'));
  if (state.batches?.length) list.push('', '## 抽查用时', '', '| 批次 | 份数 | 评分秒数 | 评了三次 | 当时需要老师核实 |', '|---:|---:|---:|---:|---:|',
    ...state.batches.map(b => '| ' + [b.batchNo, b.count, b.seconds.toFixed(1), b.thirdCount, b.flaggedCount].join(' | ') + ' |'));
  return list.join('\n') + '\n';
}

async function audit({ dir, scope, all, activity, prepare, load, loadBatch, score, stop, log = console.log, policy, split = false, auditRate = 0.25, auditBatch = 12, chunkSize = 3, mergeMode = 'balanced', sentinelMode = 'third' }) {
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
  let state, prior;
  const options={auditRate,mergeMode,sentinelMode};
  if (fs.existsSync(file)) {
    const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
    const samePool=prev.policy===policy.id&&prev.digest===digest;
    if (samePool && scoring.sameAudit(prev,options)) {
      state = prev;
      state.batches ??= [];
      state.auditBatch = stepBatch;
      state.chunkSize = shardSize;
      state.mergeMode = mergeMode;
      state.sentinelMode = sentinelMode;
    } else if (samePool && !prev.rows.some(r=>r.teacher)) {
      // A new sample must not silently keep the previous settings or lose
      // its source report. Write the backup before replacing the live state.
      const archive=path.join(dir,scope+'-audit-'+crypto.randomUUID());
      fs.copyFileSync(file,archive+'.json',fs.constants.COPYFILE_EXCL);
      if(fs.existsSync(output))fs.copyFileSync(output,archive+'.md',fs.constants.COPYFILE_EXCL);
      prior=prev;
    } else if (prev.policy===policy.id && prev.totalPool && prev.totalPool < all.length && !prev.rows?.some(r => r.teacher)) {
      const arch = path.join(dir, scope + '-audit-partial-' + prev.totalPool + '.json');
      fs.renameSync(file, arch);
      log('检测到半程旧抽查（' + prev.totalPool + ' 份），已归档至 ' + path.basename(arch) + '，为当前 ' + all.length + ' 份启动全量抽查。');
    } else {
      throw Error('成绩清单已有变化，请人工对照上次抽查报告，不重复回评');
    }
  }
  if (!state) {
    const seed = prior?.seed || crypto.randomBytes(16).toString('hex');
    const previous = new Map(prior?.rows.map(r=>[r.id,r]));
    const sameRule = prior && scoring.sameAudit({...prior,auditRate},options);
    // Keep unresolved papers in view even when the new percentage is lower.
    const pool=prior?all.map(r=>previous.get(r.id)?.status.includes('核实')?{...r,mustReview:true}:r):all;
    const { counts, sample } = choose(pool, seed, max, auditRate);
    state = {
      max, question: policy.question, policy: policy.id, digest, seed, totalPool: all.length,
      auditRate, auditBatch: stepBatch, chunkSize: shardSize, mergeMode, sentinelMode, counts, batches: [],
      rows: sample.map(({ id, label, score: sc, origPoints, sentinelFlag }) => ({
        id, label, score: sc, origPoints: origPoints || null, sentinelFlag: !!sentinelFlag, status: '未开始',
      })),
    };
    if(sameRule){
      state.reused=0;
      state.rows=state.rows.map(row=>{
        const old=previous.get(row.id);
        if(!old||old.score!==row.score||!old.review||old.graded?.hold)return row;
        state.reused++;
        return {...old,label:row.label};
      });
    }
  }
  state.step = policy.step;
  // Read-only audit: safely reset interrupted in-flight rows back to pending instead of permanently failing them.
  let resumed = 0;
  for (const x of state.rows) {
    if (x.status === '已送评') {
      x.status = '未开始';
      resumed++;
    }
  }
  if (resumed) log('恢复上次中断的回评答卷 ' + resumed + ' 份，将重新盲评。');
  const byId = new Map(all.map(x => [x.id, x]));
  const pending = state.rows.filter(x => x.status === '未开始');
  activity?.begin('audit', pending.length);
  // Reusing a complete sample requires no model connection or test image.
  if (pending.length && prepare) await prepare();
  save();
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
  log('回评抽查完成 ' + state.rows.length + ' / ' + all.length + ' 份，请老师核实 ' + state.rows.filter(x => x.status.includes('核实')).length + ' 份。报告 ' + output);
  return state;
}

module.exports = { choose, compareGraded, representativeRater, audit, report, band };
