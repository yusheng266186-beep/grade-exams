'use strict';
// Ledger persistence, batch sizing, status inspection, and unconfirmed batch voiding.
const fs = require('node:fs');
const path = require('node:path');
const { hash, load, identity, sameRubric } = require('./policy.cjs');

const json = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const pending = b => ['已发起待核', '进度更新待核'].includes(b.state);
const done = b => b.state === '已核对';
const keyOf = marks => hash(JSON.stringify(marks.map(({ id, score }) => ({ id, score })).sort((x, y) => x.id.localeCompare(y.id))));

// Never overwrite the model's plan or result. Old audit decisions remain readable in place.
function effectiveTeacher(plan, auditRow) {
  return plan?.teacher ?? auditRow?.teacher ?? null;
}
function effectiveScore(plan, auditRow) {
  const t = effectiveTeacher(plan, auditRow);
  return t?.pending === true ? t.old ?? plan.score : t?.score ?? plan.score;
}
function mergedAudit(audit, records) {
  if (!audit) return null;
  const index = new Map(records.filter(done).flatMap(b => b.plan.map(p => [p.id, p])));
  return { ...audit, rows: audit.rows.map(r => {
    const teacher = effectiveTeacher(index.get(r.id), r);
    if (!teacher) return r;
    // Older T clients replaced the audit conclusion with a receipt. Derive its
    // display from the ledger so a later change cannot leave a stale score.
    const status = /^教师(?:已)?核定/.test(r.status)
      ? teacher.pending ? '教师已核定，待查回' : '教师核定 ' + teacher.score + ' 分，已查回'
      : r.status;
    return { ...r, status, teacher };
  }) };
}
function save(file, data) {
  const tmp = file + '.new';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600, flush: true });
  fs.renameSync(tmp, file);
}

function ledger(dir, scope) {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw Error('无有效试卷标识');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, scope + '.json');
  const records = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  function persist() {
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(records, null, 2), { mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  }
  return { save: persist, records };
}

function legacy(dir, info, records, policy) {
  const file = path.join(dir, info.scope + '-remark.json');
  const old = policy ? records.filter(b => done(b) && b.jobHash && b.jobHash !== info.jobHash && sameRubric(dir, b.policy, policy)) : [];
  const receipt = fs.existsSync(file) ? json(file) : null;
  const items = policy && receipt && sameRubric(dir, receipt.policy, policy) ? receipt.items : [];
  const byId = new Map(items.map(x => [x.id, x]));
  if (old.length) {
    const plans = old.flatMap(b => b.plan);
    if (
      byId.size !== items.length ||
      plans.length !== items.length ||
      old.some(
        b =>
          b.binding !== info.binding ||
          b.plan.some((p, i) => {
            const r = byId.get(p.id);
            return !r || r.now !== p.score || r.old !== b.result?.[i]?.score || Boolean(r.changed) !== (r.old !== r.now);
          })
      )
    ) {
      throw Error('旧批次与回评对照表不匹配，请核对原始台账和回评记录');
    }
  }
  return {
    covered: old.reduce((n, b) => n + b.plan.length, 0),
    changed: new Set((receipt?.items || []).filter(x => x.changed).map(x => x.id)),
  };
}

