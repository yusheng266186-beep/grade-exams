'use strict';
// Engine configuration defaults, preset native-multimodal model ID mapping,
// cross-platform CLI discovery, and timestamped logging.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MODEL_DISPLAY = 'DeepSeek V4.1 Flash';
const DEFAULT_EFFORT = 'max';

const ENGINE_DEFAULTS = {
  doubao: {
    bin: 'doubao',
    modelCliId: 'person-deepseek-v4-1-flash-261017',
    engineLabel: 'doubao-cli',
    modelMap: {
      'DeepSeek V4.1 Flash': 'person-deepseek-v4-1-flash-261017',
      'person-deepseek-v4-1-flash-261017': 'person-deepseek-v4-1-flash-261017',
      'GLM 5.3 Flash': 'person-glm-5-3-flash-261111',
      'person-glm-5-3-flash-261111': 'person-glm-5-3-flash-261111',
      'GLM 5.4': 'person-glm-5-4',
      'person-glm-5-4': 'person-glm-5-4',
      'DeepSeek V4 Pro': 'person-deepseek-v4-pro-ga-260813',
      'person-deepseek-v4-pro-ga-260813': 'person-deepseek-v4-pro-ga-260813',
      'Qwen 4 Max': 'person-qwen4-max',
      'person-qwen4-max': 'person-qwen4-max',
    },
  },
  codebuddy: {
    bin: 'codebuddy',
    modelCliId: 'deepseek-v4.1-flash',
    engineLabel: 'codebuddy-cli',
    modelMap: {
      'DeepSeek V4.1 Flash': 'deepseek-v4.1-flash',
      'deepseek-v4.1-flash': 'deepseek-v4.1-flash',
      'GLM 5.3 Flash': 'glm-5.3-flash',
      'glm-5.3-flash': 'glm-5.3-flash',
      'GLM 5.3 FlashX': 'glm-5.3-flashx',
      'glm-5.3-flashx': 'glm-5.3-flashx',
      'GLM 5.4': 'glm-5.4',
      'glm-5.4': 'glm-5.4',
      Hy4: 'hy4std',
      hy4std: 'hy4std',
    },
  },
};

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
  if (explicitCliId && String(explicitCliId).trim()) return String(explicitCliId).trim();
  const mapped = ENGINE_DEFAULTS[engine]?.modelMap?.[modelDisplay];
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
