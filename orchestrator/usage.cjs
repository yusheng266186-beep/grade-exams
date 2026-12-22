'use strict';
// CodeBuddy stream-json reports cumulative totals at three different scopes.
const number = x => Number.isFinite(x) && x >= 0 ? x : null;
function credits(total) {
  const value = total?.hasCredits === false || total?.creditStatus === 'unknown' ? null : number(total?.credits);
  return { credits: value, creditStatus: total?.creditStatus === 'partial' ? 'partial' : value == null ? 'unknown' : 'known' };
}
function tokens(u) {
  const total = number(u?.total_tokens ?? u?.totalTokens);
  if (total != null) return { tokens: total, tokenStatus: 'known' };
  const parts = [u?.input_tokens ?? u?.inputTokens ?? u?.prompt_tokens,
    u?.output_tokens ?? u?.outputTokens ?? u?.completion_tokens,
    u?.cache_read_input_tokens ?? u?.cacheReadTokens, u?.cache_creation_input_tokens ?? u?.cacheWriteTokens].map(number);
  return { tokens: parts.every(x => x == null) ? null : parts.reduce((a,b) => a + (b ?? 0), 0),
    tokenStatus: parts.every(x => x == null) ? 'unknown' : parts[0] == null || parts[1] == null ? 'partial' : 'known' };
}
function sum(rows) {
  const out = { starts: 0, modelCalls: 0 };
  for (const r of rows) {
    out.starts += r.starts || 0;
    out.modelCalls += r.modelCalls || 0;
  }
  for (const [key,status] of [['credits','creditStatus'],['tokens','tokenStatus']]) {
    const known = rows.filter(r => number(r[key]) != null && r[status] !== 'unknown');
    out[key] = known.length ? known.reduce((a,r) => a+r[key],0) : null;
    out[status] = !known.length && !rows.some(r => r[status]==='partial') ? 'unknown' :
      known.length === rows.length && rows.every(r => r[status]==='known') ? 'known' : 'partial';
  }
  return out;
}
function meter() {
  const sessions = new Map();
  let current = '';
  function observe(ev) {
    if (ev.session_id) {
      if (!current && sessions.has('')) {
        sessions.set(ev.session_id,sessions.get(''));
        sessions.delete('');
      }
      current = ev.session_id;
    }
    const meta = ev._meta || {}, turn = meta['codebuddy.ai/turnUsage'];
    if (!turn && !['result','assistant'].includes(ev.type)) return false;
    if (!sessions.has(current)) sessions.set(current, { turns: new Map(), messages: new Set() });
    const s = sessions.get(current);
    if (ev.type === 'assistant' && ev.message?.id) s.messages.add(ev.message.id);
    if (turn && typeof turn==='object') {
      const id = turn.requestId ?? ev._requestId ?? meta['codebuddy.ai/requestId'] ?? '';
      // A new turn makes the previous session totals stale until the next result.
      if(!s.turns.has(id)){s.usage=null;s.cost=null;}
      const t = s.turns.get(id) || { stages: new Map() };
      if (!t.final || ev.type === 'result') {
        if (Array.isArray(turn.stages)) {
          t.stages.clear();
          for (const stage of turn.stages) if (stage?.id) t.stages.set(stage.id, stage);
        }
        if (turn.stage?.id) t.stages.set(turn.stage.id, turn.stage);
        t.total = turn.total;
        t.final = turn.kind === 'snapshot' || ev.type === 'result';
        s.turns.set(id, t);
      }
    }
    if (ev.type === 'result') {
      const cost = meta['codebuddy.ai/sessionCost'];
      s.cost = cost?.total ?? cost ?? s.cost;
      s.usage = ev.usage ?? s.usage;
      s.completed = !ev.is_error && !!(ev.result || ev.structured_output);
    }
    return true;
  }
  function read() {
    return sum([...sessions.values()].map(s => {
      const turns = [...s.turns.values()].map(({ stages, total }) => {
        const items = [...stages.values()].map(x => ({ ...credits(x), ...tokens(x.usage),
          modelCalls: x.source === 'tool' || String(x.id).startsWith('generation-tool:') ? 0 : 1 }));
        const r = sum(items);
        if (total && typeof total==='object' && ('creditStatus' in total || 'credits' in total)) Object.assign(r, credits(total));
        if (total?.usage) Object.assign(r, tokens(total.usage));
        return r;
      });
      const r = sum(turns), cost = s.cost;
      // hasCredits only promises at least one receipt. Never upgrade an explicit partial/unknown turn.
      if (!turns.length && cost) {
        Object.assign(r, credits(cost));
        if (r.creditStatus==='known' && !cost.creditStatus && cost.modelCalls>1) r.creditStatus='partial';
      }
      const reported = [s.usage,cost?.usage].map(tokens);
      const usage = reported.find(x => x.tokenStatus==='known') || reported.find(x => x.tokens != null);
      if (usage) Object.assign(r, usage);
      r.modelCalls = number(cost?.modelCalls ?? s.usage?.model_calls) ??
        (r.modelCalls || s.messages.size || (!turns.length && s.completed ? 1 : 0));
      return r;
    }));
  }
  return { observe, read };
}

