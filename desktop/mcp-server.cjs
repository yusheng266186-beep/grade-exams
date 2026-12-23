'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {randomBytes,randomUUID}=require('node:crypto');
const {once}=require('node:events');
const {ensure}=require('./workspace.cjs');
const core=require('./ui/assistant-core.js'),library=require('./ui/assistant-library.js');
const advice=require('./ui/advice.js'),scoring=require('../engine/scoring.js');
const review=require('../engine/review.js');
const {version}=require('./package.json');

const str={type:'string'},num={type:'number'},int={type:'integer'};
const choices=(...values)=>({...str,enum:values});
const object=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const job={id:{...str,description:'作业 ID，省略使用当前作业'}};
const imageOptions={includeImages:{type:'boolean',default:true},maxInline:{...int,minimum:0,maximum:6,default:4}};
const scoreRules={merge:choices(...Object.keys(core.options.merge)),rounding:choices('up','down','nearest'),
  highShare:int,thirdPair:choices('average','same')};
const rules={...scoreRules,sentinel:choices('third','flag')};
const settings={engine:choices('codebuddy','doubao'),model:str,effort:str,batch:int,chunk:int,lanes:int,trialCount:int,...rules,
  limit:choices('all','until','leave'),quantity:int,auditRate:{...int,description:'抽查百分比 1–100'},auditAtLimit:{type:'boolean'},
  auditRule:{anyOf:[object(rules),{type:'null'}]}};
const rubric={exam:str,question:str,block:str,maxScore:num,step:num,prompt:str,answer:str,notes:str,
  criteria:{type:'array',items:object({key:str,points:num,rule:str},['key','points','rule'])}};
const paper={...job,group:choices('all','trial','formal','audit','pending','review','difference','third','local'),
  number:{...int,description:'组内序号，从 1 开始'},paperId:str};
const modes=['trial','once','full','audit','revision','recalculate','verify'];
const titles={once:'正式批阅一批',full:'连续批阅',revision:'重评并应用改分',recalculate:'重算并应用改分',teacher:'教师定分'};
const tools=[];
function tool(name,description,properties={},required=[]){
  tools.push({name,description,inputSchema:object(properties,required)});
}
tool('get_app_state','查看可用服务、模型目录、账号、运行中任务与云登录状态');
tool('list_jobs','列出全部作业摘要');
tool('get_job_detail','查看题干、答案、评分细则、设置、试评推荐与各组统计',job);
tool('list_cloud_tasks','读取智慧教育云当前任务列表');
tool('pick_cloud_task','定位云任务，index 从 0 开始',{index:int,profileId:str},['index']);
tool('capture_cloud_paper','关联当前在线题目，省略 id 自动匹配或新建作业',job);
tool('list_accounts','查看已保存账号与额度、用量统计');
tool('switch_codebuddy_account','切换已保存的 CodeBuddy 账号',{profileId:str},['profileId']);
tool('parse_material_files','解析本地 PDF 或 DOCX，返回正文、页面和插图路径。PDF 每次最多 12 页，range 如 1,3-5',
  {paths:{type:'array',items:str,minItems:1},range:str,...imageOptions},['paths']);
tool('update_rubric','仅传要更新的字段，保留其余细则。prompt 是题干，answer 含等价解法，criteria 分项之和须等于满分',{...job,...rubric});
tool('update_settings','修改指定的评分、批次和回评设置。auditRule 为 null 表示跟随批阅',{...job,...settings});
tool('query_papers','查询答卷得分、评语和页数。review 待复核，pending 待核对提交，difference 分歧，third 三评，local 本地原卷',
  {...paper,minScore:num,maxScore:num,onlyUnreviewed:{type:'boolean'},minGap:num,warning:choices(...Object.keys(review.levels)),offset:int,limit:int});
tool('get_paper_image_paths','用组别与序号或 paperId 查看答卷原图。未内联的页请用 Read/ViewImage 读取',{...paper,...imageOptions});
tool('get_peer_stats','读取本题同组进度、均分和差异，仅返回脱敏汇总',job);
tool('run_probe_concurrency','实测带图并发与推荐批次，或执行识图预检，等待结果',{...job,mode:choices('probe','check')});
tool('start_job_mode','启动试评、单批、连续阅卷、抽查、重评、重算或核对提交。proposal 仅用于重算给分规则',
  {...job,mode:choices(...modes),proposal:object(scoreRules)},['mode']);
