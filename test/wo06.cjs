'use strict';
// All exchanges, synthetic images, subprocesses, and diagnostic logs live in the test sandbox.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { modelAgent, screenAndGrade, reviewAgent, PROMPT_VERSION } = require('../engine/grading.cjs');
const { connect, request } = require('../engine/bridge.cjs');
const { openEvalCache, imageKey } = require('../engine/eval-cache.cjs');
const { choose, compareGraded, audit, report } = require('../engine/audit.cjs');
const { buildPrompt } = require('../orchestrator/prompt-and-validate.cjs');
const cli = require('../orchestrator/cli-runner.cjs');
const { cleanupDiagnosticLogs, redact } = require('../orchestrator/diagnostic-logs.cjs');

const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const write = (f, x) => fs.writeFileSync(f, JSON.stringify(x));
const quiet = () => {};
const policy = { id: 'p1', engine: 'codebuddy', model: 'fixture', effort: 'high', text: '独立判读测试',
  limits: [10], step: 1, question: '18', maxScore: 10 };
const job = { question: '18', criteria: [{ key: '求解', points: 10 }], step: 1 };
const ok = (id, total) => ({ id, status: 'OK', total, points: [total], note: '合成样例评分' });
const signal = () => new AbortController().signal;
function image(n) {
  const bytes = Buffer.alloc(300, n);
  bytes.writeUInt32BE(0x89504e47);
  return 'data:image/png;base64,' + bytes.toString('base64');
}

async function cacheTest(tmp) {
  const channel = {
    model:policy.model, effort:policy.effort, mode:'exchange',
    dispatch(reqPath) {
      const req=read(reqPath);
      if(req.operation==='score') assert.equal(req.phase,'revision');
      write(path.join(path.dirname(reqPath),'result.json'),{
        ticket:req.ticket, session:randomUUID(), isolated:true, model:req.model, effort:req.effort,
        engine:req.operation==='probe'?'fixture-engine':'wrong-engine', vision:true,
      });
    },
  };
  await connect(channel,tmp,signal());
  assert.equal(channel.reportedEngine,'fixture-engine');
  const packet=fs.mkdtempSync(path.join(tmp,'packet-'));
  await assert.rejects(request(channel,packet,signal(),{operation:'score',phase:'revision',
    model:policy.model,effort:policy.effort}),/评分来源/);
  const file = path.join(tmp, 'formal-eval-cache.json');
  const open = (patch = {}) => openEvalCache(tmp, 'formal', { ...policy, ...patch }, 'formal', quiet);
  const rows = [1, 2, 3].map(n => {
    const pngs = [image(0), image(n)];
    return { id: '0' + n, pngs, png: pngs[0], imgKey: imageKey(pngs) };
  });
  assert.equal(new Set(rows.map(r => r.imgKey)).size, 3);
  const calls = [];
  let fail = 'A';
  let release;
  const waitForA = new Promise(resolve => { release = resolve; });
  const agent = modelAgent({
    mode: 'exchange', model: policy.model, effort: policy.effort,
    async dispatch(reqPath) {
      const dir = path.dirname(reqPath);
      const req = read(reqPath);
      assert.equal(req.phase, 'formal');
      assert.equal(req.promptVersion, PROMPT_VERSION);
      const text = buildPrompt(req, dir, job);
      assert.equal(text.split('未划除的最终笔迹').length, 2);
      assert.match(text, /相邻两行.*位置和两种读法.*禁止按参考答案猜测/);
      assert.equal(text.includes('最短独立验算'), req.role === 'B');
      const ns = req.images.map(x => fs.readFileSync(path.join(dir, x.files[1]))[4]);
      calls.push([req.role, ns]);
      if (req.role === 'A') await waitForA;
      if (req.role === fail) throw Object.assign(Error('timeout'), { timedOut: true });
      const papers = req.images.map(({ id }, i) => ok(id, ({
        A: [0, 1, 2, 3], B: [0, 1, 6, 8], C: [0, 0, 5, 7],
      })[req.role][ns[i]])).reverse();
      if (fail === 'invalid') papers[0].total = -1;
      write(path.join(dir, 'result.json'), { ticket: req.ticket, engine: 'codebuddy-cli', model: req.model,
        effort: req.effort, session: randomUUID(), isolated: true, papers });
    },
  }, signal(), policy, path.join(tmp, 'model-log.jsonl'));
  const run = (ratings, list = rows) => screenAndGrade(list, agent, quiet, [10], 1, false, {
    ...ratings, chunkSize: 3, batchCap: 3,
  });
  const first = run(open());
  await new Promise(resolve => setImmediate(resolve));
  const partial = read(file);
  assert.deepEqual(calls, [['A',[1,2,3]],['B',[3,2,1]]]);
  assert.deepEqual(rows.map(r => partial.roles[r.imgKey].B.total), [1,6,8]);
  assert.deepEqual(Object.keys(partial.items), []);
  assert.equal(partial.promptVersion, PROMPT_VERSION);
  release();
  await assert.rejects(first, /timeout/);
  for (const patch of [{engine:'doubao'}, {model:'other'}, {effort:'max'}, {id:'p2'}]) {
    assert.equal(open(patch).roleCache.size, 0);
  }
  write(file, { ...partial, promptVersion: PROMPT_VERSION - 1 });
  assert.equal(open().roleCache.size, 0);
  write(file, partial);
  fail = 'C';
  calls.length = 0;
  await assert.rejects(run(open()), /timeout/);
  assert.deepEqual(calls, [['A',[1,2,3]],['C',[2,3]]]);
  assert.ok(rows.every(r => !read(file).roles[r.imgKey].C));
  fail = '';
  calls.length = 0;
  const results = await run(open());
  assert.deepEqual(calls, [['C',[2,3]]]);
  assert.deepEqual(results.map(r => r.score), [1,6,8]);
  assert.deepEqual(results.map(r => r.c?.total), [undefined,5,7]);
  assert.equal(read(file).roles[rows[2].imgKey].C.total, 7);
  assert.ok(results[1].sentinelFlag && results[1].needThird);
  // Lose the merged entry, reorder the batch, and drop a different role for each image.
  const saved = read(file);
  delete saved.roles[rows[0].imgKey].A;
  delete saved.roles[rows[1].imgKey].B;
  write(file, { ...saved, items: {} });
  calls.length = 0;
  const reordered = [...rows].reverse().map((r,i) => ({ ...r, id: rows[i].id }));
  assert.deepEqual((await run(open(), reordered)).map(r => r.score), [8,6,1]);
  assert.deepEqual(calls,[['A',[1]],['B',[2]]]);
  write(file, { cacheKey: 'p1|fixture|high', items: saved.items });
  calls.length = 0;
  assert.ok((await run(open())).every(r => r.fromCache));
  assert.equal(calls.length, 0);
  open().forget(rows);
  assert.ok(!fs.existsSync(file));
  fail = 'invalid';
  await assert.rejects(run(open()), /合计或依据无效/);
  assert.ok(!fs.existsSync(file));
}