function resetTime(x) {
  if (typeof x === 'string' && /^\d+$/.test(x)) x=Number(x);
  if(typeof x!=='string'&&typeof x!=='number')return null;
  const ms = typeof x === 'string' ? Date.parse(x) : x < 1e12 ? x * 1000 : x;
  return Number.isFinite(ms) && ms > 0 && ms < 8640000000000000 ? new Date(ms).toISOString() : null;
}
// Never classify normal answer text or prompts as service errors.
function serviceFailure(r) {
  let quota, resetAt, exhausted = false;
  const parts = [];
  function visit(x,depth=0) {
    if (x == null || depth>6) return;
    if (typeof x !== 'object') { parts.push(String(x)); return; }
    if (Array.isArray(x)) { for (const item of x) visit(item,depth+1); return; }
    if (x.category === 'auth') parts.push('authentication failed');
    resetAt ||= resetTime(x.resetAt ?? x.reset_at ?? x.quota?.resetAt);
    const left = x.quota?.remaining ?? x.quota?.available ?? x.quota?.left ?? x.quota;
    if (number(left)!=null || typeof left==='string' && /^\d+$/.test(left)) quota=Number(left);
    exhausted ||= left===0 || left==='0' || x.quota?.exhausted===true || x.quota?.status==='exhausted' || x.quota==='exhausted';
    for (const [key,value] of Object.entries(x)) {
      if (/^(status(_?code)?|code|(?:biz|business|error)_?code|message|reason|type|error|errors_info|data|detail|info|errors)$/i.test(key)) visit(value,depth+1);
    }
  }
  const serviceLine = /^\s*(?:HTTP(?:\/[\d.]+)?\s+|(?:API |HTTP )?error\s*[:=]?\s*|(?:status(?: code)?|code)\s*[:=]\s*)\d{3,}\b|^\s*(?:401 Unauthorized|403 Forbidden|unauthorized|invalid (?:api key|token)|authentication failed|not logged in|请先登录|鉴权失败)/i;
  function inspect(ev,stderr=false) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type==='error'||ev.is_error===true||ev.category==='auth'||ev.level==='error') {
      visit(ev);
      if (ev.type==='error'||ev.is_error===true) visit(ev.result);
    } else {
      if (stderr && !ev.type && typeof ev.message==='string' && serviceLine.test(ev.message)) parts.push(ev.message);
      visit({errors:ev.errors,errors_info:ev.errors_info,error:ev.error,code:ev.code,status:ev.status??ev.statusCode??ev.status_code,
        bizCode:ev.bizCode??ev.businessCode??ev.error_code??ev.errorCode,quota:ev.quota,resetAt:ev.resetAt??ev.reset_at});
    }
  }
  inspect(r);
  if (typeof r.stderr === 'object') inspect(r.stderr,true);
  if (typeof r.stderr === 'string') {
    for (const line of r.stderr.split(/\r?\n/)) {
      if (/^\s*\{/.test(line)) {
        try { inspect(JSON.parse(line),true); } catch {} // partial stream event
      } else if (serviceLine.test(line)) parts.push(line);
    }
  }
  const blob = parts.join(' ');
  const reason = /\b(401|403)\b|unauthori[sz]ed|invalid[_ -]?(?:api[_ -]?key|token)|authentication[_ -]?(failed|error)|not logged in|鉴权失败|登录已失效|请先登录/i.test(blob) ? 'authFailed' :
    exhausted || /\b402\b|insufficient[_ -]?(quota|balance|credits?)|(?:quota|credits?|balance)[_ -]?(exhausted|insufficient|depleted|exceeded)|(?:积分|额度|余额|配额)(?:已)?(?:不足|耗尽|用完|用尽)|超出配额/i.test(blob) ? 'quotaExhausted' :
    /\b(429|6004|710022004)\b|capacity_exceeded|too many requests|rate[_ -]?limit|请求过多|限流|请求频繁/i.test(blob) ? 'rateLimited' : null;
  return {reason,rateLimited:reason==='rateLimited'||reason==='quotaExhausted',...(quota!=null?{quota}:{}),...(resetAt?{resetAt}:{})};
}
module.exports = {meter, sum, serviceFailure, resetTime};
