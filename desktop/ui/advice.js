'use strict';
// Shared by the renderer, workspace validation and the offline handbook.
const advice=(()=>{
  const {BUILTIN_MODELS,allowedEfforts}=typeof module!=='undefined'?require('../../orchestrator/model-presets.js'):modelPresets;
  const recommended='DeepSeek V4.1 Flash';
  // One paper per reader for long answers. A spare slot never starts another paper.
  const presets=[
    ['逐份批阅',1,1,2],['长解答',2,1,4],['短答案',4,2,4],['预留重试',2,1,8]
  ];
  const limits={trialCount:['试评总数',10,20],batch:['每批最多领几份',1,30],chunk:['每次最多看几份',1,4],lanes:['并发数',1,24],rate:['抽查比例',1,100],quantity:['份数',0,1000000]};
  const modelNotes={
    'DeepSeek V4.1 Flash':'推荐先用它试评，核对原文、分项分数和用时。',
    'GLM 5.3 Flash':'可试读手写答案，检查数字和符号。',
    'GLM 5.3 FlashX':'可用样卷比较它和 Flash 的读图效果。',
    'GLM 5.4':'可试评长解答，检查不同解法是否都得到了分数。',
    'DeepSeek V4 Pro':'可试评多步计算或证明题。',
    'Qwen 4 Max':'可试评带图表和公式的题。',
    'GLM 5.3':'用同一组样卷检查推导和分步给分。',
    'GLM 5.2':'可对照评分细则检查漏判的步骤。',
    'Qwen 3.8 Max':'可用表格、作图题检查图文对应。',
    'Qwen 3.8 Flash':'先核对短答案中的数字、单位和符号。',
    'Kimi K3.1 Pro':'可比较多步推理的给分依据。',
    'Kimi K3.1 Pro 高速':'适合与同系列常规版比较步骤分和用时。',
    'Kimi K3':'可先用跨页长解答核对步骤顺序。',
    'Kimi K2.8 Preview':'先检查试评中的公式与复杂排版。',
    'MiniMax M4':'可用多种解法检查等价步骤。',
    'MiniMax M4 高速':'可和常规版对照试评用时和漏读情况。',
    'MiniMax M3.1 Flash':'先核对简答题的要点和分项给分。',
    'MiniMax M2.7':'可用不同字迹的样卷检查辨识情况。',
    'MiMo V2.6 Pro':'先检查证明题的条件与结论。',
    'Xiaomi MiMo V2.6 Pro':'可对照两档试评的步骤分和用时。',
    'MiMo V2.6 Flash':'可用短计算题核对运算符和小数点。',
    'Step 5':'可用同题不同解法比较步骤分。',
    'Step 5 Preview':'先用样卷检查读图与分项依据。',
    '豆包 2.2 Turbo':'先检查手写符号与行间批注。',
    'Doubao 2.1 Pro':'可用带图形的答卷检查标记与公式。',
    'Doubao 2.1 Turbo':'可用短答案检查漏字和漏项。',
    '豆包 2.1 Lite':'先测试识图，再核对样卷中的细小笔迹。',
    'Hy4 (免费)':'与 Hy4 分开试评，核对识图和步骤分。',
    'Hy3':'先比较不同字迹的辨识情况。',
    'Hy3-X':'可与 Hy3 比较长解答的分项依据。',
    'Space-Bunny':'先测试识图，再比较各档步骤分和耗时。',
    'Hy4':'只支持 high。先点「测试识图」确认能看图。'
  };
  const effortNames={high:'常用',xhigh:'较深入',max:'最深入'};
  const effortLabel=k=>effortNames[k]?effortNames[k]+' · '+k:k;
  function info(engine,model,catalog){
    const match=m=>m.name===model||m.cliId===model;
    return catalog?.[engine]?.models?.find(match)||BUILTIN_MODELS[engine]?.find?.(match);
  }
  function efforts(engine,model,catalog){
    if(!model)return [];
    return allowedEfforts(info(engine,model,catalog)?.efforts);
  }
  function selection(cfg,key,value,catalog,modelCatalog){
    const next={engine:cfg.engine,model:cfg.model,effort:cfg.effort,[key]:value};
    const list=catalog[next.engine]||[];
    if(key==='engine'&&!list.includes(cfg.model)){
      next.model=list.includes(recommended)?recommended:list[0]||'';
      next.effort='';
    }
    if(!list.includes(next.model)&&key!=='effort')return {engine:next.engine,model:'',effort:''};
    const levels=efforts(next.engine,next.model,modelCatalog);
    if(key==='model'||!levels.includes(next.effort))next.effort=levels[0]||'';
    return next;
  }
  function error(cfg,keys=Object.keys(limits)){
    for(const k of keys){
      const [name,min,max]=limits[k],n=k==='trialCount'&&cfg[k]===undefined?10:cfg[k];
      if(!Number.isInteger(n)||n<min||n>max)return name+'请填 '+min+' 到 '+max+' 之间的整数。';
    }
    return '';
  }
  // Same upper bound in the preview, consent dialog and online worker.
  // With a single slot allow one group and explicitly explain the serial ratings.
  function batchSize({batch,chunk,lanes},online=true){
    return online?Math.min(batch,Math.max(1,Math.floor(lanes/2))*chunk):batch;
  }
  function plan(cfg,online=true){
    const invalid=error(cfg,['batch','chunk','lanes']);
    if(invalid)return {error:invalid};
    const {batch,chunk,lanes}=cfg;
    const size=batchSize(cfg,online),groups=Math.ceil(size/chunk),sessions=groups*2;
    const parallel=Math.min(lanes,sessions),waiting=sessions-parallel;
    const summary=(online&&size<batch?'为了赶上提交，每批只领 '+size+' 份。':'每批最多 '+size+' 份。')+
      (lanes===1?'两次评分要依次进行。':chunk===1?'每份单独评两次。':'每次最多看 '+Math.min(size,chunk)+' 份，每份评两次。');
    let hint='两次评分可以同时开始。';
    if(lanes===1)hint=online?'限时阅卷容易超时。建议将并发数调到 2。':'并发数设为 2 就能同时评分。';
    else if(size<batch)hint='当前并发数为 '+lanes+'，多领的答卷需要排队。';
    else if(waiting)hint='还有 '+waiting+' 次评分要等一等。想减少等待，可以少领几份。';
    else if(lanes>sessions)hint='开始时只需同时评 '+sessions+' 次。其余 '+(lanes-sessions)+' 个名额可用于重试或再评。';
    else if(chunk>1)hint='题目较长或有多页时，建议选「长解答」。';
    else if(size>1)hint='共 '+sessions+' 次评分，可以同时开始。';
    return {size,groups,sessions,parallel,waiting,summary,hint};
  }
  function scope(cfg,count,total){
    const goal=cfg.limit==='until'?cfg.quantity:cfg.limit==='leave'?total-cfg.quantity:total;
    const left=Math.max(0,total-count);
    const invalid=!Number.isInteger(goal)||goal<0||goal>total;
    const remaining=invalid?0:Math.max(0,goal-count);
    let message=invalid?'份数超出范围。本题共有 '+total+' 份，还剩 '+left+' 份。':
      !left?'本题已经批完。':!remaining?'已阅 '+count+' 份，已达到目标。想继续，请先调整份数。':
      '已阅 '+count+' 份，再批 '+remaining+' 份就停。'+(goal<total?'留 '+(total-goal)+' 份未阅。':'');
    return {goal,remaining,invalid,message};
  }
  // Keep the teacher's input distinct from the next actual claim.
  function batchPreview(cfg,count,total,online=true){
    const p=plan(cfg,online);
    if(p.error)return {error:p.error};
    const {batch,chunk,lanes}=cfg;
    const selected='每批 '+batch+' 份 · 每次 '+chunk+' 份 · 并发 '+lanes;
    const range=total?scope(cfg,count,total):null;
    const next=range&&!range.invalid?Math.min(p.size,range.remaining):null;
    const reason=p.size<batch?'并发数为 '+lanes+'，为避免排队，每批最多领 '+p.size+' 份。':
      chunk>batch?'每次看的份数不会超过本批领到的份数。':p.hint;
    return {selected,next,range,reason,cap:p.size};
  }
  function probeResult(cfg,report){
    if(!report||cfg.engine!==report.engine||cfg.model!==report.model_display||
      cfg.effort!==report.effort||cfg.chunk!==report.chunk_size)return null;
    const values={batch:report.recommended_batch_size,chunk:cfg.chunk,lanes:report.max_safe_concurrency};
    if(error(values,['batch','chunk','lanes'])||values.lanes<2)return null;
    // A synthetic digit test cannot tell how long a real proof will take.
    return {...values,batch:Math.min(batchSize(values),4)};
  }
  return {recommended,batchSize,scope,effortLabel,modelNotes,info,efforts,selection,presets,limits,error,plan,batchPreview,probeResult};
})();
if(typeof module!=='undefined')module.exports=advice;
