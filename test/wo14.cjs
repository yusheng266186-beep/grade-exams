'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {audit}=require('../engine/audit.cjs');
const {resolveModelCliId}=require('../orchestrator/config.cjs');
const {ALLOWED_EFFORTS,BUILTIN_MODELS,parseDoubaoModelList,parseCodebuddyModels,
  fetchLiveModels,getCatalog,modelInfo,writeCatalogCache}=require('../orchestrator/model-catalog.cjs');
const context=require('../orchestrator/cli-context.cjs');

async function expand(dir){
  const all=Array.from({length:24},(_,i)=>({id:'id'+i,label:'卷'+i,score:7,originalScore:7}));
  const base=path.join(dir,'q'),file=base+'-audit.json';
  const loaded=[],sent=[];
  const run=opts=>audit({all,dir,scope:'q',log(){},stop:new AbortController().signal,
    policy:{id:'same',question:'18',step:1,maxScore:10,limits:[10]},
    load:async r=>{
      loaded.push(r.id);
      return [r.id,'page2'].map(str=>'data:image/png;base64,'+Buffer.from(str).toString('base64'));
    },
    score:async(role,rows)=>{
      for(const r of rows)sent.push(Buffer.from(r.png.split(',')[1],'base64').toString());
      return {papers:rows.map(({id})=>({id,total:7,points:[7],note:'计算方法正确',status:'OK'}))};
    },...opts});
  await run({auditRate:.25});
  const old=JSON.parse(fs.readFileSync(file));
  assert.equal(old.rows.length,6);
  const [legacy,direct,queued,check]=old.rows;
  const get=x=>all.find(r=>r.id===x.id);
  legacy.teacher={score:1,pending:true};
  get(legacy).score=1;
  Object.assign(get(direct),{score:10,teacher:{score:10,pending:false},label:'新编号'});
  Object.assign(get(queued),{score:0,teacher:{score:0,pending:false}});
  queued.status='已送评';
  check.status='请老师核实';
  loaded.length=sent.length=0;
  fs.writeFileSync(file,JSON.stringify(old));
  await assert.rejects(run({auditRate:1}),/先核对提交/);
  legacy.teacher.pending=false;
  fs.writeFileSync(file,JSON.stringify(old));
  get(direct).teacher.pending=true;
  await assert.rejects(run({auditRate:.5}),/先核对提交/);
  get(direct).teacher.pending=false;
  assert.equal(fs.readdirSync(dir).filter(s=>/^q-audit-.*\.json$/.test(s)).length,0);
  const md=fs.readFileSync(base+'-抽查.md','utf8');
  // Interrupt immediately after the expanded checkpoint, then continue.
  await assert.rejects(run({auditRate:.5,prepare:async()=>{throw Error('模拟中断');}}),/模拟中断/);
  const archive=fs.readdirSync(dir).find(s=>/^q-audit-.*\.json$/.test(s));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,archive))),old);
  assert.equal(fs.readFileSync(path.join(dir,archive.replace('.json','.md')),'utf8'),md);
  const half=await run({auditRate:.5});
  assert.equal(half.reused,6);
  assert.ok(old.rows.every(r=>half.rows.some(x=>r.id===x.id)));
  const full=await run({auditRate:1});
  assert.equal(full.originalDigest,old.digest);
  assert.equal(full.rows.length,all.length);
  assert.equal(new Set(full.rows.map(x=>x.id)).size,all.length);
  for(const state of [half,full]){
    assert.equal(state.counts.reduce((s,c)=>s+c.selected,0),state.rows.length);
    assert.equal(state.sampling.random+state.sampling.mandatory,state.rows.length);
    for(const c of state.counts)assert.ok(c.random>=0&&c.random<=c.ordinary&&c.selected===c.random+c.mandatory);
    for(const r of old.rows){
      const row=state.rows.find(x=>x.id===r.id);
      for(const k of ['review','graded','savedImage','savedImages','score'])assert.deepEqual(row[k],r[k]);
      assert.equal(row.label,get(r).label);
      assert.deepEqual(row.teacher,get(r).teacher??r.teacher);
      if(r===queued)assert.match(row.status,/教师核定/);
      else assert.equal(row.status,r.status);
    }
  }
  await run({auditRate:1,prepare:assert.fail});
  const added=all.filter(r=>!old.rows.some(o=>o.id===r.id)).map(r=>r.id);
  assert.deepEqual(loaded.sort(),added.sort());
  assert.deepEqual(sent.sort(),[...added,...added].sort());
  loaded.length=sent.length=0;
  const smaller=await run({auditRate:.2,prepare:assert.fail});
  assert.equal(smaller.reused,24);
  for(const opts of [{auditRate:1,mergeMode:'high'},{auditRate:1,sentinelMode:'flag'}]){
    loaded.length=0;
    const fresh=await run(opts);
    assert.equal(loaded.length,21);
    for(const r of [legacy,direct,queued]){
      const kept=fresh.rows.find(x=>x.id===r.id);
      assert.deepEqual(kept.teacher,get(r).teacher??r.teacher);
      assert.equal(kept.status,'老师已定分');
      assert.ok(!loaded.includes(r.id));
    }
  }
}

