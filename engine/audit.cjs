'use strict';
// Stratified post-grading audit, with its own sampling and score-combination rules,
// independent per-rating deadlines and resumable shard checkpoints (never auto-edits scores).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const scoring = require('./scoring.js');
const { hash } = require('./policy.cjs');
const { save: writeJson, mergedAudit, normalizeImages, pending: unverified, done } = require('./records.cjs');
const { openEvalCache, imageKey } = require('./eval-cache.cjs');
const { screenAndGrade, reviewAgent } = require('./grading.cjs');

const strataNames = ['零分', '非零且低于满分的 50%', '50%–80% 分段', '达到 80% 且未满分', '满分'];

const { band, queued } = require('./review.js');

function choose(all, seed, max, auditRate = 0.25, retained) {
  if (!all.length || new Set(all.map(r => r.id)).size !== all.length) throw Error('记录为空或重复');
  const rate = Math.min(1, Math.max(0.01, auditRate));
  const ranks = new Map(all.map(r => [r.id, hash(seed + '|' + r.id)]));
  const rank = r => ranks.get(r.id);
  const pools = strataNames.map(() => []);
  for (const r of all) pools[band(r.score, max)].push(r);
  const sample = [];
  const ordinary = pools.map(pool => pool.filter(r => {
    if (r.score !== 0 && !r.sentinelFlag && !r.thirdRated && !r.mustReview) return true;
    sample.push({ ...r, sampleType: 'mandatory' });
    return false;
  }));
  const mandatory = sample.length;
  const ordinaryTotal = all.length - mandatory;
  // One minimum per populated band. Allocate the remaining seats to the
  // largest proportional deficits, rounding up once for the entire pool.
  // Previously sampled ordinary papers occupy seats in their band, not
  // extra mandatory seats on top of the new random quota.
  const keep = r => Number(retained?.has(r.id) ?? false);
  const quotas = ordinary.map(list => Math.max(Number(list.length > 0), retained ? list.filter(keep).length : 0));
  const minimum = quotas.reduce((a,b) => a + b, 0);
  const random = Math.max(minimum, Math.ceil(Number((rate * ordinaryTotal).toFixed(10))));
  for (let n = minimum; n < random; n++) {
    let best = -1, deficit = -Infinity;
    ordinary.forEach((list, i) => {
      const gap = rate * list.length - quotas[i];
      if (list.length > quotas[i] && gap > deficit) { best = i; deficit = gap; }
    });
    quotas[best]++;
  }
  const counts = ordinary.map((list, i) => {
    const total = pools[i].length, required = total - list.length;
    const selected = required + quotas[i];
    list.sort((a,b) => keep(b)-keep(a) || rank(a).localeCompare(rank(b)));
    for (const r of list.slice(0, quotas[i])) sample.push({ ...r, sampleType: 'random' });
    return { name: strataNames[i], rate: i === 0 ? 1 : rate, total, mandatory: required,
      ordinary: list.length, random: quotas[i], target: selected, selected };
  });
  for (const r of sample) ranks.set(r.id, hash('mix' + rank(r)));
  sample.sort((a, b) => rank(a).localeCompare(rank(b)));
  return { counts, sample, rate, mandatory, random, ordinaryTotal };
}

function representativeRater(graded) {
  const cands = [graded?.c, graded?.a, graded?.b].filter(r => r && !r.hold && Array.isArray(r.points));
  if (!cands.length) return null;
  if (typeof graded?.score !== 'number') return cands[0];
  return cands.reduce((best, cur) => (Math.abs(cur.total - graded.score) < Math.abs(best.total - graded.score) ? cur : best));
}

