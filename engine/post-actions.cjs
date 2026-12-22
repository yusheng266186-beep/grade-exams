'use strict';
// Post-grading teacher actions: rubric-revision re-evaluation (M) & manual teacher adjudication (T).
const fs = require('node:fs');
const path = require('node:path');
const scoring = require('./scoring.js');
const { approved, hash, draft } = require('./policy.cjs');
const { ledger, legacy, pending, done, keyOf, save, effectiveScore, effectiveTeacher } = require('./records.cjs');
const { openEvalCache, imageKey } = require('./eval-cache.cjs');
const { screenAndGrade, reviewAgent } = require('./grading.cjs');
const { report } = require('./audit.cjs');

function check(ok, message) {
  if (!ok) throw Error(message);
}

async function revise({ page, dir, activity, approveChanges = false, recalculate = false, approveRules, score, prepare, pilot, provider = pilot, n = 12, chunkSize = 3, mergeMode = 'balanced', sentinelMode = 'third', split = false, input, stop, log = console.log }) {
  scoring.mode(mergeMode);
  const meta = await page('info');
  const { scope, binding, jobHash } = meta;
  const policy = recalculate ? draft(dir, meta) : approved(dir, meta);
  const journal = ledger(dir, scope);
  const batches = journal.records.filter(done);
  const file = path.join(dir, scope + '-revision.json');
  const reportFile = path.join(dir, scope + '-回评差异.md');
  const archive = path.join(dir, scope + '-revision-' + policy.id + '-' + Date.now() + '.json');
  const persist = state => save(file, state);
  const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));

  check(!journal.records.some(pending), '上次提交尚未核清，请先用 V');
  const auditPath=path.join(dir,scope+'-audit.json');
  const audit=fs.existsSync(auditPath)?read(auditPath):null;
  check(batches.every(b => b.binding === binding) && (!audit?.binding || audit.binding===binding), '教师身份或任务已变');
  const reviews = new Map(audit?.rows.map(r=>[r.id,r]));
  const plans = batches.flatMap(b=>b.plan);
  const decision = p => effectiveTeacher(p,reviews.get(p.id));
  check(!plans.some(p=>p.teacher?.pending) && !audit?.rows.some(r=>r.teacher?.pending),'老师改分待查回，请先核对提交。');
  const skipped = plans.filter(decision).length;
  const notice = skipped ? '已自动跳过 '+skipped+' 份老师已定分的答卷，保留老师原定分。' : '';
  if (notice) log(notice);
  const target = batches.filter(b=>{
    if (!b.plan.some(p=>!decision(p))) return false;
    const single = b.plan.some((p,i)=>!decision(p) && scoring.historical(b.mergeMode,b.result?.[i]));
    check(!recalculate || !single, '历史单评成绩须先按新标准重评（revision）。');
    const differentRule = single || JSON.stringify(scoring.mode(b.mergeMode))!==JSON.stringify(scoring.mode(mergeMode));
    return differentRule || !recalculate && (b.policy!==policy.id ||
      (b.serviceRoute||'internal')!==(policy.serviceRoute||'internal') || b.cliId!=null && b.cliId!==(provider?.cliId??policy.cliId));
  });
  const todo = target.flatMap(b=>b.plan.filter(p=>!decision(p)));
  const archiveAudit=()=>{
    if(!audit)return;
    const stem=archive.slice(0,-5)+'-previous';
    const report=path.join(dir,scope+'-抽查.md');
    if(fs.existsSync(report))fs.renameSync(report,stem+'-抽查.md');
    fs.renameSync(auditPath,stem+'-audit.json');
  };
  const previous = legacy(dir, meta, journal.records, policy);
  if (!target.length) {
    if (fs.existsSync(file)) {
      const last = read(file);
      check(last.scope===scope && !!last.recalculate===recalculate && last.policy === policy.id &&
        last.binding === binding && last.finished && last.final === meta.checksum, '有另一份未完成的回评记录，请核实');
      archiveAudit();
      fs.renameSync(file, archive);
    }
    log('其余答卷均已由老师定分或已是最新标准，无需重评/重算。');
    return;
  }
  const numbers = new Map(batches.flatMap(b=>b.plan.map((p,i)=>[p.id,b.start+i+1])));
  const localIds = new Set(plans.map(p => p.id));
  check(plans.length === localIds.size && plans.length <= meta.count, '本地已核对清单不完整，不能改分');
  const expected = new Map(meta.marks.map(m => [m.id, m.score]));
  check(expected.size === meta.count && plans.every(p => expected.has(p.id)), '本地已核对清单不完整，不能改分');
  for (const p of plans) expected.set(p.id, effectiveScore(p,reviews.get(p.id)));
  for (const r of reviews.values()) if (r.teacher && !localIds.has(r.id))
    check(expected.get(r.id)===r.teacher.score,'外部答卷的老师定分与平台成绩不符。');
  for (const b of batches) {
    for (const v of b.revisions || []) for (const p of v.plan) if (p.changed) previous.changed.add(p.id);
    if (!target.includes(b)) continue;
    if (recalculate && !b.policy) continue;
    check(/^[a-f0-9]{64}$/.test(b.policy), '缺少旧细则版本');
    const receipt = path.join(dir, b.policy + '-confirmed.json');
    if (recalculate && !fs.existsSync(receipt)) continue;
    const old = read(receipt);
    check(old.id===b.policy && old.binding===binding && old.scope===scope && old.maxScore===policy.maxScore &&
      old.question===policy.question && (old.block==null || old.block===policy.block), '题目、教师或满分已变，无法沿用原任务');
  }
  const signature = hash(JSON.stringify(todo.map(p => [p.id, p.sha, p.pages, p.score])));
  const externalDigest = keyOf(meta.marks.filter(m => !localIds.has(m.id)));
  const { count, total } = meta;
  const source = {engine:provider?.engine??policy.engine,cliId:provider?.cliId??policy.cliId??null,serviceRoute:provider?.serviceRoute??policy.serviceRoute??'internal'};
  const state = fs.existsSync(file) ? read(file) : { scope, binding, policy: policy.id, ...(!recalculate?{source}:{}), signature, count, total, externalDigest, items: [], created: new Date().toISOString() };
  check(state.scope === scope && state.binding === binding && state.policy === policy.id && state.signature === signature && (!state.source || JSON.stringify(state.source)===JSON.stringify(source)), '回评期间任务或细则变化，请先恢复上次确认的版本');
  check(state.count === count && state.total === total && state.externalDigest === externalDigest,
    '回评期间已阅份数、总数或外部手批成绩变化，请先核对。');
  check(!!state.recalculate===recalculate||!fs.existsSync(file),'请先继续上次未完成的操作。');
  if(recalculate){state.recalculate=true;state.mergeMode=mergeMode;}
  check(state.items.length <= todo.length && state.items.every((x, i) => x.id === todo[i].id && x.old === todo[i].score), '回评卷号或原分不一致');
  for (const x of state.items) if (x.posted) expected.set(x.id, x.now);

  const matches = h => h.scope === scope && h.binding === binding && h.total === total && h.count === count && h.marks.length === count && new Set(h.marks.map(m=>m.id)).size === count && h.marks.every(m => expected.get(m.id) === m.score) && h.checksum === keyOf(h.marks);
  function settle(h) {
    const pend = state.items.find(x => x.pending);
    if (pend) {
      expected.set(pend.id, pend.now);
      check(matches(h), '上次改分结果尚未核对成功。请稍后继续，程序只会核对这份成绩，不会重复提交。');
      pend.posted = true;
      delete pend.pending;
      persist(state);
    }
    check(matches(h), '平台分数、任务或已阅记录已变化，请核对原始记录');
  }
  settle(meta);
  if (!recalculate && !fs.existsSync(file)) persist(state);

  const originalPages = p => {
    const pages = Array.isArray(p.pages) && p.pages.length ? p.pages : [{ sha: p.sha, ext: p.ext }];
    return pages.map(pg => {
      check(/^[a-f0-9]{64}$/.test(pg.sha), '缺少原图摘要');
      const img = fs.readFileSync(path.join(dir, scope + '-originals', pg.sha + (pg.ext === '.jpg' ? '.jpg' : '.png')));
      check(hash(img) === pg.sha, '回评原图与原始记录不匹配');
      return 'data:image/' + (img[0] === 0x89 ? 'png' : 'jpeg') + ';base64,' + img.toString('base64');
    });
  };
  if(recalculate){
    // The teacher is changing only how completed ratings are combined.
    // No model or platform claim. Recompute from the ledger even on resume.
    const maxScore=policy.adaptive===false?null:policy.maxScore;
    const items=target.flatMap(b=>b.plan.flatMap((p,i)=>{
      if(decision(p))return [];
      const result=b.result?.[i];
      check([result?.a,result?.b,...(result?.c||result?.needThird?[result.c]:[])].every(r=>Number.isFinite(r?.total)&&r.total<=policy.maxScore),
        '缺少完整的双评或三评记录，请先核对原卷。');
      check(result?.score===p.score && scoring.fromRecord(result,policy.step,b.mergeMode||'balanced',maxScore).score===p.score,'原始评分与已提交成绩不一致，请核对原卷。');
      const {score:now}=scoring.fromRecord(result,policy.step,mergeMode,maxScore);
      check(now>=0&&now<=policy.maxScore,'重算结果超出满分。');
      return {id:p.id,old:p.score,now,changed:p.score!==now,result:{...result,score:now}};
    }));
    if(state.authorized){
      check(state.items.length===items.length&&items.every((x,i)=>x.now===state.items[i].now&&x.changed===state.items[i].changed),'原始评分记录已变，已暂停改分。');
    }else{
      state.items=items;
      const changed=items.filter(x=>x.changed);
      const phrase=changed.length?'确认修改 '+changed.length+' 份':'确认更新规则';
      const rows=items.map(x=>({n:numbers.get(x.id),old:x.old,now:x.now})).filter(x=>x.old!==x.now);
      const prompt=changed.length?'共 '+changed.length+' 份要改分。请核对上表，输入「'+phrase+'」才会改分。':'所有分数都相同。输入「'+phrase+'」只更新给分规则。';
      if(!approveChanges && (await input.question(notice+prompt,{rows,recalculate:true})).trim()!==phrase)return {cancelled:true};
      stop.throwIfAborted();
      check(matches(await page('history')),'确认期间成绩已变，未改分。');
      state.authorized=new Date().toISOString();
      persist(state);
    }
    await approveRules();
    check(approved(dir,meta).id===policy.id,'给分规则已变，请重新核对。');
  }
  if(!recalculate)activity?.begin('revision', todo.length, false, state.items.length);
  if (state.items.length < todo.length && prepare) await prepare();
  const ratings = openEvalCache(dir, scope, policy, 'revision', log, { ...source, context: signature });
  const judge = reviewAgent('revision', stop, (role, list, signal, opts) => score(role, list, signal, policy, opts));
  while (state.items.length < todo.length) {
    stop.throwIfAborted();
    const offset = state.items.length;
    const group = todo.slice(offset, offset + n);
    const batch = activity?.batch(offset, group.length, Math.floor(offset / n) + 1);
    const rows = group.map((p, i) => {
      const pngs = originalPages(p);
      return { id: String(i + 1).padStart(2, '0'), png: pngs[0], pngs, imgKey: imageKey(pngs) };
    });
    batch?.received(rows.length);
    check(approved(dir, meta).id === policy.id, '当前细则已变');
    const result = await screenAndGrade(rows, judge, log, policy.limits, policy.step, split, {
      chunkSize,
      onRating: batch?.rating,
      batchCap: n,
      mergeMode, adaptive: policy.adaptive,
      sentinelMode,
      ...ratings,
      signal: stop,
      stop,
    }).catch(e => {
      if (e.paperId) log('需要核实本次回评清单第 ' + (offset + Number(e.paperId)) + ' 份。');
      throw e;
    });
    const invalid = result.find(r => r.hold || typeof r.score !== 'number' || !Number.isInteger(r.score / policy.step) || r.score < 0 || r.score > policy.maxScore);
    if (invalid) {
      throw Error('细则变更回评第 ' + (offset + Number(invalid.id)) + ' 份出现异常（' + (invalid.errorReason || '无效成绩') + '），已拦截，请人工核实后再重试 M。');
    }
    group.forEach(({ id, score: old }, i) => {
      const now = result[i].score;
      state.items.push({ id, old, now, changed: old !== now, result: result[i] });
    });
    persist(state);
    ratings.forget(rows);
    batch?.saved();
    log('按新细则独立回评 ' + state.items.length + ' / ' + todo.length + ' 份');
  }
  const changed = state.items.filter(x => x.changed);
  const labels = new Map(plans.map(p=>[p.id,'第 '+numbers.get(p.id)+' 份']));
  const rowsMd = state.items.map(x => '| ' + [labels.get(x.id), x.old, x.now, x.now - x.old, previous.changed.has(x.id) ? '曾改分' : ''].join(' | ') + ' |');
  fs.writeFileSync(reportFile, [recalculate?'# 调整给分规则后的分数变化':'# 按新标准重评的建议', '', notice + '共 ' + todo.length + ' 份，有 ' + changed.length + ' 份分数变化。此表列出改分前的建议，实际结果请查看已核对的成绩。', '', '| 位置 | 原分 | 新分 | 分差 | 备注 |', '|---|---:|---:|---:|---|', ...rowsMd].join('\n') + '\n', { mode: 0o600 });
  log('回评差异 ' + reportFile + '，变分 ' + changed.length + ' 份，未变 ' + (todo.length - changed.length) + ' 份。');
  if (changed.length && !state.authorized) {
    if (changed.some(x => previous.changed.has(x.id))) log('清单含已改过分的答卷，请先核实平台是否允许再次改分。');
    const phrase = '应用 ' + changed.length + ' ' + hash(JSON.stringify(state.items)).slice(0, 8);
    const rows=state.items.map(x=>({n:numbers.get(x.id),old:x.old,now:x.now}));
    if (!approveChanges && (await input.question(notice+'请教师核对差异表并明确同意，再输入「' + phrase + '」应用改分，回车仅保留建议 > ',{rows})).trim() !== phrase) return;
    state.authorized = new Date().toISOString();
    persist(state);
  }
  let h = await page('history');
  settle(h);
  let applied=changed.filter(x=>x.posted).length;
  if(recalculate)activity?.correction(applied,changed.length);
  const planById = new Map(todo.map(p => [p.id, p]));
  for (const x of changed) {
    if (x.posted) continue;
    stop.throwIfAborted();
    check(approved(dir, meta).id === policy.id, '当前细则已变');
    const pRec = planById.get(x.id);
    const shas = Array.isArray(pRec.pages) && pRec.pages.length ? pRec.pages.map(pg => pg.sha) : undefined;
    const args = { scope, binding, id: x.id, sha: pRec.sha, shas, checksum: h.checksum, old: x.old, revision: true, count, total };
    await page('inspect', args);
    stop.throwIfAborted();
    x.pending = true;
    persist(state);
    try {
      await page('correct', { ...args, score: x.now, confirmed: true });
    } catch (e) {
      if (e.notSent) {
        delete x.pending;
        persist(state);
        throw e;
      }
      log('改分回执不明确，正在查回。');
    }
    h = await page('history');
    settle(h);
    if(recalculate)activity?.correction(++applied,changed.length);
    log(labels.get(x.id) + ' 已查回 ' + x.now + ' 分');
  }
  settle(await page('history'));
  check(approved(dir, meta).id === policy.id, '细则变化，待核实');
  const changes = new Map(state.items.map(x => [x.id, x]));
  // Some early clients saved the only copy of a ruling in the live audit.
  // Transfer it before archiving, even for batches with no changes.
  for (const p of plans) if (!p.teacher && decision(p)) p.teacher = decision(p);
  for (const b of target) {
    (b.revisions ??= []).push({
      policy:b.policy, jobHash:b.jobHash, mergeMode:b.mergeMode, sentinelMode:b.sentinelMode,
      engine:b.engine, model:b.model, effort:b.effort, cliId:b.cliId, serviceRoute:b.serviceRoute,
      result:b.result, at:new Date().toISOString(),
      plan:b.plan.map(p=>({...p,changed:changes.get(p.id)?.changed??false,...(p.teacher?{skipped:true}:{})})),
    });
    b.result = b.plan.map((p,i)=>{
      const change=changes.get(p.id);
      return change ? {...change.result,id:String(i+1).padStart(2,'0')} : b.result?.[i];
    });
    b.plan = b.plan.map(p=>changes.has(p.id) ? {...p,score:changes.get(p.id).now} : p);
    // Recombining two historical ratings does not make them ratings by the
    // currently selected model. Keep their provenance for any later revision.
    if (!recalculate) {
      Object.assign(b,source,{policy:policy.id,jobHash,model:policy.model,effort:policy.effort,sentinelMode});
    } else if (b.jobHash===jobHash && b.engine===policy.engine && b.model===policy.model &&
        b.effort===policy.effort && b.sentinelMode===sentinelMode) {
      b.policy = policy.id;
    }
    b.mergeMode = mergeMode;
  }
  state.finished = new Date().toISOString();
  state.final = h.checksum;
  persist(state);
  journal.save();
  archiveAudit();
  fs.renameSync(file, archive);
  log('已查回全部 ' + plans.length + ' 份，保留原始评分记录。可继续批阅。');
}

