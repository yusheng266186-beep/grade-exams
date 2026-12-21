'use strict';
// Shared by the teacher's preview, the worker, re-scoring and post-grading audits.
// Use integer step units and integer percentages throughout, including half points.
const scoring=(()=>{
  const methods=[['balanced','相差不超过 1 分取高分，其他取平均'],['average','取平均分'],['high','取高分'],['low','取低分'],['weighted','按比例计算']];
  const rounds=[['up','向上取分'],['down','向下取分'],['nearest','四舍五入']];
  const defaults={merge:'balanced',rounding:'up',highShare:60,thirdPair:'average'};
  function normalize(mode='balanced'){
    const c=typeof mode==='string'?{merge:mode}:mode;
    const {merge,rounding,highShare,thirdPair}={...defaults,...c};
    if(!methods.some(([v])=>v===merge)||!rounds.some(([v])=>v===rounding)||!['average','same'].includes(thirdPair))throw Error('请检查给分规则和取整方式。');
    if(merge==='weighted'&&(!Number.isInteger(highShare)||highShare<0||highShare>100))throw Error('高分占比请填 0 到 100 之间的整数。');
    return {merge,rounding,...(merge==='weighted'?{highShare}:{}),thirdPair};
  }
  function mode(c){
    const r=normalize(c);
    // Keep the original confirmation identifier for unchanged historical jobs.
    if(['balanced','high'].includes(r.merge)&&r.rounding==='up'&&r.thirdPair==='average')return r.merge;
    return r;
  }
  function describe(value,step=1){
    const r=normalize(value);
    const method=r.merge==='weighted'?'高分占 '+r.highShare+'%，低分占 '+(100-r.highShare)+'%':methods.find(([key])=>key===r.merge)[1];
    const round=rounds.find(([key])=>key===r.rounding)[1];
    const third=r.thirdPair==='same'?'沿用上面的规则':'取平均分';
    return method+'。总分相差超过 2 分时再评一次，选最接近的两个分数'+third+'。按 '+step+' 分一档'+round+'。';
  }
  function compute(a,b,c,step=1,value='balanced',third=false){
    const r=normalize(value);
    if(![1,0.5].includes(step)||![a,b].every(n=>Number.isFinite(n)&&n>=0&&Number.isSafeInteger(n/step)))throw Error('分数与本题允许的分值不符。');
    let low=Math.min(a,b),high=Math.max(a,b);
    const extra=third||high-low>2;
    if(extra){
      if(typeof c!=='number'||c<0||!Number.isSafeInteger(c/step))throw Error('缺少三评');
      const [x,y,z]=[a,b,c].sort((m,n)=>m-n);
      if(x!==z&&y-x===z-y)throw Error('三个分数间隔相同，请老师核对原卷。');
      [low,high]=y-x<z-y?[x,y]:[y,z];
    }
    const method=extra&&r.thirdPair==='average'?'average':r.merge;
    const weight=method==='weighted'?r.highShare:method==='low'?0:method==='high'||(method==='balanced'&&high-low<=1)?100:50;
    const units=(low/step)*(100-weight)+(high/step)*weight;
    if(!Number.isSafeInteger(units))throw Error('分数超出范围。');
    const rounded=Math.floor((units+({up:99,down:0,nearest:50})[r.rounding])/100);
    return {score:rounded*step,raw:units*step/100,low,high,weight,extra};
  }
  function fromRecord(result,step,value){
    if(!result||result.hold||result.a?.hold||result.b?.hold||result.c?.hold)throw Error('缺少有效的评分记录，请先看原卷。');
    return compute(result.a?.total,result.b?.total,result.c?.total,step,value,!!(result.needThird||result.c));
  }
  // A missing auditRule deliberately follows the current formal rule. A
  // separate rule never changes the grades that were sent to the platform.
  function auditOptions(settings){
    const rule=settings.auditRule??settings;
    if(!rule.merge||!['third','flag'].includes(rule.sentinel))throw Error('请选择抽查给分规则和加评方式。');
    return {auditRate:settings.rate/100,mergeMode:mode(rule),sentinelMode:rule.sentinel};
  }
  function sameAudit(a,b){
    return a.auditRate===b.auditRate&&a.sentinelMode===b.sentinelMode&&
      JSON.stringify(mode(a.mergeMode))===JSON.stringify(mode(b.mergeMode));
  }
  // Keep reports from older versions understandable without altering saved records.
  function status(s){
    return String(s||'').replace('实锤分差超过2分','相差超过 2 分').replace('零分复核非零','原来是 0 分，抽查有分').replace('正批分项哨兵标黄','同一步给分差距较大').replace('分项偏差≥2','同一步相差至少 2 分').replace('差异在2分内','相差不超过 2 分').replaceAll('HOLD','未能判分').replace('已查回','已核对').replace('请人工核实','请老师核实');
  }
  return {auditOptions,sameAudit,status,methods,rounds,defaults,normalize,mode,describe,compute,fromRecord};
})();
if(typeof module!=='undefined')module.exports=scoring;