// Exercise the standalone CLI against an existing receipt, with no model
// needed because the only selected paper has already been adjudicated.
async function standalone(home){
  const {load,draft,identity,hash}=require('../engine/policy.cjs');
  const {save}=require('../engine/records.cjs');
  const dir=path.join(home,'records'),papers=path.join(home,'papers'),file=path.join(home,'job.json');
  fs.mkdirSync(dir,{recursive:true});
  fs.mkdirSync(papers);
  save(file,{source:'local',exam:'合成测试',question:'18',block:'18',maxScore:10,step:1,
    prompt:'求值',answer:'过程',criteria:[{key:'计算',points:10,rule:'按步骤给分'}]});
  require('../orchestrator/synthetic.cjs').makeSyntheticPng(path.join(papers,'p.png'),'123');
  const job=load(file),source=require('../engine/local-source.cjs')(dir,job);
  const {scope,binding}=await source.page('info');
  const base=path.join(dir,scope),id=hash(scope+'|p.png'),jobHash=identity(job);
  const scoring={model:'DeepSeek V4.1 Flash',effort:'high'};
  const policy=draft(dir,{scope,binding,jobHash,scoring,auditRate:.25});
  save(policy.receipt,policy);
  save(base+'-local.json',{binding,marks:[{id,score:2,name:'p.png'}]});
  save(base+'.json',[{state:'已核对',policy:policy.id,binding,jobHash,plan:[{id,score:7,teacher:{score:2,pending:false}}]}]);
  save(base+'-audit.json',{policy:policy.id,totalPool:1,max:10,digest:hash(JSON.stringify([[id,7]])),
    auditRate:.25,mergeMode:'balanced',sentinelMode:'third',rows:[{id,label:'卷1',score:7,status:'一致',review:{total:7}}]});
  const args=[require.resolve('../grade.cjs'),home,'--audit-all','--model',scoring.model,'--effort','high','--audit-rate','1'];
  // Node 20 CI runs local files only and needs no actual WebSocket connection.
  if(!globalThis.WebSocket)args.unshift('--experimental-websocket');
  const result=spawnSync(process.execPath,args,{encoding:'utf8',timeout:5000,env:{...process.env,JW_PILOT_ROUTE:''}});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/抽查已全部完成/);
  const after=JSON.parse(fs.readFileSync(base+'-audit.json'));
  assert.equal(after.policy,policy.id);
  assert.equal(after.auditRate,1);
  assert.equal(after.rows[0].teacher.score,2);
}

