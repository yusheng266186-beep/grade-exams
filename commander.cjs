#!/usr/bin/env node
'use strict';
/*
 * Universal Exam Grading Commander v3.0 — Zero-Dependency Pure Node.js Entry Point
 * Modularized into ./orchestrator/*.cjs (no Python runtime required).
 *
 * Modes:
 *   browser           Launch/reuse cross-browser CDP debug window (Edge/Chrome/Brave/Arc)
 *   list-models       Query model catalogs without sending prompts
 *   check-env         Verify Node, chosen single CLI auth, model & synthetic image vision
 *   probe-concurrency Gentle ladder probe (default 4,8 with cooldown) using synthetic PNGs only
 *   calibrate         Read-only export of 5-8 already-graded samples to calibrate rubric boundaries
 *   trial             Benchmark 10–20 distinct papers without submitting
 *   recommend         Show the local comparison, without opening the site or running models
 *   once              Run 1 formal batch + automatic post-submit verification
 *   full              Run full continuous grading (default 4 lanes = 2 pairs x 1 paper = 2/batch) + 25% audit
 *   audit-all         Run a stratified blind audit with independent A/B/C timeouts
 *   verify            Verify any pending submission records (no CLI required)
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { configureConcurrency } = require('./orchestrator/cli-runner.cjs');
const { DEFAULT_EFFORT, DEFAULT_MODEL_DISPLAY, resolveEngine, resolveModelCliId, resolveNodeBin } = require('./orchestrator/config.cjs');
const { cmdCheckEnv, cmdProbeConcurrency } = require('./orchestrator/diagnostics.cjs');
const { runGradeSession } = require('./orchestrator/session.cjs');

const {ALLOWED_EFFORTS,fetchLiveModels,modelInfo,writeCatalogCache}=require('./orchestrator/model-catalog.cjs');
const MODES = new Set(['browser', 'list-models', 'check-env', 'probe-concurrency', 'calibrate', 'trial', 'recommend', 'once', 'full', 'audit-all', 'verify']);
const ENGINES = new Set(['auto', 'doubao', 'codebuddy']);
const MERGES = new Set(['balanced', 'high']);
const SENTINELS = new Set(['third', 'flag']);

const HELP = `Universal Exam Grading Commander v3.0 (Pure Node.js · Single-Primary CLI)

用法:
  node commander.cjs --mode <mode> [选项]

必需参数:
  --mode <mode>               browser | list-models | check-env | probe-concurrency | calibrate |
                              trial | recommend | once | full | audit-all | verify

常用选项:
  --job-dir <dir>             作业目录（含 job.json，默认当前目录）
  --grade-cjs <path>          grade.cjs 路径（默认同目录 grade.cjs）
  --engine <engine>           单主引擎：auto | doubao | codebuddy（默认 auto，绝不混跑双 CLI）
  --mode list-models          只读查询模型、CLI ID、思考强度和积分倍率（auto 查询两个服务，不扣费）
  --model <name>              传给 grade.cjs 的模型显示名（默认 "${DEFAULT_MODEL_DISPLAY}"）
  --model-cli-id <id>         真实 CLI 模型 ID（表外模型必填，防静默回退）
  --effort <level>            思考程度 high | xhigh | max（默认 "${DEFAULT_EFFORT}"）
  --batch-size <1..30>        单批份数（默认 2）
  --chunk-size <1..4>         每次看几份（默认 1，多页建议 1）
  --max-concurrency <int>     全局最大并发会话数（默认 4，每份同时评两次）
  --merge <balanced|high>  给分规则（默认 balanced）
  --sentinel <third|flag>     分项偏差哨兵 ≥2 处理方式（默认 third）
  --audit-rate <0.05..1>      普通卷随机抽查比例（默认 0.25，另加必查卷）
  --hedge-after <sec>         A/B 慢路对冲触发秒数（默认 60）
  --trial-count <10..20>      试评总数（默认 10，剩余不足时全部试评，不提交）
  --levels <list|auto>        并发探测档位（默认 4,8）
  --probe-timeout <sec>       并发探测单路超时（默认 110）
  --probe-p95-limit <sec>     并发探测 P95 上限（默认 95）
  --probe-cooldown <sec>      并发探测档间冷却秒数（默认 20）
  --calibrate-count <int>     样卷校准导出份数（默认 6）
  --confirm-policy            自动完成细则确认口令（仅在教师已明确确认细则后使用）
  --until <int>               限量批阅至第 N 份
  --leave <int>               保留最后 N 份不批
  -h, --help                  显示帮助
`;

function parseCliArgs(argv) {
  const opts = {
    mode: null,
    jobDir: '.',
    gradeCjs: path.join(__dirname, 'grade.cjs'),
    engine: 'auto',
    model: DEFAULT_MODEL_DISPLAY,
    modelCliId: null,
    effort: null,
    batchSize: 2,
    chunkSize: 1,
    merge: 'balanced',
    sentinel: 'third',
    auditRate: 0.25,
    hedgeAfter: 60,
    maxConcurrency: 4,
    trialCount: 10,
    levels: '4,8',
    probeTimeout: 110,
    probeP95Limit: 95,
    probeCooldown: 20,
    calibrateCount: 6,
    confirmPolicy: false,
    until: null,
    leave: null,
    help: false,
  };

  const map = {
    '--mode': ['mode', 'str'],
    '--job-dir': ['jobDir', 'str'],
    '--grade-cjs': ['gradeCjs', 'str'],
    '--engine': ['engine', 'str'],
    '--model': ['model', 'str'],
    '--model-cli-id': ['modelCliId', 'str'],
    '--effort': ['effort', 'str'],
    '--batch-size': ['batchSize', 'int'],
    '--chunk-size': ['chunkSize', 'int'],
    '--merge': ['merge', 'str'],
    '--sentinel': ['sentinel', 'str'],
    '--audit-rate': ['auditRate', 'float'],
    '--hedge-after': ['hedgeAfter', 'float'],
    '--max-concurrency': ['maxConcurrency', 'int'],
    '--trial-count': ['trialCount', 'int'],
    '--levels': ['levels', 'str'],
    '--probe-timeout': ['probeTimeout', 'float'],
    '--probe-p95-limit': ['probeP95Limit', 'float'],
    '--probe-cooldown': ['probeCooldown', 'float'],
    '--calibrate-count': ['calibrateCount', 'int'],
    '--until': ['until', 'int'],
    '--leave': ['leave', 'int'],
  };

  for (let i = 0; i < argv.length; i++) {
    let tok = argv[i];
    if (tok === '-h' || tok === '--help') {
      opts.help = true;
      continue;
    }
    if (tok === '--confirm-policy') {
      opts.confirmPolicy = true;
      continue;
    }
    let val = null;
    const eq = tok.indexOf('=');
    if (eq > 0 && tok.startsWith('--')) {
      val = tok.slice(eq + 1);
      tok = tok.slice(0, eq);
    }
    const spec = map[tok];
    if (!spec) throw Error(`未知参数: ${tok}`);
    if (val === null) {
      if (i + 1 >= argv.length) throw Error(`参数 ${tok} 缺少取值`);
      val = argv[++i];
    }
    const [key, kind] = spec;
    if (kind === 'str') {
      opts[key] = val;
    } else if (kind === 'int') {
      if (!/^-?\d+$/.test(val)) throw Error(`参数 ${tok} 须为整数，收到: ${val}`);
      opts[key] = Number(val);
    } else {
      const n = Number(val);
      if (!Number.isFinite(n)) throw Error(`参数 ${tok} 须为有效数字，收到: ${val}`);
      opts[key] = n;
    }
  }
  return opts;
}

let tracker;
function cliInfo(engine){
  const {identity}=require('./engine/policy.cjs');
  const cb=engine==='codebuddy',env=process.env;
  const api=cb&&!!(env.CODEBUDDY_API_KEY||env.CODEBUDDY_AUTH_TOKEN);
  const site=env.CODEBUDDY_INTERNET_ENVIRONMENT==='internal'||!api&&!env.CODEBUDDY_INTERNET_ENVIRONMENT?'internal':'global';
  const serviceRoute=cb?(env.CODEBUDDY_BASE_URL?identity(['custom',env.CODEBUDDY_BASE_URL.replace(/\/$/,'')]):site):undefined;
  return {profileId:api?'env':'qr',authMode:api?'api':'qr',serviceRoute,switchedAt:null};
}
function trackUsage(engine,jobDir,info){
  const {identity}=require('./engine/policy.cjs');
  const {configure}=require('./orchestrator/cli-context.cjs');
  const store=require('./orchestrator/usage-ledger.cjs').ledger(path.join(jobDir,'records'),()=>console.error('本作业用量账本无法读写。'));
  tracker=store.track(engine,info,identity(jobDir));
  configure({...info,standalone:true},tracker.receive);
}
async function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`参数错误：${e.message}\n运行 \`node commander.cjs --help\` 查看帮助。`);
    return 2;
  }
  if (args.help) {
    console.log(HELP);
    return 0;
  }

  if (!args.mode || !MODES.has(args.mode)) {
    console.error(`参数错误：必须通过 --mode 指定合法模式 (${[...MODES].join(' | ')})`);
    return 2;
  }
  if (!ENGINES.has(args.engine)) {
    console.error(`参数错误：--engine 仅支持 ${[...ENGINES].join(' | ')}`);
    return 2;
  }
  if(args.mode==='list-models'){
    let found=false;
    for(const engine of args.engine==='auto'?['doubao','codebuddy']:[args.engine]){
      try{
        const models=await fetchLiveModels(engine);
        if(process.env.JW_MODEL_CATALOG)writeCatalogCache(process.env.JW_MODEL_CATALOG,engine,models,cliInfo(engine).serviceRoute);
        console.log(engine+' · '+models.length+' 个模型');
        for(const m of models)console.log([m.name,m.cliId,m.efforts.join('/'),m.credits==null?'—':'x'+m.credits.toFixed(2)+' 积分'].join('\t'));
        found=true;
      }catch(e){console.error(engine+' · '+e.message);}
    }
    return found?0:1;
  }
  if (!MERGES.has(args.merge)) {
    console.error(`参数错误：--merge 仅支持 ${[...MERGES].join(' | ')}`);
    return 2;
  }
  if (!SENTINELS.has(args.sentinel)) {
    console.error(`参数错误：--sentinel 仅支持 ${[...SENTINELS].join(' | ')}`);
    return 2;
  }
  if (![1, 2, 3, 4].includes(args.chunkSize)) {
    console.error('参数错误：--chunk-size 须为 1、2、3 或 4');
    return 2;
  }
  if (args.trialCount<10||args.trialCount>20) {
    console.error('--trial-count 请填 10 到 20 之间的整数');
    return 2;
  }
  if (args.maxConcurrency < 1||args.maxConcurrency>24) {
    console.error('参数错误：--max-concurrency 请填 1 到 24 之间的整数');
    return 2;
  }
  if (args.hedgeAfter <= 0) {
    console.error('参数错误：--hedge-after 必须 > 0');
    return 2;
  }
  if (args.batchSize < 1 || args.batchSize > 30) {
    console.error('参数错误：--batch-size 须为 1 至 30 的整数');
    return 2;
  }

  // Always normalize paths to absolute so commander and grade.cjs share the exact same job.json.
  args.jobDir = path.resolve(args.jobDir);
  args.gradeCjs = path.resolve(args.gradeCjs);
  const nodeBin = resolveNodeBin(path.dirname(args.gradeCjs));

  if (args.mode === 'recommend') {
    const report=require('./engine/pilot.cjs').recommend(args.jobDir);
    console.log(JSON.stringify(report,null,2));
    return 0;
  }
  if (args.mode === 'browser') {
    const r = spawnSync(nodeBin, [args.gradeCjs, '--browser'], { stdio: 'inherit' });
    return r.status ?? 1;
  }
  if (args.mode === 'calibrate') {
    const r = spawnSync(nodeBin, [args.gradeCjs, args.jobDir, '--calibrate', String(args.calibrateCount)], { stdio: 'inherit' });
    return r.status ?? 1;
  }
  if (args.mode === 'verify') {
    args.effort ??= DEFAULT_EFFORT;
    return runGradeSession(args, null, null);
  }

  const engine = resolveEngine(args.engine);
  const info=cliInfo(engine);
  require('./orchestrator/cli-context.cjs').configure({...info,standalone:true});
  const modelCliId = resolveModelCliId(engine, args.model, args.modelCliId);
  const efforts=modelInfo(engine,modelCliId)?.efforts??ALLOWED_EFFORTS;
  args.effort??=efforts[0];
  if(!efforts.includes(args.effort))throw Error('当前模型支持的思考强度为 '+efforts.join('、')+'。');
  configureConcurrency(args.maxConcurrency);
  trackUsage(engine,args.jobDir,info);

  if (args.mode === 'check-env') {
    await cmdCheckEnv(engine, args.model, modelCliId, args.effort, args.gradeCjs);
    return 0;
  }
  if (args.mode === 'probe-concurrency') {
    let lvls;
    if (args.levels.trim().toLowerCase() === 'auto') {
      const fullLanes = Math.ceil(30 / args.chunkSize) * 2;
      lvls = [4, 8, 12, 16, 20, 24, 30].filter(x => x < fullLanes).concat(fullLanes);
    } else {
      const rawParts = args.levels.split(',').map(x => x.trim()).filter(Boolean);
      if (!rawParts.length || !rawParts.every(p => /^\d+$/.test(p) && Number(p) >= 1)) {
        console.error('参数错误：--levels 必须为逗号分隔的正整数列表（如 4,8）');
        return 2;
      }
      lvls = rawParts.map(Number);
    }
    const outF = args.jobDir !== path.resolve('.') ? path.join(args.jobDir, 'records', 'concurrency-probe.json') : null;
    await cmdProbeConcurrency(engine, args.model, modelCliId, args.effort, lvls, args.chunkSize, outF, {
      laneTimeout: args.probeTimeout,
      p95Limit: args.probeP95Limit,
      hedgeAfter: args.hedgeAfter,
      cooldownSec: args.probeCooldown,
    });
    return 0;
  }
  return runGradeSession(args, engine, modelCliId);
}

main()
  .finally(async()=>{
    await require('./orchestrator/cli-runner.cjs').drainUsage();
    tracker?.close();
  })
  .then(code => process.exit(code ?? 0))
  .catch(err => {
    console.error(err?.message || err);
    process.exit(1);
  });
