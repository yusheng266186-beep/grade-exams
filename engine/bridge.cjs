'use strict';
// Exchange packet protocol, channel detection, dual-channel probe, and session deduplication.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const label = x => typeof x === 'string' && x.trim().length > 0 && x.length <= 128 && !/[\x00-\x1f\x7f]/.test(x);

function detect({ model, effort, adapter } = {}) {
  const badName = /^(?:未指定|待指定|默认|自动|default|auto|阅卷人指定的模型|阅卷人指定的思考程度)$/i;
  if (![model, effort].every(v => label(v) && !badName.test(v))) {
    throw Error('请先由阅卷人指定模型和思考程度，再带 --model 和 --effort 启动。未派发评分任务。');
  }
  if(!require('../orchestrator/model-presets.js').ALLOWED_EFFORTS.includes(effort))throw Error('思考程度仅支持 high、xhigh、max。');
  if (!adapter) return { mode: 'exchange', model, effort };
  if (!path.isAbsolute(adapter) || !fs.statSync(adapter).isFile()) throw Error('请使用阅卷人同意的适配器绝对路径');
  const js = /\.(?:cjs|mjs|js)$/i.test(adapter);
  fs.accessSync(adapter, js ? fs.constants.R_OK : fs.constants.X_OK);
  return { mode: 'adapter', exe: adapter, js, model, effort };
}

async function readReply(out, signal) {
  for (let i = 0; ; i++) {
    signal.throwIfAborted();
    try {
      const stat = fs.lstatSync(out);
      if (!stat.isFile() || stat.size > 262144) throw Error('评分回执格式异常');
      return fs.readFileSync(out, 'utf8').replace(/^\uFEFF/, '');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      if (i === 5) throw Object.assign(Error('独立评分任务未返回结果文件'), { empty: true });
      await delay(120, null, { signal });
    }
  }
}

function launch(channel, dir, signal) {
  const args = channel.js ? [channel.exe] : [];
  args.push(path.join(dir, 'request.json'), path.join(dir, 'result.json'));
  return new Promise((resolve, reject) => {
    const child = spawn(channel.js ? process.execPath : channel.exe, args, {
      cwd: dir,
      windowsHide: true,
      stdio: 'ignore',
      signal,
      shell: false,
    });
    child.on('error', () => reject(Error('评分适配器启动失败或已取消')));
    child.on('close', code => (code === 0 ? resolve() : reject(Error('评分适配器未正常返回，停止使用本轮结果'))));
  });
}