tool('set_teacher_score','按正式答卷 ID 核定新分',{...job,paperId:str,score:num},['paperId','score']);
tool('control_running_task','本批结束后暂停或立即停止',{action:choices('pauseAfterBatch','stop')},['action']);
tool('select_or_create_job','选择已有作业，或新建本地或演示作业，并切换当前题目',
  {...job,action:choices('select','create'),kind:choices('local','demo')},['action']);
tool('cloud_manage','打开智慧教育云、查看或切换教师档案、检查可见页面或按入口和卡片文字选择唯一考试或题块',
  {action:choices('open','profiles','switch_profile','inspect_page','click_entry'),key:choices('login','tasks','resume'),
    profileId:str,match:str,contextMatch:str},['action']);
tool('get_cloud_history','核对平台已阅清单与本机正式成绩，返回进度、一致数及差异',job);
tool('get_score_distribution','统计分数段、初评分差、分项偏差哨兵和待核记录',{...job,group:choices('formal','trial','audit')});
tool('mark_paper_reviewed','标记正式答卷是否已人工复核',{...job,paperIds:{type:'array',items:str,minItems:1},reviewed:{type:'boolean'}},['paperIds','reviewed']);
tool('get_run_logs','读取运行中的进度和日志或最近一次任务结果与诊断日志',{...job,limit:int});
tool('refresh_models','从当前账号实时刷新模型目录和界面选项',{engine:choices('codebuddy','doubao')});
tool('manage_codebuddy_accounts','查账号状态及限流重置时间、测试账号或设置限流自动切号',
  {action:choices('status','test','auto_switch'),profileId:str,enabled:{type:'boolean'}},['action']);
tool('read_job_materials','读取已存题干、答案、备注、评分分项、当前关联材料和校准样卷原图',{...job,...imageOptions});
tool('batch_teacher_scores','一次确认并逐份核定正式成绩，出现未查回或失败时停止',
  {...job,items:{type:'array',minItems:1,items:object({paperId:str,score:num},['paperId','score'])}},['items']);
tool('export_workspace_file','通过系统保存窗口导出细则、正式或试评 CSV、抽查报告或交接包',
  {...job,kind:choices('rubric','formal','trial','report','archive')},['kind']);