function compareGraded(original, graded, origPoints = null, origSentinel = false, maxScore = null, limits = null) {
  if (!Number.isFinite(original) || original < 0) throw Error('原分无效');
  if (graded?.hold || graded?.equalGaps) {
    const why = graded.errorReason || '无法判读';
    return { graded, review: null, gap: null, itemGap: null, reasons: [graded.hold ? 'hold' : 'equalGaps'], status: '回评异常（' + why + '），请人工核实' };
  }
  const revScore = graded?.score;
  if (!Number.isFinite(revScore) || revScore < 0) throw Error('抽查分无效');
  const rep = representativeRater(graded);
  const revPoints = rep?.points || null;
  const note = rep?.note || graded.c?.note || graded.a?.note || graded.b?.note || '';
  const review = { total: revScore, points: revPoints, note };
  const gap = Math.abs(original - revScore);
  const th = scoring.questionThresholds(maxScore, limits);
  const { gap: itemGap, limit } = scoring.compareItems(origPoints, revPoints, th);
  const reasons = [];
  let status = gap === 0 ? '一致' : '相差不超过 ' + th.thirdGap + ' 分';
  function flag(reason, message) {
    if (!reasons.length) status = message + '，请老师核实';
    reasons.push(reason);
  }
  if ((original === 0) !== (revScore === 0)) flag('zeroFlip', original === 0 ? '原来是 0 分，抽查有分' : '原来有分，抽查为 0 分');
  if (gap > th.thirdGap) flag('scoreGap', '相差超过 ' + th.thirdGap + ' 分');
  if (limit) flag('itemGap', '同一步相差至少 ' + limit + ' 分');
  if (graded.sentinelFlag && !graded.needThird) {
    const diff = scoring.compareItems(graded.a?.points, graded.b?.points, th);
    flag('auditSentinel', '抽查时同一步相差至少 ' + (diff.limit ?? th.itemGap) + ' 分');
  }
  if (origSentinel && !graded.needThird) flag('formalSentinel', '正式评分时同一步给分差距较大');
  return { graded, review, gap, itemGap, status, reasons };
}

function auditSource(policy, provider) {
  return {
    engine: provider?.engine ?? policy.engine ?? null,
    model: policy.model ?? null, effort: policy.effort ?? null,
    cliId: provider?.cliId ?? policy.cliId ?? null,
    serviceRoute: provider?.serviceRoute ?? policy.serviceRoute ?? 'internal',
  };
}

function sameAuditConfig(dir, prev, policy, provider, options) {
  if (!scoring.sameAudit(prev, options)) return false;
  // Older reports keep the service only in the policy receipt. The original
  // policy hash also included the formal merge rule, which can now be independent.
  if (!prev.jobHash && prev.policy !== policy.id) return false;
  const receipt = path.join(dir, prev.policy + '-confirmed.json');
  const old = !Object.hasOwn(prev,'engine') && /^[a-f0-9]{64}$/.test(prev.policy) && fs.existsSync(receipt)
    ? JSON.parse(fs.readFileSync(receipt, 'utf8')) : prev;
  return scoring.sameAuditSource(old,{...auditSource(policy,provider),jobHash:policy.jobHash});
}