function samplingTest() {
  const pool = Array.from({length:40}, (_,i) => ({id:'n'+i, score:[1,5,8,10][i%4]}));
  pool.push({id:'zero',score:0}, {id:'three',score:5,thirdRated:true}, {id:'flag',score:5,sentinelFlag:true},
    {id:'both',score:1,thirdRated:true,sentinelFlag:true}, {id:'review',score:8,mustReview:true});
  const selection = choose(pool, 'seed', 10, .25);
  assert.deepEqual(selection, choose([...pool].reverse(),'seed',10,.25));
  assert.equal(selection.mandatory,5);
  assert.equal(selection.random,10);
  assert.equal(selection.sample.length,15);
  assert.equal(selection.sample.filter(r => r.sampleType === 'mandatory').length,5);
  assert.ok(selection.counts.slice(1).every(x => x.random >= 2 && x.random <= 3));
  assert.deepEqual(choose(pool,'seed',10,.01).counts.map(x => x.random),[0,1,1,1,1]);
  for (const [a,b] of [[0,.5],[1,0],[0,7],[7,0]]) {
    const r = compareGraded(a, { score:b });
    assert.ok(r.reasons.includes('zeroFlip'));
    assert.match(r.status,/核实/);
  }
  assert.deepEqual(compareGraded(0,{score:0}).reasons,[]);
  for (const bad of [null,undefined,NaN,-1,Infinity,'0']) {
    assert.throws(() => compareGraded(1,{score:bad}), /无效/);
    assert.throws(() => compareGraded(bad,{score:0}), /无效/);
  }
}

