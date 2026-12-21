'use strict';
// Cross-browser discovery & isolated CDP debug window launcher (macOS / Windows).
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const CHROMIUM_UA = /^(?:Edg|Edge|Chrome|Chromium|Brave)\//i;

function locations(platform = process.platform, home = os.homedir(), env = process.env) {
  if (platform === 'darwin') {
    const base = path.posix.join(home, 'Library/Application Support');
    const apps = ['/Applications', path.posix.join(home, 'Applications')];
    const rels = [
      'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      'Google Chrome.app/Contents/MacOS/Google Chrome',
      'Brave Browser.app/Contents/MacOS/Brave Browser',
      'Arc.app/Contents/MacOS/Arc',
      'Chromium.app/Contents/MacOS/Chromium',
    ];
    const candidates = [];
    for (const r of rels) for (const a of apps) candidates.push(path.posix.join(a, r));
    return {
      profile: path.posix.join(base, 'GradeExams', 'Edge'),
      daily: path.posix.join(base, 'Microsoft Edge'),
      candidates,
    };
  }
  if (platform === 'win32' && env.LOCALAPPDATA && path.win32.isAbsolute(env.LOCALAPPDATA)) {
    const base = env.LOCALAPPDATA;
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, base].filter(Boolean);
    const rels = [
      'Microsoft\\Edge\\Application\\msedge.exe',
      'Google\\Chrome\\Application\\chrome.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ];
    const candidates = [];
    for (const r of rels) for (const root of roots) candidates.push(path.win32.join(root, r));
    return {
      profile: path.win32.join(base, 'GradeExams', 'Edge'),
      daily: path.win32.join(base, 'Microsoft', 'Edge', 'User Data'),
      candidates,
    };
  }
  throw Error('在线阅卷需要 Windows 或 macOS 上的 Chromium 系浏览器（Edge / Chrome / Brave 等）');
}

function endpoint(text) {
  const [port, route = '/devtools/browser'] = text.trim().split(/\r?\n/);
  if (!/^[1-9]\d{0,4}$/.test(port) || +port > 65535 || !/^\/devtools\/browser(?:\/[a-z0-9-]+)?$/i.test(route)) {
    throw Error('浏览器调试入口无效');
  }
  return 'ws://127.0.0.1:' + port + route;
}

function address(folder) {
  try {
    return endpoint(fs.readFileSync(path.join(folder, 'DevToolsActivePort'), 'utf8'));
  } catch (e) {
    if (['EPERM', 'EACCES'].includes(e.code)) {
      throw Error('没有权限读取该浏览器目录。请用同一系统用户在普通终端运行专窗和阅卷脚本');
    }
    return null;
  }
}

async function running(folder) {
  const ws = address(folder);
  if (!ws) return null;
  const u = new URL(ws);
  try {
    const response = await fetch('http://127.0.0.1:' + u.port + '/json/version', {
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return null;
    const obj = await response.json();
    if (!CHROMIUM_UA.test(obj.Browser) || new URL(obj.webSocketDebuggerUrl).pathname !== u.pathname) return null;
    return ws;
  } catch {
    return null;
  }
}

function command(platform = process.platform, home = os.homedir(), env = process.env) {
  const { profile, candidates } = locations(platform, home, env);
  return {
    profile,
    candidates,
    args: [
      '--user-data-dir=' + profile,
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--restore-last-session',
      'https://www.istudyway.com.cn/zhihuiyun/login/pc/login.html#/',
    ],
  };
}

async function resolveBrowser(current = false, mayLaunch = true) {
  const { profile, daily } = locations();
  if (current) {
    const ws = address(daily);
    if (!ws) throw Error('原浏览器尚未开启本次调试。可去掉 --current 使用阅卷专窗');
    return ws;
  }
  const existing = await running(profile);
  if (existing) return existing;
  if (!mayLaunch) throw Error('阅卷专窗已关闭。重新启动专窗，登录后用原作业目录继续');
  if (process.platform === 'darwin' && (process.env.CODEX_SANDBOX || process.env.APP_SANDBOX_CONTAINER_ID)) {
    throw Error('请在 Mac 普通终端运行 node grade.cjs --browser 启动专窗，再在此连接');
  }
  const { candidates, args } = command();
  const exe = candidates.find(f => fs.existsSync(f));
  if (!exe) throw Error('未找到已安装的 Edge / Chrome / Brave 等 Chromium 系浏览器');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  console.log('正在打开本机阅卷专窗（' + path.basename(exe) + '），首次请登录并打开目标题。');
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', shell: false });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', () => reject(Error('浏览器启动失败，请检查本机安装')));
  });
  child.unref();
  for (let i = 0; i < 60; i++) {
    await wait(300);
    const ws = await running(profile);
    if (ws) return ws;
  }
  throw Error('专窗未就绪。请检查是否允许远程调试，或关闭未正常启动的阅卷专窗后再试。日常窗口无需关闭。');
}

module.exports = { CHROMIUM_UA, locations, command, endpoint, running, resolveBrowser };
