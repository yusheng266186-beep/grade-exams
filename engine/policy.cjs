'use strict';
// Rubric (job.json) validation, hashing, and teacher approval receipts.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const scoring = require('./scoring.js');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const validText = x => typeof x === 'string' && x.trim().length > 0 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(x);

function load(file) {
  if (!fs.existsSync(file)) throw Error('缺少任务文件 ' + file + '，请按 SKILL.md 中的示例创建');
  const config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const { source, exam, question, maxScore, criteria, prompt, answer, notes } = config;
  const supported = ['source', 'exam', 'question', 'maxScore', 'criteria', 'prompt', 'answer', 'notes', 'block', 'step', 'model', 'effort'];
  if (Object.keys(config).some(k => !supported.includes(k))) {
    throw Error('发现未支持的设置，请将所有评分要求明确写入标准并确认实现支持');
  }
  const { step = 1, block = question, model = null, effort = null } = config;
  if (!['local', 'istudyway'].includes(source) || ![exam, question, block, prompt, answer].every(validText) || (notes != null && !validText(notes))) {
    throw Error('请核对来源、考试、题号、题块、题干和答案');
  }
  if ([model, effort].some(x => x !== null && (!validText(x) || x.length > 128 || /[\r\n\t]/.test(x)))) {
    throw Error('模型配置无效');
  }
  if (![1, 0.5].includes(step) || !(typeof maxScore === 'number' && maxScore > 0 && Number.isSafeInteger(maxScore / step))) {
    throw Error('满分或给分步长不合法');
  }
  if (
    !Array.isArray(criteria) ||
    !criteria.length ||
    criteria.some(
      x =>
        !validText(x?.key) ||
        Object.keys(x).some(k => !['key', 'points', 'rule'].includes(k)) ||
        !validText(x.rule) ||
        typeof x.points !== 'number' ||
        x.points <= 0 ||
        !Number.isSafeInteger(x.points / step)
    ) ||
    new Set(criteria.map(x => x.key.trim())).size !== criteria.length ||
    criteria.reduce((s, x) => s + x.points, 0) !== maxScore
  ) {
    throw Error('评分项须有唯一名称、明确依据，分值符合步长且总和等于满分');
  }
  return { source, exam, block, question, maxScore, step, prompt, answer, criteria, notes, model, effort };
}

const identity = c => hash(JSON.stringify(c));

function draft(dir, info) {
  if (![info.scope, info.binding].every(x => /^[a-f0-9]{64}$/.test(x))) throw Error('题目或任务身份不完整');
  const file = path.resolve(dir, '../job.json');
  const job = load(file);
  if (info.jobHash !== identity(job)) throw Error('任务文件已修改，请重新启动并确认版本');
  const receipt = path.join(dir, info.scope + '-approval.json');
  if (fs.existsSync(receipt)) {
    const old = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    if ((old.binding && old.binding !== info.binding) || (old.scope && old.scope !== info.scope) ||
        ['question','block','maxScore'].some(k => old[k] != null && old[k] !== job[k]))
      throw Error('教师身份、题号、题块或满分与原记录不符。');
  }
  return buildPolicy(dir, info, file, job);
}

// The original sampling percentage is part of the formal policy ID. Early
// receipts recorded it only in the rule text. Audits use the requested rate.
function formalAuditRate(dir,scope,fallback){
  if(!/^[a-f0-9]{64}$/.test(scope))throw Error('请先核对当前题目。');
  const file=path.join(dir,scope+'-approval.json');
  if(!fs.existsSync(file))return fallback;
  const prior=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  const legacyRate=prior?.rules?.match(/抽查比例\s*(\d+)%/)?.[1];
  return prior?.formalRate??prior?.auditRate??(legacyRate?Number(legacyRate)/100:fallback);
}