async function teacher({ dir, page, input, log = console.log, stop, paperId, score: proposed, phrase, verifyOnly = false }) {
  const info = await page('history');
  const { scope, binding, total, count } = info;
  check(/^[a-f0-9]{64}$/.test(scope) && Number.isInteger(count) && count > 0 && count <= total, '请先核对已阅进度');
  const base = path.join(dir, scope);
  const file = base + '-audit.json';
  const audit = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const journal = ledger(dir, scope);
  const { records } = journal;
  const batches = records.filter(done);
  check(!records.some(pending) && !fs.existsSync(base + '-revision.json'), '存在未核清的提交或回评，请先核对。');
  check(batches.every(b => b.binding === binding), '教师身份或任务已切换');
  check(!audit?.binding || audit.binding===binding, '教师身份或任务已切换');
  const previous = legacy(dir, info, records, null);
  const reviews = new Map(audit?.rows.map(r => [r.id, r]));
  const index = new Map();
  const expected = new Map(info.marks.map(m => [m.id,m.score]));
  const outstanding = [];
  for (const b of batches) {
    for (const v of b.revisions || []) for (const p of v.plan) if (p.changed) previous.changed.add(p.id);
    for (const p of b.plan) {
      check(!index.has(p.id), '正式台账含重复答卷，请核对。');
      index.set(p.id,p);
      const row = reviews.get(p.id);
      const t = effectiveTeacher(p,row);
      expected.set(p.id, effectiveScore(p,row));
      if (t?.pending || row?.teacher?.pending) outstanding.push({p,t,row});
    }
  }
  // Include every platform-only paper in the expected checksum, even across a restart.
  for (const r of reviews.values()) if (!index.has(r.id)) {
    check(!r.teacher?.pending, '外部答卷有未查回裁定，请前往平台人工处理。');
    expected.set(r.id,effectiveScore(r,r));
  }
  const checkHistory = (h, checksum) => {
    check(h.scope === scope && h.binding === binding && h.total === total && h.count === count &&
      h.marks.length === count && expected.size === count && new Set(h.marks.map(m=>m.id)).size === count &&
      h.marks.every(m => expected.get(m.id) === m.score) && keyOf(h.marks) === h.checksum &&
      (!checksum || checksum === h.checksum), '查回成绩不匹配，请人工核对，禁止重交');
  };
  const refreshReport = () => {
    if (audit) fs.writeFileSync(base + '-抽查.md',report(audit,records),{mode:0o600});
  };
  const finish = (p,t,row,h) => {
    check((t.count??total)===count && (t.total??total)===total && (count===total || t.source==='direct' && t.pendingChecksum), '待查回期间进度已变，请人工核对。');
    expected.set(p.id,t.score);
    checkHistory(h,t.pendingChecksum);
    const { pendingChecksum, ...settled } = t;
    p.teacher = { old:row?.score ?? p.score, source:'audit', history:[], ...settled, pending:false };
    journal.save();
    // Keep the legacy interactive T receipt readable by older terminal clients.
    // Direct changes and reads never migrate old audit JSON or replace its evidence.
    if (row && p.teacher.source === 'audit') {
      row.teacher = { ...p.teacher };
      save(file,audit);
    }
    refreshReport();
    log('查回 ' + expected.size + ' 份，已确认该卷 ' + t.score + ' 分，其余未变。');
  };
  check(outstanding.length <= 1,'多份裁定待查回，请人工核对，禁止重交。');
  if (outstanding.length) {
    const {p,t,row} = outstanding[0];
    if (t.pending) finish(p,t,row,info);
    else {
      // A crash between the ledger save and the old audit receipt save can
      // leave two copies of the same decision in different states.
      check(t.score===row.teacher.score,'裁定记录不一致，请人工核对，禁止重交。');
      checkHistory(info,row.teacher.pendingChecksum);
      row.teacher={...t};
      save(file,audit);
      refreshReport();
    }
    log('上次裁定已查回，未重复提交。');
    return { recovered:true, paperId:p.id };
  }
  checkHistory(info);
  if (verifyOnly) return;
  const direct = paperId !== undefined;
  if (!direct) {
    check(count===total,'仅处理已完成的题块');
    check(audit,'没有本次阅卷的抽查报告');
    check(!audit.rows.some(require('./review.js').queued),'请先用 R 完成剩余抽查');
    const flagged = audit.rows.filter(r=>r.status.includes('核实') && !effectiveTeacher(index.get(r.id),r));
    if (!flagged.length) return log('没有待核实的卷');
    flagged.forEach((x,i)=>log(i+1+'　'+x.label+'　原分 '+x.score+'　回评 '+(x.review?.total??'无法判读')));
    const choice = await input.question('选择待核实编号，回车退出 > ');
    if (!choice.trim()) return;
    paperId = flagged[Number(choice)-1]?.id;
    check(paperId,'编号无效');
  }
  const p = index.get(paperId), row = reviews.get(paperId);
  const manual = '缺少本机正式记录或原图，请前往平台人工处理。';
  if (!p && !direct) return log('该卷为接手前外部已阅卷。'+manual);
  check(p && /^[a-f0-9]{64}$/.test(p.sha), manual);
  const old = effectiveScore(p,row), prior = effectiveTeacher(p,row);
  check(!row || prior || row.score===old, '抽查原分与正式台账不符，请核对。');
  const pages = p.pages?.length ? p.pages : [p];
  check(pages[0].sha === p.sha, '原图页序不一致');
  const images = pages.map(pg => {
    check(/^[a-f0-9]{64}$/.test(pg.sha), manual);
    const f = path.join(base + '-originals', pg.sha + (pg.ext === '.jpg' ? '.jpg' : '.png'));
    check(fs.lstatSync(f,{throwIfNoEntry:false})?.isFile(),manual);
    check(hash(fs.readFileSync(f)) === pg.sha,'本机原图校验失败，请前往平台人工处理。');
    return f;
  });
  const args = { id:p.id, old, sha:p.sha, shas:pages.map(pg=>pg.sha), checksum:info.checksum, scope, binding, count, total };
  stop?.throwIfAborted();
  const detail = await page('inspect',args);
  check(detail.score === old, '平台原分已变化。');
  log('成绩清单第 '+detail.index+' 项，原图 '+images.join(' , '));
  if (!direct) {
    const answer = (await input.question('请查看原图并输入核定总分 0 至 '+info.maxScore+'，回车取消 > ',{scorePaperId:paperId})).trim();
    if (!answer) return;
    proposed = /^\d+(?:\.5)?$/.test(answer) ? Number(answer) : NaN;
  }
  const score = proposed;
  check(Number.isFinite(score) && score >= 0 && score <= info.maxScore && Number.isInteger(score/info.step),'分数不符合本题满分或步长');
  if (score !== old && (prior || previous.changed.has(p.id))) log('该卷已有改分记录，请先确认平台还允许改分。');
  if (direct) {
    check(phrase === require('./review.js').phrase(old,score),'确认短语与原分或新分不符，请重新核对。');
  } else {
    const confirmation = '核定 '+p.sha.slice(0,6)+' '+score;
    if ((await input.question(row.label+'　'+old+' → '+score+' 分。请输入「'+confirmation+'」 > ')).trim() !== confirmation) return;
  }
  stop?.throwIfAborted();
  const history = [...(prior?.history || [])];
  if (prior) {
    const { history:past, ...entry } = prior;
    history.push({ old:row?.score ?? p.score, source:'audit', pending:false, ...entry });
  }
  const before = p.teacher;
  expected.set(p.id,score);
  const pendingChecksum = keyOf(Array.from(expected,([id,score])=>({id,score})));
  const t = p.teacher = { old, score, at:new Date().toISOString(), pending:true, count, total, source:direct?'direct':'audit', history, pendingChecksum };
  journal.save();
  if (score !== old) {
    try {
      await page('correct',{...args,score,confirmed:true});
    } catch (e) {
      if (e.notSent) {
        if (before) p.teacher = before;
        else delete p.teacher;
        journal.save();
        throw e;
      }
      log('改分回执不明确，正在查回。');
    }
  }
  try {
    finish(p,t,row,await page('history'));
  } catch (e) {
    if (p.teacher.pending) refreshReport();
    throw e;
  }
  return { paperId:p.id, score };
}

module.exports = { revise, teacher };
