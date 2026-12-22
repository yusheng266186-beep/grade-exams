'use strict';
// Engine configuration defaults, preset native-multimodal model ID mapping,
// cross-platform CLI discovery, and timestamped logging.
const fs = require('node:fs');
const path = require('node:path');

const {BUILTIN_MODELS,resolveDynamicCliId}=require('./model-catalog.cjs');
const DEFAULT_MODEL_DISPLAY = 'DeepSeek V4.1 Flash';
const DEFAULT_EFFORT = 'high';

const ENGINE_DEFAULTS = Object.fromEntries(Object.entries(BUILTIN_MODELS).map(([bin,models])=>[bin,{
  bin,modelCliId:models[0].cliId,engineLabel:bin+'-cli',
  modelMap:Object.fromEntries(models.flatMap(({name,cliId})=>[[name,cliId],[cliId,cliId]]))
}]));

function ts() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function log(msg) {
  console.log(`[${ts()}] ${msg}`);
}

function findBin(name) {
  if (process.env.JW_CLI_ROOT && ['codebuddy','doubao'].includes(name)) {
    const file = path.join(process.env.JW_CLI_ROOT, name === 'codebuddy'
      ? 'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy'
      : 'doubao/doubao' + (process.platform === 'win32' ? '.exe' : ''));
    if (!fs.existsSync(file)) throw Error('内置组件缺失，请重新安装程序。');
    return file;
  }
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const isWin = process.platform === 'win32';
  const exts = isWin
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  const hasExt = isWin && /\.[a-z0-9]+$/i.test(name);
  for (const dir of dirs) {
    const candidates = hasExt ? [path.join(dir, name)] : exts.map(ext => path.join(dir, name + ext.toLowerCase())).concat(isWin ? exts.map(ext => path.join(dir, name + ext)) : []);
    for (const full of new Set(candidates)) {
      try {
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        if (!isWin) fs.accessSync(full, fs.constants.X_OK);
        return full;
      } catch {}
    }
  }
  return null;
}

function resolveNodeBin(scriptDir) {
  if (process.platform === 'win32') {
    const bundled = path.join(scriptDir, 'runtime', 'node.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  return process.execPath;
}

function resolveEngine(requested) {
  if (requested === 'doubao' || requested === 'codebuddy') {
    if (!findBin(ENGINE_DEFAULTS[requested].bin)) {
      throw Error(
        `指定的 CLI \`${requested}\` 未安装或不在 PATH 中。请先安装登录，或切由当前 Agent 直接派发独立子代理执行 exchange 协议。`
      );
    }
    return requested;
  }
  for (const cand of ['doubao', 'codebuddy']) {
    if (findBin(ENGINE_DEFAULTS[cand].bin)) return cand;
  }
  throw Error(
    '本机未检测到 `doubao` 或 `codebuddy` CLI。请安装任一 CLI 并登录，或由当前 Agent 按 SKILL.md 降级派发独立子代理接手评分。'
  );
}

function resolveModelCliId(engine, modelDisplay, explicitCliId = null) {
  const id=String(explicitCliId||modelDisplay).trim();
  if(/^auto$/i.test(id)||engine==='doubao'&&id==='9'||engine==='codebuddy'&&id==='default-model')
    throw Error('请选择明确的阅卷模型，不能使用 Auto。');
  if (explicitCliId && String(explicitCliId).trim()) return String(explicitCliId).trim();
  const map = ENGINE_DEFAULTS[engine]?.modelMap;
  const mapped = map && Object.hasOwn(map,modelDisplay) ? map[modelDisplay] : resolveDynamicCliId(engine,modelDisplay);
  if (mapped) return mapped;
  throw Error(
    `模型 \`${modelDisplay}\` 未在 \`${engine}\` 的预置映射表中。为防止误用默认模型并写入错误台账，请显式传入 \`--model-cli-id <真实CLI模型ID>\`。`
  );
}

module.exports = {
  DEFAULT_MODEL_DISPLAY,
  DEFAULT_EFFORT,
  ENGINE_DEFAULTS,
  ts,
  log,
  findBin,
  resolveNodeBin,
  resolveEngine,
  resolveModelCliId,
};