function detail(x){
  const {id,kind,job,settings,validated,count,total,checked,pendingCount,issueCount,pilot,teacherPending,readOnly,lastRun}=x;
  const stats=Object.fromEntries(['formal','trial','audit'].map(k=>[k,library.summary(library.rows(x,k))]));
  return {id,kind,job,settings,validated,readOnly,count,total,checked,pendingCount,issueCount,teacherPending,pilot,stats,
    revision:x.revision?.length,audit:x.audit?.counts,lastRun:lastRun&&{...lastRun,logs:undefined}};
}
function gap(result){
  const a=result?.a?.total,b=result?.b?.total;
  return Number.isFinite(a)&&Number.isFinite(b)?Math.abs(a-b):null;
}
function points(x,result){
  if(!result)return [];
  return x.job.criteria.map(({key,points},i)=>({key,max:points,a:result.a?.points?.[i],b:result.b?.points?.[i],c:result.c?.points?.[i]}));
}
function distribution(x,group='formal'){
  const rows=library.rows(x,group),bands=review.bands.map(label=>({label,count:0})),scores={};
  const results=rows.map(r=>group==='audit'?r.review.graded:r.result);
  const gaps=results.map(gap).filter(Number.isFinite);
  const thresholds=scoring.questionThresholds(x.job.maxScore,x.job.criteria.map(c=>c.points));
  const sentinelCount=results.filter(g=>g?.sentinelFlag??scoring.compareItems(g?.a?.points,g?.b?.points,thresholds).limit).length;
  for(const {score} of rows)if(Number.isFinite(score)){
    bands[review.band(score,x.job.maxScore)].count++;
    scores[score]=(scores[score]||0)+1;
  }
  const stats=library.summary(rows.map((r,i)=>({score:r.score,result:results[i]})));
  return {group,...stats,bands,scores,sentinelCount,gapCount:gaps.length,nonzeroGaps:gaps.filter(n=>n>0).length,
    meanGap:gaps.length?+(gaps.reduce((a,b)=>a+b,0)/gaps.length).toFixed(2):null,maxGap:stats.diffs[0]?.gap??null,
    differenceCount:rows.filter(review.difference).length,unreviewed:rows.filter(r=>!r.reviewed).length,
    issueCount:rows.filter(review.unresolved).length,pendingCount:x.pendingCount,teacherPending:x.teacherPending,
    warnings:Object.fromEntries(Object.keys(review.levels).map(k=>[k,rows.filter(r=>r.warning===k).length]))};
}
function papers(x,a){
  const group=a.group||'all',all=[...x.rows,...x.external,...x.trials,...x.waiting];
  const list=({all,review:all.filter(review.unresolved),difference:all.filter(review.difference),
    third:all.filter(r=>r.result?.c||r.review?.graded?.c)})[group]||library.rows(x,group);
  return list.map((row,i)=>({row,number:i+1})).filter(({row:r,number})=>
    (a.number==null||a.number===number)&&(a.paperId==null||(r.id??r.file)===a.paperId)&&
    (!a.onlyUnreviewed||!r.reviewed)&&(!a.warning||r.warning===a.warning)&&
    (a.minGap==null||Math.max(gap(group==='audit'?r.review.graded:r.result)??-1,r.review?.gap??-1)>=a.minGap)&&
    (a.minScore==null||r.score>=a.minScore)&&(a.maxScore==null||r.score<=a.maxScore));
}
function exportImage(dir,src){
  const [,ext,data]=/^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(src)||[];
  ensure(data,'无法读取原图。');
  const file=path.join(dir,randomUUID()+'.'+ext);
  fs.writeFileSync(file,data,{encoding:'base64',mode:0o600});
  return file;
}
async function parseFiles(dir,paths,range){
  const out=[];
  for(const file of paths){
    const ext=path.extname(file).slice(1).toLowerCase();
    ensure(['pdf','docx'].includes(ext)&&fs.statSync(file).size<=42000000,'请选择 40 MB 以内的 PDF 或 DOCX。');
    const {images,...result}=await require('./reference.cjs').parseReference({ext,base64:fs.readFileSync(file,'base64'),range});
    const pages=images.map(({label,src})=>({label,path:exportImage(dir,src)}));
    out.push({...result,file,images:pages,paths:pages.map(p=>p.path)});
  }
  return out;
}
function teacherProposal(x,{paperId,score}){
  const r=x.rows.find(r=>r.id===paperId);
  ensure(r&&Number.isFinite(score)&&score>=0&&score<=x.job.maxScore&&Number.isInteger(score/x.job.step),'请核对正式答卷和分数。');
  return {row:r,proposal:{paperId,score,phrase:review.phrase(r.score,score)}};
}
async function batchScores(call,turn,x,items){
  const {id,job,settings}=x,online=x.kind==='istudyway';
  ensure(Array.isArray(items)&&items.length&&new Set(items.map(i=>i.paperId)).size===items.length,'请选择不重复的正式答卷。');
  ensure(!x.pendingCount&&!x.revision&&!x.teacherPending,'请先核对未完成的提交或改分。');
  const plans=items.map(item=>teacherProposal(x,item));
  for(const plan of plans){
    turn.signal.throwIfAborted();
    const images=await call('image',{id,row:plan.row});
    ensure(plan.row.hasFingerprint&&images.length,'第 '+plan.row.number+' 份缺少可核对的正式原图。');
    plan.token=await call('review',{id,job,settings,mode:'teacher',proposal:plan.proposal});
  }
  if(online){
    const history=await call('history',{id});
    const marks=new Map(history.rows.map(r=>[r.id,r.score]));
    for(const {row} of plans)ensure(marks.get(row.id)===row.score,'第 '+row.number+' 份平台原分已变化，请先核对。');
    await turn.confirm('批量教师定分 · '+plans.length+' 份',[
      job.exam+' · 第 '+job.question+' 题 · 满分 '+job.maxScore+' 分',
      ...plans.map(({row,proposal})=>'第 '+row.number+' 份　'+proposal.phrase+' 分'),
      '将按上列顺序写入智慧教育云，逐份查回。遇到异常后停止。'
    ].join('\n'));
  }
  const completed=[];
  for(const {row,proposal,token} of plans){
    turn.signal.throwIfAborted();
    try{
      const result=await call('start',{id,mode:'teacher',ok:true,review:token,proposal,waitForScore:true},turn.signal);
      ensure(result?.ok&&!result.cancelled,result?.error||'任务未完成，请核对提交。');
      completed.push({number:row.number,paperId:row.id,score:proposal.score});
    }catch(e){
      throw Error('已核定 '+completed.length+' 份，第 '+row.number+' 份未确认完成，后续未提交。'+e.message);
    }
  }
  return {id,completed,count:completed.length};
}
async function execute({call,send,turn,dir,blocks},name,a){
  const {id=turn.id,...patch}=a;
  const updated=(id,select=false)=>send('jobUpdated',{id,select});
  const max=a.includeImages===false?0:Math.min(6,Math.max(0,Math.floor(a.maxInline??4)));
  function inline(value,paths){
    const images=paths.slice(0,max-blocks.length);
    for(const file of images)blocks.push({type:'image',mimeType:'image/'+path.extname(file).slice(1),data:fs.readFileSync(file,'base64')});
    return {...value,paths,inlineCount:images.length};
  }
  switch(name){
    case 'select_or_create_job':{
      ensure(a.action==='select'&&a.id||a.action==='create'&&['local','demo'].includes(a.kind??'local'),'请选择作业或新建本地、演示作业。');
      const x=a.action==='create'?await call('create',{kind:a.kind??'local'}):await call('get',{id});
      turn.id=x.id;updated(x.id,true);return detail(x);
    }
    case 'cloud_manage':{
      const {action,key='resume',profileId,match,contextMatch}=a;
      if(action==='profiles')return call('cloudProfiles');
      if(action==='switch_profile')return call('switchCloudProfile',{profileId});
      if(action==='inspect_page')return call('inspectCloud');
      if(action==='click_entry')return call('clickCloudEntry',{match,contextMatch,profileId});
      ensure(action==='open'&&['login','tasks','resume'].includes(key),'请选择云端页面或入口。');
      await call('openCloud',{key,profileId});return {ok:true,key};
    }
    case 'get_run_logs':return call('runLogs',{id,limit:a.limit});
    case 'refresh_models':return call('refreshModels',a.engine?{engine:a.engine}:{});
    case 'manage_codebuddy_accounts':{
      const {action,profileId,enabled}=a;
      if(action==='test')return call('testProfile',{profileId,id});
      if(action==='auto_switch'){
        ensure(typeof enabled==='boolean','请指定是否开启限流自动切号。');
        return {autoSwitch:await call('autoSwitch',{enabled})};
      }
      ensure(action==='status','账号操作无效。');
      return {profiles:await call('codebuddyStatus'),autoSwitch:(await call('accounts')).autoSwitch};
    }
    case 'get_app_state':{
      const {components,models,modelCatalog,active}=await call('init');
      const account=await call('codebuddyStatus');
      const {connected,profileId}=await call('online');
      return {components,models,modelCatalog,account,active:active&&{id:active.id,mode:active.mode,activity:active.activity},cloud:{connected,profileId},currentJob:turn.id};
    }
    case 'list_jobs':return call('list');
    case 'list_accounts':return {profiles:await call('codebuddyStatus'),usage:(await call('accounts',{id})).usage};
    case 'switch_codebuddy_account':return call('switchCodebuddy',{profileId:a.profileId});
    case 'list_cloud_tasks':return call('cloudList');
    case 'pick_cloud_task':return await call('pickTask',{index:a.index,profileId:a.profileId})??{ok:true};
    case 'capture_cloud_paper':{
      const x=await call('capture',{id:a.id});
      turn.id=x.id;updated(x.id,true);return detail(x);
    }
    case 'parse_material_files':return (await parseFiles(dir,a.paths,a.range)).map(v=>inline(v,v.paths));
    case 'control_running_task':
      ensure(['pauseAfterBatch','stop'].includes(a.action),'请选择暂停或停止。');
      await call(a.action);return {ok:true};
    case 'get_peer_stats':{
      const {peerStats,message}=await call('peerStats',{id});
      updated(id);return {summary:core.peerSummary(peerStats),message};
    }
  }
  ensure(id,'请指定作业 id 或先关联题目。');
  const x=await call('get',{id});
  switch(name){
    case 'get_cloud_history':{
      const {progress,rows}=await call('history',{id});
      const differences=rows.filter(r=>r.local!==r.score||r.score===null);
      updated(id);return {progress,consistent:rows.length-differences.length,differences};
    }
    case 'get_score_distribution':return distribution(x,a.group);
    case 'mark_paper_reviewed':{
      ensure(Array.isArray(a.paperIds),'请选择要标记的答卷。');
      const reviewedIds=await call('reviewed',{id,paperId:a.paperIds,value:a.reviewed});
      updated(id);return {id,reviewed:a.reviewed,paperIds:a.paperIds,reviewedIds};
    }
    case 'read_job_materials':{
      const {exam,question,block,maxScore,step,prompt,answer,notes='',criteria}=x.job;
      const paths=[],materials=[];
      for(const side of turn.materials?.id===id?turn.materials.sides:[]){
        const pages=side.images.map(({src,label})=>({label,path:exportImage(dir,src)}));
        paths.push(...pages.map(p=>p.path));
        materials.push({kind:side.kind,text:side.text,pages});
      }
      const samples=x.calibration?await call('calibration',{id}):[];
      for(const [calibrationIndex,sample] of samples.entries()){
        const images=await call('image',{id,row:{calibrationIndex}});
        sample.paths=images.map(src=>exportImage(dir,src));paths.push(...sample.paths);
      }
      return inline({id,exam,question,block,maxScore,step,prompt,answer,notes,criteria,materials,calibration:x.calibration,samples},paths);
    }
    case 'batch_teacher_scores':
      try{return await batchScores(call,turn,x,a.items);}finally{updated(id);}
    case 'export_workspace_file':{
      const {kind}=a;
      ensure(['rubric','formal','trial','report','archive'].includes(kind),'导出类型无效。');
      const exported=kind==='archive'?await call('exportJob',{id}):await call('export',{id,kind});
      return {id,kind,exported:!!exported};
    }
    case 'get_job_detail':return detail(x);
    case 'update_rubric':case 'update_settings':{
      let {job,settings}=x;
      if(name==='update_rubric'){
        ensure(Object.keys(patch).every(k=>Object.hasOwn(rubric,k)),'评分细则字段无效。');
        job={...job,...patch};
        if('criteria' in patch||'maxScore' in patch)
          ensure(Array.isArray(job.criteria)&&job.criteria.length&&job.criteria.reduce((sum,c)=>sum+c.points,0)===job.maxScore,'分项之和须等于满分。');
      }else{
        if('auditRate' in patch){patch.rate=patch.auditRate;delete patch.auditRate;}
        const {models,modelCatalog}=await call('init');
        if(patch.engine||patch.model){
          const engine=patch.engine||settings.engine;
          const model=modelCatalog[engine]?.models.find(m=>m.cliId===patch.model);
          if(model)patch.model=model.name;
          const selected=advice.selection({...settings,...patch},'engine',engine,models,modelCatalog);
          patch.model??=selected.model;
          patch.effort??=selected.effort;
        }
        settings=core.proposal(settings,patch,models,false,modelCatalog).next;
      }
      const final=x.validated===true||name==='update_rubric'&&[job.exam,job.question,job.prompt,job.answer].every(s=>s?.trim())&&
        job.criteria.every(c=>c.key?.trim()&&c.rule?.trim());
      const saved=await call('save',{id,job,settings,final});
      updated(id);return detail(saved);
    }
    case 'query_papers':{
      const rows=papers(x,a),offset=a.offset||0;
      return {total:rows.length,rows:rows.slice(offset,offset+(a.limit||30)).map(({row:r,number})=>({
        number,paperId:r.id??r.file,pages:r.pages??1,state:r.state,score:r.score,originalScore:r.originalScore,
        teacher:r.teacher,result:r.result,review:r.review,difference:review.difference(r),warning:r.warning,reviewed:r.reviewed,
        gap:gap(r.result),points:points(x,r.result),auditPoints:points(x,r.review?.graded)
      }))};
    }
    case 'get_paper_image_paths':{
      ensure(a.number||a.paperId,'请指定答卷序号或 ID。');
      const {row:r,number}=papers(x,a)[0]||{};
      ensure(r,'找不到这份答卷。');
      let images=await call('image',{id,row:r});
      if(!images.length&&x.kind==='istudyway'&&r.id)images=await call('fetchImage',{id,paper:r.id});
      ensure(images.length,'未保存这份答卷的原图。');
      return inline({paperId:r.id??r.file,number,score:r.score??null,originalScore:r.originalScore??null},images.map(src=>exportImage(dir,src)));
    }
    case 'run_probe_concurrency':case 'start_job_mode':case 'set_teacher_score':{
      const diagnostic=name==='run_probe_concurrency',teacher=name==='set_teacher_score';
      const mode=teacher?'teacher':a.mode??(diagnostic?'probe':null);
      ensure(teacher||(diagnostic?['probe','check']:modes).includes(mode),'任务类型无效。');
      let proposal;
      if(mode==='recalculate'){
        proposal=scoring.normalize(x.recalculating?x.proposedMode:{...x.settings,...a.proposal});
      }
      const {limit,quantity}=x.settings;
      const range=limit==='all'?'批完剩余':limit==='until'?'批到 '+quantity+' 份':'预留 '+quantity+' 份';
      let scope='已阅 '+x.count+'/'+x.total+'，'+(mode==='once'?'本批最多 '+advice.batchSize(x.settings)+' 份':mode==='full'?range:'按新规则处理已有成绩');
      if(teacher){
        const plan=teacherProposal(x,a);
        proposal=plan.proposal;
        scope='第 '+plan.row.number+' 份，'+proposal.phrase;
      }
      const token=await call('review',{id,mode,proposal,job:x.job,settings:x.settings});
      if(x.kind==='istudyway'&&titles[mode])await turn.confirm(titles[mode],[x.job.exam+' · 第 '+x.job.question+' 题',scope,
        mode==='recalculate'?scoring.describe(proposal,x.job.step,x.job.maxScore):'','将写入智慧教育云成绩。'].filter(Boolean).join('\n'));
      turn.signal.throwIfAborted();
      if(diagnostic)turn.probing=id;
      try{
        const result=await call('start',{id,mode,proposal,ok:true,review:token},turn.signal);
        updated(id);return result??{id,mode,started:true};
      }finally{if(diagnostic)delete turn.probing;}
    }
    default:throw Error('工具不存在。');
  }
}