function report(state, records = []) {
  const rows = mergedAudit(state,records).rows;
  const maxScore = state.adaptive === false ? null : state.max;
  const { thirdGap } = scoring.thresholds(maxScore);
  const single = scoring.isSingle(state.mergeMode);
  const waiting = queued;
  const flagged = r => !r.teacher && r.status.includes('核实');
  const pending = rows.filter(waiting).length;
  const checks = rows.filter(flagged).length;
  const clean = t => String(t ?? '').replace(/[\r\n|<>]/g, ' ').slice(0, 220);
  const list = [
    '# ' + state.question + ' · 抽查报告（满分 ' + state.max + ' 分）',
    '',
    ['engine','model','effort','cliId','serviceRoute'].map(k => k + ' = ' + clean(state[k] ?? '未记录')).join('　'),
    '',
    '已阅 ' + (state.totalPool ?? rows.length) + ' 份，选出 ' + rows.length + ' 份抽查。已完成 ' + (rows.length - pending) + ' 份，' + checks + ' 份需要老师核实。',
    '',
    '抽查不会自动改分。' + (checks ? '请先对照原图、评分细则和下方的差异，再决定是否需要改分。' : '也可以到「成绩与复核」逐份查看原图和评分依据。'),
  ];
  if (pending) list.push('', '还有 ' + pending + ' 份未评完。回到原题点「开始或继续抽查」。');
  if (state.step) list.push('', '抽查给分规则　' + scoring.describeHistory(state.mergeMode, null, state.step, maxScore),
    '', state.sampling
      ? '必查 ' + state.sampling.mandatory + ' 份（含零分、三评、分项差异、补查时保留的定分卷和待核实卷）。另从 ' + state.sampling.ordinaryTotal + ' 份普通卷中按 ' + Math.round(state.auditRate * 100) + '% 分层随机抽取 ' + state.sampling.random + ' 份，每个非空分段至少 1 份。'
      : '原抽查比例 ' + Math.round(state.auditRate * 100) + '%。零分卷、评过三次和同一步分差较大的卷全部检查。');
  if (state.reused) list.push('', '其中 ' + state.reused + ' 份沿用上次相同规则的抽查结果。');
  list.push('', '分差是原分和抽查分的差值，表中只显示相差多少分。' + (single ? '' : '第三次为空表示没有加评。'));
  const isFinishedRow = x => !['未开始', '已送评'].includes(x.status) && !x.teacher;
  const sections = [
    ['需教师人工审核', flagged],
    ['教师裁定记录', x => Boolean(x.teacher)],
    ['待评或中断记录', x => ['未开始', '已送评'].includes(x.status)],
    ['零分卷抽查记录（复核一致）', x => isFinishedRow(x) && x.score === 0 && !x.status.includes('核实')],
    ['其他抽查记录（差异 ≤ ' + thirdGap + ' 分）', x => isFinishedRow(x) && x.score > 0 && !x.status.includes('核实')],
  ];
  for (const [name, pred] of sections) {
    const group = rows.filter(pred).sort((a, b) => (b.gap ?? 99) - (a.gap ?? 99) || a.score - b.score || a.label.localeCompare(b.label, 'zh-CN', { numeric: true }));
    list.push('', '## ' + name + '（' + group.length + ' 份）', '');
    if (!group.length) {
      list.push('无。');
      continue;
    }
    if (single) list.push('| 答卷 | 原分 | 抽查分 | 分差 | 结论 | 各步得分和依据 |', '|---|---:|---:|---:|---|---|');
    else list.push('| 答卷 | 原分 | 第一次 | 第二次 | 第三次 | 抽查分 | 分差 | 结论 | 各步得分和依据 |', '|---|---:|---:|---:|---:|---:|---:|---|---|');
    for (const x of group) {
      const g = x.graded;
      const results = [g?.a, g?.b, g?.c];
      const totals = single ? [] : results.map(r => r?.hold ? '未能判分' : r?.total ?? '—');
      const detail = [
        x.sampleType === 'mandatory' ? '必查' : x.sampleType === 'random' ? '普通卷随机抽取' : '',
        x.teacher && !/^(?:教师(?:已)?核定|老师已定分)/.test(x.status) && '抽查结论 '+scoring.status(x.status),
        x.origPoints && '原来各步得分 ' + x.origPoints.join('、'),
        ...results.map((r, i) => r?.points && '第 ' + (i + 1) + ' 次 ' + r.points.join('、')),
        x.review?.note ?? x.reason,
        x.savedImage && '原图 ' + path.posix.basename(x.savedImage.replaceAll('\\', '/')),
      ].filter(Boolean).join('。');
      const status = !x.teacher ? scoring.status(x.status) : x.teacher.pending
        ? '仍为 '+(x.teacher.old??x.score)+' 分，拟定 '+x.teacher.score+' 分待查回'
        : (x.status==='老师已定分'?'老师已定分 ':'老师定分 ')+x.teacher.score+' 分，已核对';
      list.push('| ' + [x.label, x.score, ...totals, x.review?.total ?? '—', x.gap ?? '—', status, detail].map(clean).join(' | ') + ' |');
    }
  }
  if (state.sampling) list.push('', '## 每个分数段抽了多少份', '', '| 分数段 | 已阅份数 | 必查 | 普通卷 | 随机抽取 | 合计 |', '|---|---:|---:|---:|---:|---:|',
    ...(state.counts || []).map(o => '| ' + [o.name, o.total, o.mandatory, o.ordinary, o.random, o.selected].join(' | ') + ' |'));
  else list.push('', '## 每个分数段抽了多少份', '', '| 分数段 | 已阅份数 | 计划抽查比例 | 选中份数 |', '|---|---:|---:|---:|',
    ...(state.counts || []).map(o => '| ' + [o.name, o.total, Math.round(o.rate * 100) + '%', o.selected].join(' | ') + ' |'));
  if (state.batches?.length) list.push('', '## 抽查用时', '', '| 批次 | 份数 | 评分秒数 | 评了三次 | 当时需要老师核实 |', '|---:|---:|---:|---:|---:|',
    ...state.batches.map(b => '| ' + [b.batchNo, b.count, b.seconds.toFixed(1), b.thirdCount, b.flaggedCount].join(' | ') + ' |'));
  return list.join('\n') + '\n';
}

