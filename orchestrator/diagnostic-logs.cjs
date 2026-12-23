'use strict';
// Only direct .log files in commander_logs are eligible. Never recurse or follow links.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_BYTES = 100 * 1024 * 1024;
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
let index;

// Never include provider messages, paths or parser input in account dialogs.
function storageError(message,error){
  const known=['VAULT_KEY','VAULT_INVALID','VAULT_IO','VAULT_CRYPTO','VAULT_UNAVAILABLE',
    'EACCES','EPERM','ENOSPC','EROFS','EIO','ETIMEDOUT','ECONNREFUSED','ECONNRESET',
    'KeyStoreException','UnrecoverableKeyException','InvalidKeyException','NotAllowedError','SecurityError'];
  const code=[error?.code,error?.message,error?.name].find(value=>known.includes(value));
  return Error(message+'（'+(code||'存储操作失败')+'）');
}

const keyName=/^(?:api[-_ ]?key|CODEBUDDY_(?:API_KEY|AUTH_TOKEN)|auth[-_]?token)$/i;
function maskKeys(text){
  return text.replace(/(?:CODEBUDDY_(?:API_KEY|AUTH_TOKEN)|api[-_ ]?key|auth[-_]?token)\\?["']?\s*[:=：]\s*\\?["']?(?:bearer\s+)?[^\s"',}\]\\]+/gi,'[REDACTED]')
    .replace(/\b(?:ck_|sk-)[\w.+/=-]+/gi,'[REDACTED]');
}
function sanitize(value,mask=x=>x){
  if(typeof value==='string')return maskKeys(mask(value));
  if(Array.isArray(value))return value.map(x=>sanitize(x,mask));
  if(!value||typeof value!=='object'||Buffer.isBuffer(value)||ArrayBuffer.isView(value))return value;
  return Object.fromEntries(Object.entries(value).filter(([k])=>!keyName.test(k)).map(([k,v])=>[maskKeys(mask(k)),sanitize(v,mask)]));
}
function redact(value) {
  return maskKeys(String(value ?? '')).slice(0, 8192)
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\\["']/g, '"')
    .replace(/^.*\b(?:headers?|x-api-key|authorization|cookie)\b.*$/gim, '[REDACTED]')
    .replace(/(?:^|[^a-z0-9])(?:[\w-]{0,80}(?:authorization|cookie|api[-_ ]?key|token|secret|password|credential|access[-_]?key|private[-_]?key)|key|note|密钥|令牌)["']?\s*[:=]\s*[^\r\n]*/gim, ' [REDACTED]')
    .replace(/\b(?:bearer|basic|api[-_ ]?key|token|authorization|cookie)\s+[^\r\n]*/gi, '[REDACTED]')
    .replace(/\b(?:sk|rk|ak|pk|ck|ghp|github_pat|xox[baprs])[-_][\w.-]+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi, '[REDACTED]')
    .replace(/(https?:\/\/)[^\s/]+@/gi, '$1[REDACTED]@')
    .replace(/\b[A-Za-z0-9+/_=-]{32,}\b/g, '[REDACTED]');
}

function laneSummary(name, r, errorClass) {
  const summary = { name, rc: r.rc, seconds: r.elapsed, reads: r.readOk, expected: r.expected, errorClass };
  summary.firstFaultMs = Number.isFinite(r.firstFaultMs) ? r.firstFaultMs : null;
  summary.reason = ['authFailed','rateLimited','quotaExhausted'].includes(r.reason) ? r.reason : null;
  summary.lastEv = /^(?:assistant|system|user|tool_use|tool_call|result|error|init)@\d+(\.\d+)?s$/.test(r.lastEv) ? r.lastEv : null;
  summary.resultSeen = r.resultSeen === true;
  summary.exitCode = Number.isInteger(r.exitCode) ? r.exitCode : null;
  summary.closeMs = Number.isFinite(r.closeMs) ? r.closeMs : null;
  if (summary.reason) return summary;
  if (r.otherTools?.length) summary.otherTools = r.otherTools.slice(0, 8).map(s => redact(s).slice(0, 48));
  if (errorClass && errorClass !== 'cancelled' && errorClass !== 'skipped') {
    summary.reply = redact(r.text || (r.structured && JSON.stringify(r.structured))).slice(0, 1000);
    summary.stderr = redact(r.stderr).slice(0, 600);
    summary.error = redact(r.errors?.join(' ')).slice(0, 400);
  }
  return summary;
}

function trim(now) {
  let removed = 0;
  for (const oldest of index.files) {
    if (index.bytes <= MAX_BYTES && oldest.mtime >= now - MAX_AGE) break;
    try { fs.unlinkSync(oldest.file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    removed++;
    index.bytes -= oldest.size;
  }
  if (removed) index.files.splice(0, removed);
  return removed;
}

function cleanupDiagnosticLogs(dir) {
  if (!dir || path.basename(dir) !== 'commander_logs' || !fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) return;
  const now = Date.now(), files = [];
  let bytes = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.log')) continue;
    const file = path.join(dir, name);
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st?.isFile()) continue;
    files.push({ file, size: st.size, mtime: st.mtimeMs });
    bytes += st.size;
  }
  index = { dir, scanned: now, bytes, files: files.sort((a, b) => a.mtime - b.mtime) };
  const removed = trim(now);
  return { removed, count: index.files.length, bytes: index.bytes };
}

function writeDiagnostic(dir, summary) {
  if (!dir || path.basename(dir) !== 'commander_logs') return;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) return;
    const now = Date.now();
    // Keep the size limit exact for this worker without scanning the job on every packet.
    if (index?.dir !== dir || now - index.scanned >= 60000) cleanupDiagnosticLogs(dir);
    const file = path.join(dir, now + '_' + randomUUID() + '.log');
    const data = JSON.stringify(sanitize(summary)) + '\n';
    fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
    const size = Buffer.byteLength(data);
    index.files.push({ file, size, mtime: now });
    index.bytes += size;
    trim(now);
  } catch { index = null; } // Diagnostics must not block grading.
}

module.exports = { cleanupDiagnosticLogs, writeDiagnostic, laneSummary, redact, sanitize, maskKeys, keyName, storageError };