async function interruptionTest(tmp) {
  assert.equal(cli.isRateLimited({rc:1,errors:['429']}),true);
  assert.equal(cli.isRateLimited({rc:1,errors:[{code:429}]}),true);
  const file = path.join(tmp, 'resume-audit.json');
  const all = [1,2,3].map(n => ({id:String(n),label:'卷'+n,score:5}));
  const params = { dir:tmp, scope:'resume', policy, all, auditRate:1, auditBatch:3, chunkSize:1,
    load: r => image(Number(r.id)), stop:signal(), log:quiet };
  const calls = [], signals = new Set();
  let limited = true;
  const score = async (role,rows,sig,opts) => {
    signals.add(sig);
    assert.equal(opts.phase,'audit');
    assert.equal(opts.slowMode,true);
    const n = Buffer.from(rows[0].png.split(',')[1],'base64')[4];
    calls.push([role,n]);
    if (limited && n===2 && role==='B') throw Object.assign(Error('HTTP 429'), { rateLimited:true });
    return {papers:[n===3 ? {...ok('01',0),status:'HOLD',note:'字迹无法辨认'} : ok('01',5)]};
  };
  await assert.rejects(audit({...params,score}), e => e.rateLimited && /429/.test(e.message));
  assert.equal(signals.size,6);
  const rows = read(file).rows.sort((a,b)=>Number(a.id)-Number(b.id));
  assert.equal(rows[0].status,'一致');
  assert.equal(rows[1].status,'未开始');
  assert.equal(rows[1].graded,undefined);
  assert.ok(rows[2].graded.hold);
  assert.equal(read(file).batches[0].count,2);
  assert.equal(read(file).batches[0].holdCount,1);
  assert.match(report(read(file)),/必查 0 份.*随机抽取 3 份/);
  limited=false;
  calls.length=0;
  const completed = await audit({...params,score});
  assert.deepEqual(calls,[['B',2]]);
  assert.equal(completed.rows.filter(r => r.status.includes('核实')).length,1);
  assert.ok(completed.rows.every(r=>r.sampleType==='random'));
  for (const err of [Object.assign(Error('429'),{rateLimited:true}), Error('offline'), new DOMException('stop','AbortError')]) {
    const onShard = () => assert.fail('system error recorded as a paper');
    await assert.rejects(screenAndGrade([{id:'01',png:image(1)}], async () => {
      throw Object.assign(Error('timeout'),{timedOut:true});
    }, quiet, [10], 1, false, {slowRetryOnTimeout:true,slowAgent:async()=>{throw err;},onShard}), e=>e===err);
  }
  const controller = new AbortController();
  let inner;
  const revise = reviewAgent('revision',controller.signal,(_role,_rows,sig,opts)=>{
    inner = sig;
    assert.deepEqual(opts,{phase:'revision',slowMode:true});
  });
  revise('C',[]);
  controller.abort();
  assert.ok(inner.aborted);
  assert.throws(()=>revise('B',[]),/abort/i);
  const stop = new AbortController();
  const halted = audit({...params,scope:'halted',stop:stop.signal,score:async (_role,_rows,sig)=>{
    await new Promise((resolve,reject) => sig.addEventListener('abort',()=>reject(sig.reason),{once:true}));
  }});
  await new Promise(resolve => setImmediate(resolve));
  stop.abort();
  await assert.rejects(halted,/抽查中断/);
  assert.ok(read(path.join(tmp,'halted-audit.json')).rows.every(r=>r.status==='未开始' && !r.graded));
  await assert.rejects(audit({...params,scope:'bad-image',load:r=>r.id==='1'?null:image(Number(r.id)),score}), /原图/);
  assert.equal(read(path.join(tmp,'bad-image-audit.json')).rows.find(r=>r.id==='1').status,'未开始');
}