async function audit({ dir, scope, all, records = [], activity, prepare, load, loadBatch, score, stop, log = console.log, policy, provider, split = false, auditRate = 0.25, auditBatch = 12, chunkSize = 3, mergeMode = 'balanced', sentinelMode = 'third' }) {
  scoring.mode(mergeMode);
  if (!/^[a-z0-9-]{1,70}$/.test(scope)) throw Error('无法核对题目标识');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const max = policy.maxScore;
  const file = path.join(dir, scope + '-audit.json');
  const output = path.join(dir, scope + '-抽查.md');
  const reviewDir = path.join(dir, 'audit-review');
  if (records.some(unverified) || fs.existsSync(path.join(dir, scope + '-revision.json')))
    throw Error('请先核对提交或完成上次重评、重算。');
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const confirmed = records.filter(done);
  if (policy.scope && policy.scope !== scope || confirmed.some(b=>b.binding!==policy.binding) ||
      (prev?.binding && prev.binding!==policy.binding) || (prev?.question && prev.question!==policy.question) ||
      (prev?.max!=null && prev.max!==max))
    throw Error('抽查记录与当前教师、题目或满分不符。');
  if (all.some(r=>r.teacher?.pending) || prev?.rows.some(r=>r.teacher?.pending) || confirmed.some(b=>b.plan.some(p=>p.teacher?.pending)))
    throw Error('有老师定分待查回，请先核对提交，再补查剩余答卷。');
  const previous = new Map(prev?.rows.map(r=>[r.id,r]));
  const decisions = new Map(confirmed.flatMap(b=>b.plan.filter(p=>p.teacher).map(p=>[p.id,p.teacher])));
  const pool = all.map(r=>{
    const teacher = decisions.get(r.id) ?? r.teacher ?? previous.get(r.id)?.teacher;
    if (!teacher) return r;
    if (teacher.score !== r.score) throw Error('老师定分与已阅成绩不符，请先核对提交。');
    return {...r,teacher,mustReview:true};
  });
  const byId = new Map(pool.map(x => [x.id, x]));
  const poolKey = items => hash(JSON.stringify(items.map(r => [r.id, r.score]).sort()));
  const digest = poolKey(pool);
  const originals = pool.map(r=>({id:r.id,score:r.teacher ? r.originalScore??previous.get(r.id)?.score??r.score : r.score}));
  const originalDigest = poolKey(originals);
  const save = () => {
    writeJson(file, state);
    fs.writeFileSync(output, report(state, records), { mode: 0o600 });
  };
  const stepBatch = Math.max(1, Math.min(30, auditBatch || 12));
  const shardSize = split ? 1 : chunkSize || 3;
  let state, reuse = false;
  const options={auditRate,mergeMode,sentinelMode};
  if (prev) {
    normalizeImages(prev.rows);
    const partial = prev.totalPool > 0 && prev.totalPool < pool.length;
    const matches = (current, original) => prev.digest === current || (prev.originalDigest ?? prev.digest) === original;
    let valid = matches(digest,originalDigest);
    if (partial && prev.poolIds) {
      const known = new Set(prev.poolIds);
      const inPrevious = r=>known.has(r.id);
      valid = matches(poolKey(pool.filter(inPrevious)), poolKey(originals.filter(inPrevious)));
    } else if (partial || !prev.digest && prev.rows.length===pool.length) {
      // Old partial reports only identify the selected papers.
      valid = prev.rows.every(r=>byId.get(r.id)?.teacher || byId.get(r.id)?.score===r.score);
    }
    if (!valid || previous.size!==prev.rows.length || prev.rows.some(r=>!byId.has(r.id)))
      throw Error('成绩清单已有变化，请人工对照上次抽查报告，不重复回评');
    reuse = !partial && sameAuditConfig(dir, {...prev,auditRate}, policy, provider, options);
    if (reuse && prev.auditRate===auditRate) {
      state = {...prev, batches:prev.batches??[], auditBatch:stepBatch, chunkSize:shardSize};
      state.rows = prev.rows.map(r=>{
        const teacher = byId.get(r.id).teacher;
        return teacher ? {...r,teacher} : r;
      });
      // A direct correction overlays the original report without rewriting its evidence.
      if (prev.engine !== undefined && !state.rows.some(r=>queued(r)||retryableFailure(r))) {
        fs.writeFileSync(output,report(state),{mode:0o600});
        activity?.begin('audit',state.rows.length,false,state.rows.length);
        log('抽查已全部完成（'+state.rows.length+' / '+all.length+' 份）。报告 '+output);
        return state;
      }
    } else {
      const stem = path.join(dir, scope + '-audit-' + (partial?'partial-'+prev.totalPool:crypto.randomUUID()));
      const archive = fs.existsSync(stem+'.json') ? stem+'-'+crypto.randomUUID() : stem;
      fs.copyFileSync(file,archive+'.json',fs.constants.COPYFILE_EXCL);
      if(fs.existsSync(output))fs.copyFileSync(output,archive+'.md',fs.constants.COPYFILE_EXCL);
      if(partial)log('已归档半程抽查（'+prev.totalPool+' 份），将抽查当前已阅的 '+pool.length+' 份答卷。');
    }
  }
  if (!state) {
    const seed = reuse && prev.seed || crypto.randomBytes(16).toString('hex');
    const candidates = pool.map(r=>previous.get(r.id)?.status?.includes('核实') ? {...r,mustReview:true} : r);
    // Lowering the percentage never discards completed reviews. Queued papers
    // only need to keep their seats if the sample is being expanded.
    const retained = reuse ? new Set(prev.rows.filter(r=>auditRate>prev.auditRate || !queued(r)&&!retryableFailure(r)).map(r=>r.id)) : null;
    const { counts, sample, mandatory, random, ordinaryTotal } = choose(candidates, seed, max, auditRate, retained);
    let reused = 0;
    const rows = sample.map(({ id, label, score, origPoints, sentinelFlag, thirdRated, sampleType, teacher }) => {
      const old = previous.get(id);
      if (reuse && old && (teacher || old.score===score && !queued(old) && !retryableFailure(old))) {
        reused++;
        return {...old,label,sampleType,...(teacher?{teacher}:{})};
      }
      return {id,label,sampleType,score,origPoints:origPoints||null,sentinelFlag:!!sentinelFlag,thirdRated:!!thirdRated,
        ...(teacher ? {teacher,status:'老师已定分'} : {status:'未开始'})};
    });
    state = {
      originalDigest, max, question: policy.question, policy: policy.id, digest, seed, totalPool: pool.length,
      poolIds:pool.map(r=>r.id), ...options, auditBatch: stepBatch, chunkSize: shardSize, counts, batches: [],
      sampling: { mandatory, random, ordinaryTotal }, rows, ...(reuse?{reused}:{}),
    };
  }
  Object.assign(state, auditSource(policy,provider), {binding:policy.binding,jobHash:policy.jobHash});
  state.step = policy.step;
  state.adaptive = policy.adaptive;
  // Read-only audit: safely reset interrupted in-flight rows back to pending instead of permanently failing them.
  function retryableFailure(x) {
    return x.graded?.slowRetried && x.graded.hold && !x.graded.a && !x.graded.b && !x.graded.c;
  }
  let resumed = 0;
  for (const x of state.rows) {
    if(x.teacher&&queued(x))x.status=x.teacher.pending?'教师已核定，待查回':'教师核定 '+x.teacher.score+' 分，已查回';
    const oldFailure = retryableFailure(x);
    if (!x.teacher && (x.status === '已送评' || oldFailure)) {
      if (oldFailure) { delete x.graded; delete x.savedImage; delete x.savedImages; }
      x.status = '未开始';
      resumed++;
    }
  }
  if (resumed) log('恢复上次中断的回评答卷 ' + resumed + ' 份，将重新盲评。');
  const pending = state.rows.filter(x => !x.teacher && x.status === '未开始');
  const completed = state.rows.length - pending.length;
  // Reusing a complete sample requires no model connection or test image.
  save();
  activity?.begin('audit', state.rows.length, false, completed);
  if (pending.length && prepare) {
    await prepare();
    // A standalone exchange learns its engine during the connection probe.
    Object.assign(state, auditSource(policy,provider));
  }
  if (!pending.length) {
    log('抽查已全部完成（' + state.rows.length + ' / ' + all.length + ' 份）。报告 ' + output);
    return mergedAudit(state,records);
  }
  const ratings = openEvalCache(dir, scope, policy, 'audit', log, { engine: state.engine, cliId: state.cliId, serviceRoute: state.serviceRoute, context: [state.seed, mergeMode, sentinelMode] });
  const judge = reviewAgent('audit', stop, score);
  let batchNo = state.batches.length;
  for (let i = 0; i < pending.length; i += stepBatch) {
    stop.throwIfAborted();
    batchNo++;
    const slice = pending.slice(i, i + stepBatch);
    const batch = activity?.batch(completed + i, slice.length, batchNo);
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
        if (!byId.get(item.x.id)?.sha) {
          // Cache every page of external papers, including consistent results.
          fs.mkdirSync(reviewDir, { recursive:true, mode:0o700 });
          const files = item.pngs.map(png=>{
            const data=Buffer.from(png.split(',')[1],'base64');
            const name=hash(data)+(data[0]===0x89?'.png':'.jpg');
            const file=path.join(reviewDir,name);
            fs.writeFileSync(file,data,{mode:0o600});
            return 'records/audit-review/' + name;
          });
          item.x.savedImage=files[0];
          item.x.savedImages=files;
        }
        source.push(item.x);
        group.push({ id: String(group.length + 1).padStart(2, '0'), png: item.pngs[0], pngs: item.pngs, imgKey: imageKey(item.pngs) });
      } else {
        item.x.reason = '原图缺失或校验失败，请恢复原图后继续抽查。';
      }
    }
    stop.throwIfAborted();
    for (const x of source) { x.status = '已送评'; delete x.reason; }
    save();
    batch?.received(group.length);
    if (!group.length) throw Error('本批原图未能载入，请恢复原图后继续抽查。');
    log('抽查第 ' + batchNo + ' 批，' + group.length + ' 份，每片最多 ' + shardSize + ' 份。');
    const tGrade0 = Date.now();
    let thirdCount = 0, sentinelCount = 0, holdCount = 0, flaggedCount = 0, finished = 0;
    function accept(g) {
      const j = Number(g.id) - 1;
      const x = source[j];
      const cmp = compareGraded(x.score, g, x.origPoints, x.sentinelFlag, policy.adaptive === false ? null : max, policy.limits);
      Object.assign(x, cmp);
      finished++;
      if (g.needThird) thirdCount++;
      if (g.sentinelFlag) sentinelCount++;
      if (g.hold) holdCount++;
      const tag = cmp.status.includes('核实') ? ' ⚠️[' + cmp.status + ']' : g.slowRetried ? ' [慢审完成]' : g.sentinelFlag ? ' [分项哨兵]' : '';
      const marks = 'A=' + (g.a?.total ?? 'H') + ' / B=' + (g.b?.total ?? 'H') + ' / C=' + (g.c?.total ?? '—');
      log('  ' + x.label + '　原分 ' + x.score + ' | ' + marks + ' → 合分 ' + (g.score ?? '—') + '（差 ' + (cmp.gap ?? '—') + '）' + tag);
      if (cmp.status.includes('核实')) {
        flaggedCount++;
        if (x.savedImage) return;
        fs.mkdirSync(reviewDir, { recursive: true, mode: 0o700 });
        const pages = group[j].pngs?.length ? group[j].pngs : [group[j].png];
        const savedFiles = [];
        for (let pi = 0; pi < pages.length; pi++) {
          const data = Buffer.from(pages[pi].split(',')[1], 'base64');
          const suffix = pages.length === 1 ? '' : '-p' + (pi + 1);
          const imgFile = path.join(reviewDir, '待审-' + hash(x.id).slice(0, 10) + '-原' + x.score + '回' + (g.score ?? 'X') + suffix + (data[0] === 0x89 ? '.png' : '.jpg'));
          fs.writeFileSync(imgFile, data, { mode: 0o600 });
          savedFiles.push('records/audit-review/' + path.basename(imgFile));
        }
        x.savedImage = savedFiles[0];
        if (savedFiles.length > 1) x.savedImages = savedFiles;
      }
    }
    try {
      await screenAndGrade(group, judge, log, policy.limits, policy.step, split, {
        ...ratings, onRating: batch?.rating, chunkSize: shardSize, batchCap: stepBatch,
        mergeMode, adaptive: policy.adaptive, sentinelMode, toleratePaperError: true, stop, signal: stop,
        onShard(results) {
          for (const g of results) accept(g);
          writeJson(file, state);
        },
      });
      if (group.length < slice.length) throw Error('有原图未能载入，请恢复原图。');
    } catch (e) {
      throw Object.assign(Error('抽查中断，已保存成功分片，剩余答卷可继续抽查。' + e.message, { cause: e }),
        { reason:e.reason, resetAt:e.resetAt, quota:e.quota, rateLimited: e.rateLimited, timedOut: e.timedOut });
    } finally {
      for (const x of source) if (x.status === '已送评') x.status = '未开始';
      const seconds = Number(((Date.now() - tGrade0) / 1000).toFixed(1));
      if (finished) state.batches.push({ batchNo, policy: policy.id, engine: state.engine, count: finished,
        chunkSize: shardSize, seconds, thirdCount, sentinelCount, holdCount, flaggedCount });
      save();
      ratings.forget(group.filter((_, j) => source[j].status !== '未开始'));
    }
    log('回评第 ' + batchNo + ' 批完成，纯评分耗时 ' + ((Date.now() - tGrade0) / 1000).toFixed(1) + ' 秒。');
    batch?.saved();
  }
  log('回评抽查完成 ' + state.rows.length + ' / ' + all.length + ' 份，请老师核实 ' + mergedAudit(state,records).rows.filter(x => !x.teacher && x.status.includes('核实')).length + ' 份。报告 ' + output);
  return mergedAudit(state,records);
}

module.exports = { sameAuditConfig, choose, compareGraded, representativeRater, audit, report, band };