async function catalog(dir){
  assert.deepEqual(ALLOWED_EFFORTS,['high','xhigh','max']);
  for(const list of Object.values(BUILTIN_MODELS))for(const m of list){
    assert.deepEqual(m.efforts,ALLOWED_EFFORTS.filter(k=>m.efforts.includes(k)));
    assert.equal(m.efforts[0],'high');
  }
  const msg={type:'result',result:{type:'model_list',models:[
    {id:9,name:'路由'},{id:'a',name:'AUTO'},{id:'b',name:'文本',supportsImages:false},
    {id:'c',efforts:['low','medium']},{id:'d',efforts:[]},{id:'e',name:'新模型'},
    {id:'f',name:'新模型',efforts:['max','medium','high','max','xhigh']},
    {id:'f',name:'重复'},{id:'5',name:'改名'}
  ]}};
  const doubao=parseDoubaoModelList('info\n{}\n'+JSON.stringify(msg));
  assert.deepEqual(doubao.map(m=>m.name),['新模型','新模型 (f)','Doubao 2.1 Pro']);
  assert.deepEqual(doubao[0].efforts,['high']);
  assert.deepEqual(doubao[1].efforts,ALLOWED_EFFORTS);
  const items=[
    {modelId:'default-model'},{modelId:'text',_meta:{supportsImages:false}},{modelId:'a',name:'Auto'},
    {modelId:'low',_meta:{effortOptions:[{value:'medium'}]}},{modelId:'empty',_meta:{effortOptions:[]}},
    {modelId:'hy4free',name:'Hy4',_meta:{credits:0}},{modelId:'hy4std',name:'Hy4'},
    {modelId:'hy3-x',name:'Hy3'},{modelId:'hy3',name:'Hy3'},
    {modelId:'custom',name:'Hy4',_meta:{effortOptions:[{value:'max'},{value:'xhigh'}]}},
    {modelId:'deepseek-v4.1-flash',name:'renamed',_meta:{credits:'x0.11',effortOptions:[{value:'max'},{value:'high'}]}}
  ];
  const models=parseCodebuddyModels({result:{models:{availableModels:items}}});
  assert.deepEqual(models.map(m=>m.name),['DeepSeek V4.1 Flash','Hy4 (免费)','Hy4','Hy3-X','Hy3','Hy4 (custom)']);
  assert.deepEqual(models.at(-1).efforts,['xhigh','max']);
  assert.equal(models[1].credits,0);
  const cache=path.join(dir,'model-catalog.json');
  writeCatalogCache(cache,'doubao',doubao);
  writeCatalogCache(cache,'codebuddy',models,'global');
  assert.throws(()=>writeCatalogCache(cache,'codebuddy',[],'global'));
  assert.equal(getCatalog(cache).codebuddy.source,'builtin');
  assert.equal(modelInfo('codebuddy','Hy4 (custom)',cache,'global').cliId,'custom');
  assert.equal(modelInfo('codebuddy','GLM 5.4',cache,'global').cliId,'glm-5.4');
  process.env.JW_MODEL_CATALOG=cache;
  context.configure({serviceRoute:'global'});
  assert.equal(resolveModelCliId('doubao','新模型 (f)'),'f');
  assert.equal(resolveModelCliId('codebuddy','custom'),'custom');
  assert.equal(resolveModelCliId('codebuddy','Hy4 (custom)'),'custom');
  context.configure({serviceRoute:'internal'});
  assert.throws(()=>resolveModelCliId('codebuddy','custom'),/model-cli-id/);

  // Exercise the real child-process transports with offline executables.
  process.env.JW_CLI_ROOT=dir;
  const bin=path.join(dir,'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy');
  fs.mkdirSync(path.dirname(bin),{recursive:true});
  const record=path.join(dir,'acp.ndjson');
  fs.writeFileSync(bin,`
    const fs=require('node:fs'),assert=require('node:assert/strict');
    assert.deepEqual(process.argv.slice(2),['--acp','--strict-mcp-config','--tools','','--setting-sources','user']);
    assert.equal(process.env.CODEBUDDY_AUTH_TOKEN,undefined);
    assert.equal(process.env.CODEBUDDY_API_KEY,'fixture-key');
    assert.equal(process.env.CODEBUDDY_BASE_URL,'https://example.test');
    const reply=(id,result)=>console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const m=JSON.parse(line);
      fs.appendFileSync(${JSON.stringify(record)},line+'\\n');
      if(m.id===1)reply(1,{protocolVersion:1});
      else{
        assert.equal(fs.realpathSync(m.params.cwd),fs.realpathSync(process.cwd()));
        reply(2,{models:{availableModels:${JSON.stringify(items)}}});
        setInterval(()=>{},1000);
      }
    });
  `);
  const env={CODEBUDDY_API_KEY:'fixture-key',CODEBUDDY_BASE_URL:'https://example.test'};
  process.env.CODEBUDDY_AUTH_TOKEN='dirty';
  context.configure({authMode:'api',env});
  assert.deepEqual(await fetchLiveModels('codebuddy'),models);
  const requests=fs.readFileSync(record,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(requests.map(m=>m.method),['initialize','session/new']);
  assert.deepEqual(requests[0].params,{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'grade-exams',version:'4.0.0'}});
  assert.deepEqual(requests[1].params.mcpServers,[]);
  assert.ok(!fs.existsSync(requests[1].params.cwd));
  if(process.platform!=='win32'){
    const db=path.join(dir,'doubao/doubao');
    fs.mkdirSync(path.dirname(db),{recursive:true});
    fs.writeFileSync(db,`#!/usr/bin/env node
      require('node:assert/strict').deepEqual(process.argv.slice(2),['model','list','--json']);
      if(process.env.CODEBUDDY_AUTH_TOKEN||process.env.CODEBUDDY_API_KEY)process.exit(1);
      console.log('noise');console.log(JSON.stringify(${JSON.stringify(msg)}));`,{mode:0o700});
    assert.deepEqual(await fetchLiveModels('doubao'),doubao);
  }
  const cli=spawnSync(process.execPath,[require.resolve('../commander.cjs'),'--mode','list-models','--engine','auto'],
    {cwd:dir,encoding:'utf8',env:{...context.cleanEnv(process.env),...env},timeout:20000});
  assert.equal(cli.status,0,cli.stderr);
  assert.match(cli.stdout,/DeepSeek V4.1 Flash\s+deepseek-v4.1-flash\s+high\/max\s+x0.11 积分/);
  assert.ok(!fs.existsSync(path.join(dir,'records','cli-usage.json')));
  const saved=fs.readFileSync(cache,'utf8');
  fs.writeFileSync(bin,"console.log(JSON.stringify({id:1,error:{code:401,message:'fixture-key'}}))");
  await assert.rejects(fetchLiveModels('codebuddy'),e=>/鉴权失败/.test(e.message)&&!e.message.includes('fixture-key'));
  fs.writeFileSync(bin,'setInterval(()=>{},1000);');
  await assert.rejects(fetchLiveModels('codebuddy',{timeoutMs:100}),/超时/);
  assert.equal(fs.readFileSync(cache,'utf8'),saved);
}

module.exports=async tmp=>{
  await expand(path.join(tmp,'expand'));
  await standalone(path.join(tmp,'standalone'));
  const original={...process.env};
  try{await catalog(path.join(tmp,'catalog'));}
  finally{
    context.configure(null);
    for(const key of ['JW_CLI_ROOT','JW_MODEL_CATALOG','CODEBUDDY_AUTH_TOKEN']){
      if(original[key]===undefined)delete process.env[key];else process.env[key]=original[key];
    }
  }
  console.log('PASS [WO-14] teacher-safe audit expansion and read-only CLI catalogs');
};