async function processTest(tmp) {
  const { handleExchangePacket } = require('../orchestrator/session.cjs');
  const root = path.join(tmp,'cli');
  const fake = path.join(root, 'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy');
  fs.mkdirSync(path.dirname(fake), { recursive:true });
  fs.writeFileSync(fake, `
    const fs = require('node:fs');
    if (!fs.existsSync('request.json')) {
      const emit = x => console.log(JSON.stringify(x));
      emit({type:'assistant',message:{content:[{type:'tool_use',id:'test',name:'ViewImage',input:{file_path:'01.png'}}]}});
      emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:'test'}]}});
      setTimeout(()=>emit({type:'result',session_id:require('node:crypto').randomUUID(),
        structured_output:{items:[{file:'01.png',digits:'739'}]}}),80);
      return;
    }
    const req = require(process.cwd()+'/request.json');
    const first = !fs.existsSync('ran');
    fs.appendFileSync('ran','1');
    const emit = x => console.log(JSON.stringify(x));
    function tool(name, file, id) {
      emit({type:'assistant',message:{content:[{type:'tool_use',id,name,input:{file_path:file}}]}});
      emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,is_error:false}]}});
    }
    if(req.phase==='trial')emit({type:'system',subtype:'usage_update',session_id:'isolated',
      _meta:{'codebuddy.ai/turnUsage':{kind:'stage',requestId:'paid',stage:{id:'model:1',credits:.5,source:'model'}}}});
    if (!(first && req.kind==='missing')) tool('ViewImage','01.png','x');
    if (req.tool) tool(req.tool,req.file,'y');
    console.error('stderr-hint\\nAuthorization: Bearer bad-secret\\nCookie: session=private-cookie; other=secret');
    const good = JSON.stringify({papers:[{id:'01',status:'OK',points:[4],total:4,note:'private-reply'}]});
    const bad = 'malformed reply\\n{"api_key":"my-secret-key"}\\nACCESS_TOKEN=private-token\\n'+'A '.repeat(3000);
    setTimeout(()=>emit({type:'result',session_id:'isolated',result:first && req.kind==='invalid'?bad:good}),first?req.delay:0);
  `);
  const old = process.env.JW_CLI_ROOT;
  process.env.JW_CLI_ROOT = root;
  async function packet(extra={},slots=2) {
    cli.configureConcurrency(slots);
    const dir = fs.mkdtempSync(path.join(tmp,'packet-'));
    const logs = path.join(dir,'commander_logs');
    const req = path.join(dir,'request.json');
    fs.writeFileSync(path.join(dir,'01.png'),'test');
    fs.writeFileSync(path.join(dir,'02.png'),'other');
    if (extra.link) fs.symlinkSync(path.join(tmp,'outside.png'),path.join(dir,'alias.png'));
    write(req, { operation:'score',role:'A',phase:'formal',ticket:'t',images:[{id:'01',file:'01.png'}],
      model:policy.model,effort:policy.effort,delay:5,...extra });
    await handleExchangePacket(req,job,'codebuddy',policy.model,'offline',policy.effort,logs,.01,signal());
    const reply = read(path.join(dir,'result.json'));
    const files = fs.readdirSync(logs);
    assert.equal(files.length,1);
    const stats = read(path.join(logs,files[0]));
    assert.doesNotMatch(JSON.stringify(stats),/private-reply|bad-secret|private-cookie|my-secret-key|private-token/);
    return { reply,stats,count:fs.readFileSync(path.join(dir,'ran'),'utf8').length };
  }
  try {
    const skipped = await packet({delay:80},1);
    assert.equal(skipped.reply.papers[0].total,4);
    assert.deepEqual(skipped.stats.hedge,{attempted:1,started:0,skipped:1,won:0});
    assert.equal(skipped.count,1);
    // Let the 250 ms global launch stagger expire before racing this pair.
    await new Promise(resolve => setTimeout(resolve, 300));
    const {configure}=require('../orchestrator/cli-context.cjs');
    const meter=require('../orchestrator/usage-ledger.cjs').ledger(tmp);
    const account={profileId:'qr',authMode:'qr'},tracker=meter.track('codebuddy',account,'hedge');
    configure(account,tracker.receive);
    let won;
    try{
      won=await packet({phase:'trial',delay:1200});
      await cli.drainUsage();
    }finally{tracker.close();configure(null);}
    const recorded=meter.view('hedge').codebuddy.qr.job;
    assert.equal(recorded.starts,2);assert.equal(recorded.credits,1);assert.equal(recorded.modelCalls,2);
    assert.equal(won.count,2);
    assert.deepEqual(won.stats.hedge,{attempted:1,started:1,skipped:0,won:1});
    for (const extra of [{phase:'audit'}, {phase:'revision'}, {slowMode:true}]) {
      const {stats,count} = await packet({...extra,delay:50,tool:'ShowProgress'});
      assert.deepEqual(stats.hedge,{attempted:0,started:0,skipped:0,won:0});
      assert.equal(count,1);
      assert.equal(stats.lanes[0].reads,1);
      assert.deepEqual(stats.lanes[0].otherTools,['ShowProgress']);
      assert.ok(!('stderr' in stats.lanes[0]) && !('reply' in stats.lanes[0]));
    }
    for (const kind of ['invalid','missing']) {
      const {stats,reply} = await packet({phase:'audit',kind});
      assert.equal(reply.papers[0].total,4);
      assert.deepEqual(stats.hedge,{attempted:1,started:1,skipped:0,won:1});
      const lane = stats.lanes[0];
      assert.match(lane.stderr,/stderr-hint/);
      assert.equal(lane.errorClass, kind==='invalid'?'invalidJSON':'missing');
      if (kind==='invalid') {
        assert.match(lane.reply,/malformed reply/);
        assert.ok(lane.reply.length<=1000);
      }
    }
    fs.writeFileSync(path.join(tmp,'outside.png'),'outside');
    for (const extra of [{tool:'ViewImage',file:'../outside.png'}, {tool:'Read',file:'02.png'},
      {tool:'Read',file:'alias.png',link:true}, {tool:'WriteFile'}, {tool:'Bash'}, {tool:'execute_command'}]) {
      const {reply,stats} = await packet({phase:'audit',...extra});
      assert.equal(reply.ok,false);
      assert.equal(reply.retryable,false);
      assert.equal(stats.lanes[0].errorClass,'violation');
      assert.equal(stats.hedge.started,0);
    }
    const probe = await require('../orchestrator/diagnostics.cjs').cmdProbeConcurrency(
      'codebuddy',policy.model,'fake',policy.effort,[2],1,null,{hedgeAfter:.01});
    const trial = probe.trials[0];
    assert.deepEqual([trial.hedge_attempted,trial.hedge_skipped,trial.hedged,trial.hedge_won],[2,2,0,0]);
    // A granted slot is not a spawn. Point Doubao at a non-executable fixture.
    if (process.platform !== 'win32') {
      const bad = path.join(root,'doubao','doubao');
      fs.mkdirSync(path.dirname(bad));
      fs.writeFileSync(bad,'',{mode:0o600});
      let started=0;
      const result = await cli.runCliLane('doubao',tmp,'',[],'m','high',30,'test',null,signal(),
        {idleOnly:true,onSpawn:()=>{started++;}});
      assert.notEqual(result.rc,0);
      assert.equal(started,0);
    }
  } finally {
    if (old == null) delete process.env.JW_CLI_ROOT;
    else process.env.JW_CLI_ROOT = old;
  }
}