async function request(channel, dir, signal, body) {
  const ticket = crypto.randomUUID();
  const out = path.join(dir, 'result.json');
  const tmp = path.join(dir, 'request.tmp');
  signal.throwIfAborted();
  const probe = body.operation === 'probe';
  if (body.operation === 'score') {
    const phase = body.phase ?? (body.trial ? 'trial' : 'formal');
    if (!['formal', 'trial', 'audit', 'revision'].includes(phase)) throw Error('评分阶段无效');
    body = { ...body, phase, trial: phase === 'trial' };
  }
  const reply = {
    file: 'result.json',
    instructions:
      '将完整 JSON 写入当前任务目录 result.tmp，再改名为 result.json。按实际情况替换示例字段。每次用全新独立会话，填真实独立会话的完整匿名代号和评分来源，不截短、不用随机编号代替真实隔离，不得填登录凭证。每次按实际配置报告 model 和 effort，无法满足时停止，不自行更换。' +
      (probe ? '仅在具备独立会话和看图能力时返回两个 true。' : '按 schema 生成 papers，每个答卷编号对应一条（多页答卷合并评为一条），保留原编号。'),
    example: {
      ticket,
      session: '本次独立会话匿名代号',
      engine: '真实评分来源',
      model: '实际模型标识',
      effort: '实际思考程度',
      isolated: true,
      ...(probe ? { vision: true } : { papers: [] }),
    },
  };
  fs.writeFileSync(tmp, JSON.stringify({ protocol: 1, ticket, ...body, ...(channel.mode === 'exchange' ? { reply } : {}) }), { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, 'request.json'));
  if (channel.mode === 'exchange') {
    if (channel.dispatch) {
      await channel.dispatch(path.join(dir, 'request.json'), signal);
      signal.throwIfAborted();
      if (!fs.existsSync(out)) throw Error('评分通道没有返回结果');
    } else console.log('独立任务就绪 ' + JSON.stringify(path.join(dir, 'request.json')));
    while (!fs.existsSync(out)) await delay(200, null, { signal });
  } else {
    await launch(channel, dir, signal);
  }
  signal.throwIfAborted();
  const raw = await readReply(out, signal);
  let r;
  try {
    r = JSON.parse(raw);
  } catch {
    throw Object.assign(Error('评分回执不是有效 JSON'), { empty: true });
  }
  if (r?.ticket !== ticket) throw Error('评分任务编号不匹配');
  if (r?.ok === false) {
    throw Object.assign(Error(r.error || '独立评分任务执行失败'), { reason: r.reason, resetAt:r.resetAt, quota:r.quota, empty: Boolean(r.retryable), retryable: Boolean(r.retryable), rateLimited: Boolean(r.rateLimited), timedOut: r.timedOut === true });
  }
  if (r?.session === reply.example.session || r?.engine === reply.example.engine || r.isolated !== true || !label(r.session) || !label(r.engine)) {
    throw Error('评分任务编号、独立性声明、会话代号或评分来源不完整');
  }
  if (!probe && channel.reportedEngine && r.engine !== channel.reportedEngine) {
    throw Error('实际评分来源与通道验证时不符');
  }
  if (!body.model || !body.effort || body.model !== r.model || body.effort !== r.effort) {
    throw Error('实际声明的模型或思考强度与指定条件不符');
  }
  if ((r.model != null && !label(r.model)) || (r.effort != null && !label(r.effort))) {
    throw Error('模型或思考强度字段异常');
  }
  return r;
}

const sessionCache = new Map();

function record(file, r, fields) {
  const session = crypto.createHash('sha256').update(r.session).digest('hex');
  let known = sessionCache.get(file);
  if (!known) {
    known = new Set();
    if (fs.existsSync(file)) {
      for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
        if (l.trim()) known.add(JSON.parse(l).sessionHash);
      }
    }
    sessionCache.set(file, known);
  }
  if (known.has(session)) throw Error('发现评分会话重复使用，停止采纳');
  fs.appendFileSync(
    file,
    JSON.stringify({ ...fields, sessionHash: session, engine: r.engine, model: r.model ?? null, effort: r.effort ?? null, source: 'reported' }) + '\n',
    { mode: 0o600, flush: true }
  );
  known.add(session);
}

async function connect(channel, base, signal, lanes = 2) {
  const root = path.join(base, 'exchange');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const controller = new AbortController();
  const until = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(lanes === 1 ? 105000 : 90000)]);
  const probe = async () => {
    const dir = fs.mkdtempSync(path.join(root, 'packet-'));
    try {
      const r = await request(channel, dir, AbortSignal.any([until, AbortSignal.timeout(50000)]), {
        operation: 'probe',
        model: channel.model,
        effort: channel.effort,
        images: [],
        prompt: '确认能使用指定模型和思考程度独立看图。如实返回实际配置的 model 和 effort，不可自行替换。仅测试通信。',
      });
      if (r.vision !== true) throw Error('没有图像判读能力声明');
      return { session: r.session, engine: r.engine };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const tasks = [probe()];
  try {
    if (lanes === 1) await tasks[0];
    tasks.push(probe());
    const [a, b] = await Promise.all(tasks);
    if (a.session === b.session) throw Error('两个通道复用同一评分会话');
    if (a.engine !== b.engine) throw Error('两个通道的评分来源不同');
    channel.reportedEngine = a.engine;
    console.log('双通道通信通过。识图能力和隔离情况由接手方声明。');
  } finally {
    controller.abort();
    await Promise.allSettled(tasks);
  }
}

module.exports = { detect, request, record, readReply, connect };
