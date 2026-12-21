'use strict';
// Shared by the renderer, workspace validation and the offline handbook.
const advice=(()=>{
  const recommended='DeepSeek V4.1 Flash';
  const presets=[
    ['初次试评',2,1,2],['稳妥起步',4,2,4],['常规批阅',12,3,8],['复杂多图',2,1,4]
  ];
  const limits={batch:['每批份数',1,30],chunk:['每组份数',1,4],lanes:['并发数',1,24],rate:['分层抽查比例',5,100],quantity:['目标份数',0,1000000]};
  const modelNotes={
    'DeepSeek V4.1 Flash':'日常起步，先用 high 核对分项。',
    'GLM 5.3 Flash':'可用相同样卷对比读图和给分。',
    'GLM 5.3 FlashX':'可与 Flash 用同一批样卷对比。',
    'GLM 5.4':'可用于复查长解答和等价解法。',
    'DeepSeek V4 Pro':'可用于复查多步计算或证明题。',
    'Qwen 4 Max':'可用于对照图表、公式和文字混排题。',
    'Hy4':'仅提供 high。先做识图预检。'
  };
  function efforts(engine,model){
    if(!model)return [];
    if(model==='Hy4')return ['high'];
    return engine==='doubao'?['high','xhigh','max']:['high','max'];
  }
  function selection(cfg,key,value,catalog){
    const next={engine:cfg.engine,model:cfg.model,effort:cfg.effort,[key]:value};
    if(key==='engine'){
      next.model=catalog[value]?.includes(recommended)?recommended:'';
      next.effort=next.model?'high':'';
    }else if(key==='model'){
      next.effort=value?'high':'';
    }
    if(!catalog[next.engine]?.includes(next.model))return {engine:next.engine,model:'',effort:''};
    if(!efforts(next.engine,next.model).includes(next.effort))next.effort='';
    return next;
  }
  function error(cfg,keys=Object.keys(limits)){
    for(const k of keys){
      const [name,min,max]=limits[k],n=cfg[k];
      if(!Number.isInteger(n)||n<min||n>max)return name+'请填 '+min+' 到 '+max+' 之间的整数。';
    }
    return '';
  }
  // Full batch before caching, retries and arbitration. Matches engine/grading.cjs.
  function plan(cfg){
    const invalid=error(cfg,['batch','chunk','lanes']);
    if(invalid)return {error:invalid};
    const {batch,chunk,lanes}=cfg;
    const groups=Math.ceil(batch/chunk),sessions=groups*2;
    const parallel=Math.min(lanes,sessions),waiting=sessions-parallel;
    const summary='满批 '+batch+' 份，分 '+groups+' 组双评，共 '+sessions+' 个初评会话。首轮最多同时运行 '+parallel+' 个'+(waiting?'，另有 '+waiting+' 个排队。':'。');
    let hint='三评或重试会占用会话。稳定后再逐档增加并发。';
    if(lanes>sessions)hint='初评最多用到 '+sessions+' 路。继续调高并发对本批初评帮助有限。';
    else if(lanes>4)hint='建议先做并发探测。若出现 429 或限流，暂停后降到 '+(lanes>8?8:4)+' 路再试。';
    else if(lanes===1)hint='并发 1 会顺序双评。要测试并发，请先设为 2。';
    else if(waiting>lanes)hint='排队较多。建议先减少每批份数，或探测后再提高并发。';
    else if(chunk>1)hint='遇到漏读或多页答卷，先把每组降为 1 份，再小批试评。';
    else if(waiting)hint='排队属正常现象。试评稳定后可探测 4 路，限流时先降并发。';
    return {groups,sessions,parallel,waiting,summary,hint};
  }
  function probeResult(cfg,report){
    if(!report||cfg.engine!==report.engine||cfg.model!==report.model_display||
      cfg.effort!==report.effort||cfg.chunk!==report.chunk_size)return null;
    const values={batch:report.recommended_batch_size,chunk:cfg.chunk,lanes:report.max_safe_concurrency};
    return error(values,['batch','chunk','lanes'])||values.lanes<2?null:values;
  }
  return {recommended,modelNotes,efforts,selection,presets,limits,error,plan,probeResult};
})();
if(typeof module!=='undefined')module.exports=advice;