function cleanupTest(tmp) {
  const dir = path.join(tmp,'commander_logs');
  fs.mkdirSync(dir);
  const file = name => path.join(dir,name);
  for (const name of ['old.log','large.log','recent.log','answer.png','audit.json','report.md']) {
    fs.writeFileSync(file(name),'preserve');
    if (name!=='recent.log') fs.utimesSync(file(name),0,name==='large.log'?Date.now()/1000-100:1);
  }
  fs.truncateSync(file('large.log'),100*1024*1024);
  fs.utimesSync(file('large.log'),0,Date.now()/1000-100);
  fs.symlinkSync(file('answer.png'),file('linked.log'));
  fs.mkdirSync(file('child'));
  fs.writeFileSync(file('child/keep.log'),'keep');
  assert.equal(cleanupDiagnosticLogs(dir).count,1);
  assert.ok(!fs.existsSync(file('old.log')) && !fs.existsSync(file('large.log')));
  for (const name of ['recent.log','answer.png','audit.json','report.md','linked.log','child/keep.log']) assert.ok(fs.existsSync(file(name)));
  for (const raw of ['API_KEY=private','sk-private','{"access_token":"private"}','Authorization: Basic private',
    'Cookie: k=private; k2=private','?token=private', 'X-API-Key: private','Bearer private']) {
    assert.doesNotMatch(redact(raw),/private/);
  }
}

module.exports = async tmp => {
  await cacheTest(tmp);
  console.log('PASS [WO-06] persisted A/B/C, neutral ID mapping, policy isolation, legacy cache and prompts');
  samplingTest();
  console.log('PASS [WO-06] mandatory and stratified random quotas, bidirectional zero flips');
  await interruptionTest(tmp);
  console.log('PASS [WO-06] partial checkpoints, 429, missing images, stop and HOLD');
  await processTest(tmp);
  console.log('PASS [WO-06] CLI spawn, hedges, forbidden tools, image boundaries and redacted diagnostics');
  cleanupTest(tmp);
  console.log('PASS [WO-06] age and size limits, preserved non-log files');
};