// Only active, verified batches can pin a question to its original scale.
function resolveRuleScale(dir, {scope,binding}, maxScore) {
  if (!scoring.highScale(maxScore) || ![scope,binding].every(id=>/^[a-f0-9]{64}$/.test(id))) return maxScore;
  const file = path.join(dir, scope + '.json');
  if (!fs.existsSync(file)) return maxScore;
  const records = JSON.parse(fs.readFileSync(file, 'utf8'));
  const policies = new Set(records.filter(b => b.state === '已核对' && b.binding === binding).map(b => b.policy));
  for (const id of policies) {
    if (!/^[a-f0-9]{64}$/.test(id)) continue;
    const receipt = path.join(dir, id + '-confirmed.json');
    if (!fs.existsSync(receipt)) continue;
    const old = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    if (old.id === id && old.scope === scope && old.binding === binding && old.maxScore === maxScore && old.adaptive !== true) return null;
  }
  return maxScore;
}

function buildPolicy(dir, info, file, job) {
  const { exam, question, block, maxScore, step, criteria, prompt, answer, notes, source } = job;
  const { model = null, effort = null } = info.scoring || {};
  const limits = criteria.map(x => x.points);
  const text = [
    exam + '　题号 ' + question + '　题块 ' + block + '　满分 ' + maxScore + '　步长 ' + step,
    '题干\n' + prompt,
    '答案与等价解法\n' + answer,
    '评分项（按以下顺序输出）',
    ...criteria.map((x, i) => i + 1 + '. ' + x.key + '　' + x.points + ' 分　' + x.rule),
    notes || '',
  ].join('\n');
  const mergeMode = scoring.mode(info.mergeMode || 'balanced');
  const sentinelMode = info.sentinelMode || 'third';
  const auditRate = info.auditRate || 0.25;
  const formalRate = info.formalRate ?? auditRate;
  const receipt = path.join(dir, info.scope + '-approval.json');
  const scale = resolveRuleScale(dir, info, maxScore);
  const th = scoring.questionThresholds(scale, limits);
  const { thirdGap, balancedHighGap } = th;
  const mergeDesc = mergeMode === 'high' ? '两评分差 ≤ ' + thirdGap + ' 分取高分，否则三评'
    : '两评分差 ≤ ' + balancedHighGap + ' 分取高分，' + balancedHighGap + ' < 分差 ≤ ' + thirdGap + ' 取均值，> ' + thirdGap + ' 分三评';
  const itemRule = th.highScale ? scoring.itemText(th, limits, '单分项差 ≥ ') : '单分项差 ≥ ' + th.itemGap;
  const sentinelDesc = itemRule + (sentinelMode === 'third' ? ' 触发三评' : ' 标黄进必查');
  const auditDesc = '原分与抽查分相差超过 ' + thirdGap + ' 分或' + scoring.itemText(th, limits) + '时交教师。';
  const rules = typeof mergeMode==='object'
    ? '空白记零。'+scoring.describe(mergeMode, step, scale)+' '+sentinelDesc+'。三个分数间隔相同时交给老师。抽查比例 '+Math.round(formalRate*100)+'%。'
    : '空白记零。' + mergeDesc + '（' + sentinelDesc + '）。三评最近一对取平均，向上取至 ' + step +
    ' 分整数倍，等距交教师。抽查比例 ' + Math.round(formalRate * 100) +
    '%（正批同口径一二三评，超时卷单卷放宽重评），分差超过 ' + thirdGap + ' 分交教师。';
  const { scope, binding } = info;
  const engine = info.scoring?.engine;
  const id = hash(JSON.stringify({ scope, binding, job, rules, model, effort, engine, ...(typeof mergeMode==='object'?{mergeMode}:{}) }));
  const rubricId = identity({ scope, binding, job, rules, model, effort, ...(typeof mergeMode==='object'?{mergeMode}:{}) });
  return {
    file,
    text,
    limits,
    step,
    maxScore,
    question,
    block,
    jobHash: info.jobHash,
    cliId: info.scoring?.cliId ?? null,
    source,
    rules: info.auditOptions
      ? '批阅给分规则　'+scoring.describe(mergeMode,step,scale)+' 抽查 '+Math.round(auditRate*100)+'%。抽查给分规则　'+scoring.describe(info.auditOptions.mergeMode,step,scale)
        + (th.highScale ? auditDesc : '')
      : rules,
    ...(info.auditOptions?{formalRate,auditOptions:info.auditOptions}:{}),
    mergeMode, sentinelMode, auditRate,
    id, rubricId,
    receipt,
    ...(scoring.highScale(maxScore) ? { adaptive: scale !== null } : {}),
    scope,
    binding,
    engine,
    // Route is checked on approval and trial reuse, independent of the academic rules.
    ...(engine==='codebuddy'||info.scoring?.serviceRoute?{serviceRoute:info.scoring.serviceRoute||'internal'}:{}),
    model,
    effort,
  };
}