function status(dir, log = console.log) {
  const job = load(path.resolve(dir, '../job.json'));
  const jobHash = identity(job);
  const list = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /^[a-f0-9]{64}\.json$/.test(f)) : [];
  if (!list.length) {
    log('暂无批次台账。');
    return;
  }
  for (const entry of list) {
    const scope = entry.slice(0, 64);
    const batches = json(path.join(dir, entry));
    const checked = batches.filter(done);
    const plans = checked.flatMap(b => b.plan);
    const wait = batches.filter(pending);
    const voided = batches.filter(b => b.state === '已作废');
    const approval = path.join(dir, scope + '-approval.json');
    const current = fs.existsSync(approval) ? json(approval) : null;
    const oldPolicy = current ? checked.filter(b => !sameRubric(dir, b.policy, current)).reduce((n, b) => n + b.plan.length, 0) : 0;
    const rev = fs.existsSync(path.join(dir, scope + '-revision.json'));
    const auditFile = path.join(dir, scope + '-audit.json');
    const aud = fs.existsSync(auditFile) ? mergedAudit(json(auditFile), batches) : null;
    const reviews = new Map(aud?.rows.map(x => [x.id,x]));
    if (plans.some(p => effectiveTeacher(p, reviews.get(p.id))?.pending)) log('教师改分待查回，输入 T 仅核对，不会重交。');
    log('任务 ' + scope.slice(0, 10) + '　已核对 ' + plans.length + ' 份（' + checked.length + ' 批）　待核 ' + wait.length + ' 批　作废 ' + voided.length + ' 批');
    if (oldPolicy) log('有 ' + oldPolicy + ' 份采用其他评分设置。新配置通过试评后可续批，旧卷可按需用 M 重评。');
    if (rev) log('存在未完成的细则变更回评，输入 M 继续。');
    if (aud) {
      const need = aud.rows.filter(r => r.status.includes('核实') && !r.teacher).length;
      const teacherDone = aud.rows.filter(r => r.teacher && !r.teacher.pending).length;
      log('抽查 ' + aud.rows.length + ' 份，待教师核实 ' + need + ' 份，已裁定 ' + teacherDone + ' 份。');
    }
    if (checked.some(b => b.jobHash !== jobHash)) log('历史批次保留原细则。新细则通过试评后可续批。');
  }
}

function nextSize(cap, remaining, online) {
  if (!Number.isInteger(remaining) || remaining <= 0) throw Error('没有剩余答卷');
  if (!online) return Math.min(cap, remaining);
  // Platform natively supports 2..30 in batch mode and 1 in single mode.
  return Math.max(1, Math.min(30, cap, remaining));
}

function target(total, { until, leave } = {}) {
  if (until != null && leave != null) throw Error('停批目标只需设置一项');
  for (const n of [until, leave]) {
    if (n != null && (!Number.isSafeInteger(n) || n < 0 || n > total)) throw Error('停批份数超出任务范围');
  }
  return until ?? total - (leave ?? 0);
}

async function voidBatch({ page, dir, input, log = console.log }) {
  const before = await page('history');
  const journal = ledger(dir, before.scope);
  const batch = journal.records.filter(pending);
  if (!batch.length) {
    log('没有待核批次。');
    return;
  }
  if (batch.length !== 1) throw Error('多批待核，先用 V 核对');
  const b = batch[0];
  const check = h => {
    if (
      h.scope !== before.scope ||
      h.binding !== b.binding ||
      h.count !== b.start ||
      h.checksum !== b.before ||
      h.marks.some(m => b.plan.some(p => p.id === m.id))
    ) {
      throw Error('已有回写或成绩变化，请用 V 核对，不能作废');
    }
  };
  check(before);
  const age = Date.now() - Date.parse(b.time);
  if (!Number.isFinite(age) || age < 180000) throw Error('本批仍可能在处理，请先用 V 核对，提交满 180 秒后再判断');
  const phrase = '作废 ' + b.start + '+' + b.plan.length;
  const answer = await input.question('未查到本批 ' + b.plan.length + ' 份成绩。核实平台未入账后输入「' + phrase + '」仅作废本地待核记录，回车取消 > ');
  if (answer.trim() !== phrase) return;
  check(await page('history'));
  b.state = '已作废';
  b.voidAt = new Date().toISOString();
  b.reason = '提交后两次查回均与原进度和原分一致，教师核实未入账';
  journal.save();
  log('已记录作废原因，未向平台提交或删除成绩。');
}

// A legacy prefix may belong to another OS. Only the leaf is portable.
function imagePath(folder, value) {
  const name = path.posix.basename(value.replaceAll('\\', '/'));
  if (!/^[^<>:"|?*\x00-\x1f/]+\.(png|jpe?g)$/i.test(name)) throw Error('原图路径无效。');
  return folder + '/' + name.normalize('NFC');
}
function normalizeImages(rows, calibration = false) {
  const folder = calibration ? 'calibration' : 'records/audit-review';
  const key = calibration ? 'file' : 'savedImage';
  for (const row of rows) {
    if (row[key]) row[key] = imagePath(folder, row[key]);
    if (row[key+'s']) row[key+'s'] = row[key+'s'].map(f => imagePath(folder, f));
  }
}
module.exports = { imagePath, normalizeImages, effectiveScore, effectiveTeacher, mergedAudit, ledger, pending, done, keyOf, save, legacy, status, nextSize, target, voidBatch };
