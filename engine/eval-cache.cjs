'use strict';
// Only uncommitted work lives here. Never feed a formal rating into a blind audit.
const fs = require('node:fs');
const path = require('node:path');
const { hash } = require('./policy.cjs');
const { save } = require('./records.cjs');
const { PROMPT_VERSION } = require('../orchestrator/prompt-and-validate.cjs');

const imageKey = pages => hash(pages.map(x => x.split(',')[1]).join('|'));

function openEvalCache(dir, scope, policy, phase, log, options = {}) {
  const file = path.join(dir, scope + (phase === 'formal' ? '' : '-' + phase) + '-eval-cache.json');
  const { id, model, effort } = policy;
  const engine = policy.engine || options.engine;
  const serviceRoute = options.serviceRoute || policy.serviceRoute || 'internal';
  const cacheKey = JSON.stringify([id, engine, model, effort, PROMPT_VERSION, options.cliId, phase, options.context, ...(serviceRoute==='internal'?[]:[serviceRoute])]);
  const evalCache = new Map(), roleCache = new Map();
  // An unbound exchange can change providers between runs. Do not import
  // persisted ratings unless we can identify the engine (or adapter).
  const bound = engine && engine !== 'exchange' && (engine !== 'adapter' || options.cliId);
  if (bound && fs.existsSync(file)) {
    try {
      const old = JSON.parse(fs.readFileSync(file, 'utf8'));
      // Desktop policy IDs already included the engine before per-role caching.
      const legacy = serviceRoute==='internal' && phase === 'formal' && policy.engine && old.promptVersion == null &&
        old.cacheKey === [id, model, effort].join('|') && (!old.engine || old.engine === engine);
      const matches = old.cacheKey === cacheKey && old.promptVersion === PROMPT_VERSION &&
        old.policy === id && old.engine === engine && old.model === model && old.effort === effort;
      if (legacy || matches) {
        for (const [key, value] of Object.entries(old.items || {})) evalCache.set(key, value);
        if (!legacy) for (const [key, value] of Object.entries(old.roles || {})) roleCache.set(key, value);
      }
    } catch (e) {
      log('忽略无法读取的评分缓存。' + e.message);
    }
  }
  function persist() {
    if (!bound) return;
    try {
      if (!evalCache.size && !roleCache.size) return fs.rmSync(file, { force: true });
      save(file, { cacheKey, serviceRoute, policy: id, engine, model, effort, promptVersion: PROMPT_VERSION,
        items: Object.fromEntries(evalCache), roles: Object.fromEntries(roleCache) });
    } catch (e) {
      log('本地评分缓存写入失败。' + e.message);
    }
  }
  function forget(rows) {
    for (const { imgKey } of rows) {
      evalCache.delete(imgKey);
      roleCache.delete(imgKey);
    }
    persist();
  }
  return { evalCache, roleCache, onCacheUpdate: persist, forget };
}

module.exports = { openEvalCache, imageKey };