function sameRubric(dir, oldPolicyId, current) {
  if (oldPolicyId === current.id) return true;
  if (typeof oldPolicyId !== 'string' || !/^[a-f0-9]{64}$/.test(oldPolicyId)) return false;
  try {
    const old = JSON.parse(fs.readFileSync(path.join(dir, oldPolicyId + '-confirmed.json'), 'utf8'));
    if (old.id !== oldPolicyId || old.engine === current.engine ||
        ![old.engine, current.engine].every(e => ['doubao', 'codebuddy'].includes(e))) return false;
    // Legacy receipts omit job and can display different audit rules. Prove the
    // current job reproduces the old engine-bound ID before comparing rubrics.
    const file = path.resolve(dir, '../job.json');
    const rebuilt = buildPolicy(dir, { ...old, scoring: old }, file, load(file));
    return rebuilt.id === oldPolicyId && rebuilt.rubricId === current.rubricId &&
      old.rules === rebuilt.rules && old.text === rebuilt.text &&
      (old.rubricId === undefined || old.rubricId === rebuilt.rubricId);
  } catch {
    return false;
  }
}

function approved(dir, info) {
  const a = draft(dir, info);
  const receipt=fs.existsSync(a.receipt)&&JSON.parse(fs.readFileSync(a.receipt,'utf8'));
  if (receipt.id !== a.id || (receipt.serviceRoute||'internal')!==(a.serviceRoute||'internal')) {
    throw Error('尚未确认当前任务和细则。输入 S 查看和确认。');
  }
  return a;
}

// Audit consent belongs to this run only. Never replace a formal receipt,
// even if the two runs happen to share the same policy ID.
function confirmAudit(dir, a) {
  const file = path.join(dir, a.id + '-confirmed.json');
  if (!fs.existsSync(file)) {
    const receipt = { ...a, file: undefined, receipt: undefined, confirmedAt: new Date().toISOString() };
    require('./records.cjs').save(file, receipt);
  }
}

async function confirm(dir, info, input, auditOnly = false) {
  const a = draft(dir, info);
  // Timing is informational. Keep the original rules string for receipt IDs.
  const summary = a.rules.replace('超时卷单卷放宽重评', '抽查与回评每路独立计时');
  console.log('\n' + a.text + '\n' + summary + '\n' + a.file + '\n来源 ' + a.source + '　任务 ' + a.binding.slice(0, 10) + '　' + (a.model || '待阅卷人指定模型') + ' / ' + (a.effort || '待阅卷人指定思考程度'));
  console.log('请先核对最终版本。回车取消。确认不会自动评分或提交。');
  const phrase = '确认 ' + a.id.slice(0, 8);
  if ((await input.question('教师确认请输入「' + phrase + '」 > ')).trim() !== phrase) return false;
  if (draft(dir, info).id !== a.id) throw Error('确认期间细则已变，请重新查看');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (auditOnly) {
    confirmAudit(dir, a);
    return true;
  }
  const tmp = a.receipt + '.new';
  fs.writeFileSync(tmp, JSON.stringify({ ...a, file: undefined, receipt: undefined, confirmedAt: new Date().toISOString() }, null, 2), { mode: 0o600, flush: true });
  fs.copyFileSync(tmp, path.join(dir, a.id + '-confirmed.json'));
  fs.renameSync(tmp, a.receipt);
  return true;
}

module.exports = { hash, identity, load, approved, confirm, confirmAudit, draft, sameRubric, resolveRuleScale, formalAuditRate };
