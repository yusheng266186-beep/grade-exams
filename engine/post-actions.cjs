'use strict';
// Post-grading teacher actions: rubric-revision re-evaluation (M) & manual teacher adjudication (T).
const fs = require('node:fs');
const path = require('node:path');
const scoring = require('./scoring.js');
const { approved, hash, draft } = require('./policy.cjs');
const { ledger, legacy, pending, done, keyOf, save } = require('./records.cjs');
const { screenAndGrade } = require('./grading.cjs');
const { report } = require('./audit.cjs');

function check(ok, message) {
  if (!ok) throw Error(message);
}

async function revise({ page, dir, activity, recalculate = false, approveRules, score, prepare, n = 12, chunkSize = 3, mergeMode = 'balanced', sentinelMode = 'third', split = false, input, stop, log = console.log }) {
  const meta = await page('info');
  const { scope, binding, jobHash } = meta;
  const policy = recalculate ? draft(dir, meta) : approved(dir, meta);
  const journal = ledger(dir, scope);
  const batches = journal.records.filter(done);
  const target = batches.filter(b => b.policy !== policy.id);
  const file = path.join(dir, scope + '-revision.json');
  const reportFile = path.join(dir, scope + '-回评差异.md');
  const archive = path.join(dir, scope + '-revision-' + policy.id + '-' + Date.now() + '.json');
  const persist = state => save(file, state);
  const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));

  check(!journal.records.some(pending), '上次提交尚未核清，请先用 V');
  const auditPath=path.join(dir,scope+'-audit.json');
  const audit=fs.existsSync(auditPath)?read(auditPath):null;
  if(audit){
    check(recalculate,'抽查已开始。可单独调整给分规则，不能换评分细则重新评卷。');
    check(!audit.rows.some(x=>x.teacher||['未开始','已送评'].includes(x.status)||x.status.includes('核实')),'抽查尚未完成、有待确认的分数或已有老师定分。为保留这些记录，请先逐份核对。');
    check(batches.every(b=>audit.policy===b.policy||b.policy===policy.id),'抽查使用的评分规则已改变，请核对原记录。');
  }
  const archiveAudit=state=>{
    if(!state.recalculate||!audit)return;
    const stem=archive.slice(0,-5)+'-previous';
    const report=path.join(dir,scope+'-抽查.md');
    if(fs.existsSync(report))fs.renameSync(report,stem+'-抽查.md');
    fs.renameSync(auditPath,stem+'-audit.json');
  };
  check(batches.every(b => b.binding === binding), '教师身份或任务已变');
  const previous = legacy(dir, meta, journal.records, policy);
  if (!target.length) {
    if (fs.existsSync(file)) {
      const last = read(file);
      check(last.policy === policy.id && last.binding === binding && last.finished && last.final === meta.checksum, '有另一份未完成的回评记录，请核实');
      archiveAudit(last);
      fs.renameSync(file, archive);
    }
    log('已核对记录均使用当前细则，无需重复回评。');
    return;
  }
  const plans = batches.flatMap(b => b.plan);
  const todo = target.flatMap(b => b.plan);
  const expected = new Map(plans.map(p => [p.id, p.score]));
  check(plans.length === expected.size && plans.length === meta.count, '本地已核对清单不完整，不能改分');
  for (const b of batches) {
    for (const v of b.revisions || []) for (const p of v.plan) if (p.changed) previous.changed.add(p.id);
    if (!target.includes(b)) continue;
    check(/^[a-f0-9]{64}$/.test(b.policy), '缺少旧细则版本');
    if(recalculate)check(b.jobHash===jobHash&&draft(dir,{...meta,mergeMode:b.mergeMode||'balanced'}).id===b.policy,'只能调整给分规则。请先恢复之前的细则、模型、思考强度、加评条件和抽查比例。');
    const old = read(path.join(dir, b.policy + '-confirmed.json'));
    check(old.id === b.policy && old.binding === binding && old.scope === scope && old.step === policy.step && old.maxScore === policy.maxScore && old.question === policy.question, '题目、教师、满分或评分步长已变，无法沿用原任务');
  }
  const signature = hash(JSON.stringify(todo.map(p => [p.id, p.sha, p.score])));
  const state = fs.existsSync(file) ? read(file) : { scope, binding, policy: policy.id, signature, items: [], created: new Date().toISOString() };
  check(state.scope === scope && state.binding === binding && state.policy === policy.id && state.signature === signature, '回评期间任务或细则变化，请先恢复上次确认的版本');
  check(!!state.recalculate===recalculate||!fs.existsSync(file),'请先继续上次未完成的操作。');
  if(recalculate){state.recalculate=true;state.mergeMode=mergeMode;}
  check(state.items.length <= todo.length && state.items.every((x, i) => x.id === todo[i].id && x.old === todo[i].score), '回评卷号或原分不一致');
  for (const x of state.items) if (x.posted) expected.set(x.id, x.now);

  const matches = h => h.scope === scope && h.binding === binding && h.count === expected.size && h.marks.every(m => expected.get(m.id) === m.score) && h.checksum === keyOf(h.marks);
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
    const items=target.flatMap(b=>b.plan.map((p,i)=>{
      const result=b.result?.[i];
      check(result?.score===p.score && scoring.fromRecord(result,policy.step,b.mergeMode||'balanced').score===p.score,'原始评分与已提交成绩不一致，请核对原卷。');
      const {score:now}=scoring.fromRecord(result,policy.step,mergeMode);
      check(now>=0&&now<=policy.maxScore,'重算结果超出满分。');
      return {id:p.id,old:p.score,now,changed:p.score!==now,result:{...result,score:now}};
    }));
    if(state.authorized){
      check(state.items.length===items.length&&items.every((x,i)=>x.now===state.items[i].now&&x.changed===state.items[i].changed),'原始评分记录已变，已暂停改分。');
    }else{
      state.items=items;
      const changed=items.filter(x=>x.changed);
      const phrase=changed.length?'确认修改 '+changed.length+' 份':'确认更新规则';
      const rows=items.map((x,i)=>({n:i+1,old:x.old,now:x.now})).filter(x=>x.old!==x.now);
      const prompt=changed.length?'共 '+changed.length+' 份要改分。请核对上表，输入「'+phrase+'」才会改分。':'所有分数都相同。输入「'+phrase+'」只更新给分规则。';
      if((await input.question(prompt,{rows,recalculate:true})).trim()!==phrase)return {cancelled:true};
      stop.throwIfAborted();
      check(matches(await page('history')),'确认期间成绩已变，未改分。');
      state.authorized=new Date().toISOString();
      persist(state);
    }
    await approveRules();
    check(approved(dir,meta).id===policy.id,'给分规则已变，请重新核对。');
  }
  if(!recalculate)activity?.begin('revision', todo.length);
  if (state.items.length < todo.length && prepare) await prepare();
  while (state.items.length < todo.length) {
    stop.throwIfAborted();
    const offset = state.items.length;
    const group = todo.slice(offset, offset + n);
    const batch = activity?.batch(offset, group.length, Math.floor(offset / n) + 1);
    const rows = group.map((p, i) => {
      const pngs = originalPages(p);
      return { id: String(i + 1).padStart(2, '0'), png: pngs[0], pngs };
    });
    batch?.received(rows.length);
    const signal = AbortSignal.any([stop, AbortSignal.timeout(195000)]);
    const slowAgent = (role, sub) => score(role, sub, AbortSignal.any([stop, AbortSignal.timeout(320000)]), policy, { slowMode: true });
    check(approved(dir, meta).id === policy.id, '当前细则已变');
    const result = await screenAndGrade(rows, (role, list) => score(role, list, signal, policy), log, policy.limits, policy.step, split, {
      chunkSize,
      onRating: batch?.rating,
      batchCap: n,
      mergeMode,
      sentinelMode,
      slowRetryOnTimeout: true,
      slowAgent,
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
    batch?.saved();
    log('按新细则独立回评 ' + state.items.length + ' / ' + todo.length + ' 份');
  }
  const changed = state.items.filter(x => x.changed);
  const labels = new Map(batches.flatMap((b, i) => b.plan.map((p, j) => [p.id, '第' + (i + 1) + '批第' + (j + 1) + '份'])));
  const rowsMd = state.items.map(x => '| ' + [labels.get(x.id), x.old, x.now, x.now - x.old, previous.changed.has(x.id) ? '曾改分' : ''].join(' | ') + ' |');
  fs.writeFileSync(reportFile, [recalculate?'# 调整给分规则后的分数变化':'# 按新标准重评的建议', '', '共 ' + todo.length + ' 份，有 ' + changed.length + ' 份分数变化。此表列出改分前的建议，实际结果请查看已核对的成绩。', '', '| 位置 | 原分 | 新分 | 分差 | 备注 |', '|---|---:|---:|---:|---|', ...rowsMd].join('\n') + '\n', { mode: 0o600 });
  log('回评差异 ' + reportFile + '，变分 ' + changed.length + ' 份，未变 ' + (todo.length - changed.length) + ' 份。');
  if (changed.length && !state.authorized) {
    if (changed.some(x => previous.changed.has(x.id))) log('清单含已改过分的答卷，请先核实平台是否允许再次改分。');
    const phrase = '应用 ' + changed.length + ' ' + hash(JSON.stringify(state.items)).slice(0, 8);
    if ((await input.question('请教师核对差异表并明确同意，再输入「' + phrase + '」应用改分，回车仅保留建议 > ')).trim() !== phrase) return;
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
    const args = { id: x.id, sha: pRec.sha, shas, checksum: h.checksum, old: x.old, revision: true, count: meta.count };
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
  for (const b of target) {
    (b.revisions ??= []).push({ policy: b.policy, jobHash: b.jobHash, mergeMode: b.mergeMode, sentinelMode: b.sentinelMode, result: b.result, plan: b.plan.map(p => ({ ...p, changed: changes.get(p.id).changed })), model: b.model, effort: b.effort, at: new Date().toISOString() });
    b.plan = b.plan.map(p => ({ ...p, score: changes.get(p.id).now }));
    b.result = b.plan.map((p, i) => ({ ...changes.get(p.id).result, id: String(i + 1).padStart(2, '0') }));
    b.policy = policy.id;
    b.jobHash = jobHash;
    b.model = policy.model;
    b.effort = policy.effort;
    b.mergeMode = mergeMode;
    b.sentinelMode = sentinelMode;
  }
  state.finished = new Date().toISOString();
  state.final = h.checksum;
  persist(state);
  journal.save();
  archiveAudit(state);
  fs.renameSync(file, archive);
  log('已查回全部 ' + plans.length + ' 份，保留原始评分记录。可继续批阅。');
}

async function teacher({ dir, page, input, log = console.log }) {
  const info = await page('history');
  const { scope } = info;
  if (!/^[a-f0-9]{64}$/.test(scope) || info.count !== info.total) throw Error('仅处理已完成的题块');
  const file = path.join(dir, scope + '-audit.json');
  if (!fs.existsSync(file)) throw Error('没有本次阅卷的抽查报告');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (state.rows.some(x => ['未开始', '已送评'].includes(x.status))) throw Error('请先用 R 完成剩余抽查');
  const { records } = ledger(dir, scope);
  const index = new Map(records.filter(done).flatMap(b => b.plan.map(p => [p.id, p])));
  const current = approved(dir, info);
  if (state.policy !== current.id) throw Error('细则或任务已切换');
  const previous = legacy(dir, info, records, current);
  for (const b of records) for (const v of b.revisions || []) for (const p of v.plan) if (p.changed) previous.changed.add(p.id);
  const expected = new Map(info.marks.map(m => [m.id, m.score]));
  const persist = () => {
    save(file, state);
    fs.writeFileSync(path.join(dir, scope + '-抽查.md'), report(state), { mode: 0o600 });
  };
  const checkHistory = his => {
    if (his.binding !== info.binding || his.count !== expected.size || his.marks.some(x => expected.get(x.id) !== x.score)) {
      throw Error('查回成绩不匹配，请人工核对，禁止重交');
    }
  };
  for (const row of state.rows) if (row.teacher && !row.teacher.pending) expected.set(row.id, row.teacher.score);
  for (const x of state.rows) {
    if (x.teacher?.pending) {
      expected.set(x.id, x.teacher.score);
      checkHistory(info);
      x.teacher.pending = false;
      x.status = '教师核定 ' + x.teacher.score + ' 分，已查回';
      persist();
      log(x.label + ' 已查回，未重复提交');
      return;
    }
  }
  checkHistory(info);
  const flagged = state.rows.filter(x => x.status.includes('核实') && !x.teacher);
  if (!flagged.length) {
    log('没有待核实的卷');
    return;
  }
  flagged.forEach((x, i) => log(i + 1 + '　' + x.label + '　原分 ' + x.score + '　回评 ' + (x.review?.total ?? '无法判读')));
  const choice = await input.question('选择待核实编号，回车退出 > ');
  if (!choice.trim()) return;
  const x = flagged[Number(choice) - 1];
  if (!x) throw Error('编号无效');
  const p = index.get(x.id);
  if (!p) {
    log('该卷为接手前外部已阅卷（非本机台账生成），请对照导出原图 ' + (x.savedImage || '（见 audit-review）') + ' 在平台页面人工改分。');
    return;
  }
  if (p.score !== x.score || !/^[a-f0-9]{64}$/.test(p.sha)) throw Error('原始记录不一致');
  const pages = Array.isArray(p.pages) && p.pages.length ? p.pages : [{ sha: p.sha, ext: p.ext }];
  const images = pages.map(pg => {
    const f = path.join(dir, scope + '-originals', pg.sha + (pg.ext === '.jpg' ? '.jpg' : '.png'));
    if (hash(fs.readFileSync(f)) !== pg.sha) throw Error('本机原图校验失败');
    return f;
  });
  const args = { id: x.id, old: x.score, sha: p.sha, shas: pages.length > 1 ? pages.map(pg => pg.sha) : undefined, checksum: info.checksum };
  const detail = await page('inspect', args);
  log('成绩清单第 ' + detail.index + ' 项，原图 ' + images.join(' , '));
  const answer = (await input.question('请查看原图并输入核定总分 0 至 ' + info.maxScore + '，回车取消 > ')).trim();
  if (!answer) return;
  if (!/^\d+(?:\.5)?$/.test(answer) || !Number.isInteger(Number(answer) / info.step) || Number(answer) > info.maxScore) {
    throw Error('分数不符合本题满分或步长');
  }
  const score = Number(answer);
  if (score !== x.score && previous.changed.has(x.id)) log('该卷已有一次改分记录，请先确认平台还允许改分。');
  const phrase = '核定 ' + p.sha.slice(0, 6) + ' ' + score;
  if ((await input.question(x.label + '　' + x.score + ' → ' + score + ' 分。请输入「' + phrase + '」 > ')).trim() !== phrase) return;
  const prevStatus = x.status;
  x.teacher = { score, at: new Date().toISOString(), pending: true };
  x.status = '教师已核定，待查回';
  persist();
  expected.set(x.id, score);
  if (score !== x.score) {
    try {
      await page('correct', { ...args, score, confirmed: true });
    } catch (e) {
      if (e.notSent) {
        delete x.teacher;
        x.status = prevStatus;
        persist();
      }
      throw e;
    }
  }
  checkHistory(await page('history'));
  x.status = '教师核定 ' + score + ' 分，已查回';
  x.teacher.pending = false;
  persist();
  log('查回 ' + expected.size + ' 份，已确认该卷 ' + score + ' 分，其余未变。');
}

module.exports = { revise, teacher };
