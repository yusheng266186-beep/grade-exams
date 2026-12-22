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
  {paths:{type:'array',items:str,minItems:1},range:str},['paths']);
tool('update_rubric','更新并校验评分细则。prompt 是题干，answer 含等价解法，criteria 分项之和须等于满分',{...job,...rubric});
tool('update_settings','修改指定的评分、批次和回评设置。auditRule 为 null 表示跟随批阅',{...job,...settings});
tool('query_papers','查询答卷得分、评语和页数。review 待复核，pending 待核对提交，difference 分歧，third 三评，local 本地原卷',
  {...paper,minScore:num,maxScore:num,offset:int,limit:int});
tool('get_paper_image_paths','用组别与序号或 paperId 导出答卷原图供 Read/ViewImage 读取',paper);
tool('get_peer_stats','读取本题同组进度、均分和差异，仅返回脱敏汇总',job);
tool('run_probe_concurrency','实测带图并发与推荐批次，或执行识图预检，等待结果',{...job,mode:choices('probe','check')});
tool('start_job_mode','启动试评、单批、连续阅卷、抽查、重评、重算或核对提交。proposal 仅用于重算给分规则',
  {...job,mode:choices(...modes),proposal:object(scoreRules)},['mode']);
tool('set_teacher_score','按正式答卷 ID 核定新分',{...job,paperId:str,score:num},['paperId','score']);
tool('control_running_task','本批结束后暂停或立即停止',{action:choices('pauseAfterBatch','stop')},['action']);

function detail(x){
  const {id,kind,job,settings,validated,count,total,checked,pendingCount,issueCount,pilot,teacherPending,readOnly,lastRun}=x;
  const stats=Object.fromEntries(['formal','trial','audit'].map(k=>[k,library.summary(library.rows(x,k))]));
  return {id,kind,job,settings,validated,readOnly,count,total,checked,pendingCount,issueCount,teacherPending,pilot,stats,
    revision:x.revision?.length,audit:x.audit?.counts,lastRun:lastRun&&{...lastRun,logs:undefined}};
}
function papers(x,a){
  const group=a.group||'all',all=[...x.rows,...x.external,...x.trials,...x.waiting];
  const list=({all,review:all.filter(review.unresolved),difference:all.filter(review.difference),
    third:all.filter(r=>r.result?.c||r.review?.graded?.c)})[group]||library.rows(x,group);
  return list.map((row,i)=>({row,number:i+1})).filter(({row:r,number})=>
    (a.number==null||a.number===number)&&(a.paperId==null||r.id===a.paperId)&&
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
    out.push({...result,file,images:images.map(({label,src})=>({label,path:exportImage(dir,src)}))});
  }
  return out;
}
async function execute({call,send,turn,dir},name,a){
  const {id=turn.id,...patch}=a;
  const updated=(id,select=false)=>send('jobUpdated',{id,select});
  switch(name){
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
    case 'parse_material_files':return parseFiles(dir,a.paths,a.range);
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
    case 'get_job_detail':return detail(x);
    case 'update_rubric':case 'update_settings':{
      let {job,settings}=x;
      if(name==='update_rubric'){
        ensure(Object.keys(patch).every(k=>Object.hasOwn(rubric,k)),'评分细则字段无效。');
        job={...job,...patch};
        ensure(job.criteria.reduce((sum,c)=>sum+c.points,0)===job.maxScore,'分项之和须等于满分。');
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
      const saved=await call('save',{id,job,settings,final:name==='update_rubric'||x.validated===true});
      updated(id);return detail(saved);
    }
    case 'query_papers':{
      const rows=papers(x,a),offset=a.offset||0;
      return {total:rows.length,rows:rows.slice(offset,offset+(a.limit||30)).map(({row:r,number})=>({
        number,paperId:r.id,pages:r.pages??1,state:r.state,score:r.score,originalScore:r.originalScore,
        teacher:r.teacher,result:r.result,review:r.review,difference:review.difference(r),warning:r.warning,reviewed:r.reviewed
      }))};
    }
    case 'get_paper_image_paths':{
      ensure(a.number||a.paperId,'请指定答卷序号或 ID。');
      const r=papers(x,a)[0]?.row;
      ensure(r,'找不到这份答卷。');
      let images=await call('image',{id,row:r});
      if(!images.length&&x.kind==='istudyway'&&r.id)images=await call('fetchImage',{id,paper:r.id});
      ensure(images.length,'未保存这份答卷的原图。');
      return {paperId:r.id,paths:images.map(src=>exportImage(dir,src))};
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
        const r=x.rows.find(r=>r.id===a.paperId);
        ensure(r&&a.score>=0&&a.score<=x.job.maxScore&&Number.isInteger(a.score/x.job.step)&&typeof a.score==='number','请核对正式答卷和分数。');
        proposal={paperId:r.id,score:a.score,phrase:review.phrase(r.score,a.score)};
        scope='第 '+r.number+' 份，'+proposal.phrase;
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
            const value=await execute({call,send,turn,dir},p.name,p.arguments||{});
            return reply({result:{content:[{type:'text',text:JSON.stringify(safe(value??{ok:true}))}]}});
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