async function createMcpServer({call,send,dir,getTurn,safe}){
  const token=randomBytes(32).toString('hex');
  const server=http.createServer(async(req,res)=>{
    if(req.url!=='/mcp')return res.writeHead(404).end();
    if(req.headers['x-mcp-token']!==token)return res.writeHead(401).end();
    if(req.method!=='POST')return res.writeHead(405,{Allow:'POST'}).end();
    let id=null;
    const reply=payload=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id,...payload}));
    try{
      let raw='';req.setEncoding('utf8');
      for await(const part of req)raw+=part;
      const msg=JSON.parse(raw);
      id=msg.id;
      if(id===undefined)return res.writeHead(202).end();
      const p=msg.params||{};
      switch(msg.method){
        case 'initialize':return reply({result:{protocolVersion:p.protocolVersion||'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'autograding',version}}});
        case 'ping':return reply({result:{}});
        case 'tools/list':return reply({result:{tools}});
        case 'tools/call':{
          try{
            const turn=getTurn();
            ensure(turn&&!turn.signal.aborted,'当前对话已结束。');
            const blocks=[];
            const value=await execute({call,send,turn,dir,blocks},p.name,p.arguments||{});
            return reply({result:{content:[{type:'text',text:JSON.stringify(safe(value??{ok:true}))},...blocks]}});
          }catch(e){return reply({result:{isError:true,content:[{type:'text',text:safe(e.message)}]}});}
        }
        default:return reply({error:{code:-32601,message:'Method not found'}});
      }
    }catch{return reply({error:{code:-32700,message:'Parse error'}});}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return {url:'http://127.0.0.1:'+server.address().port+'/mcp',token,close(){server.close();server.closeAllConnections();}};
}
module.exports={createMcpServer,parseFiles,tools};
