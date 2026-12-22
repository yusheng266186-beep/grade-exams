'use strict';
// Shared by the teacher's preview, the worker, re-scoring and post-grading audits.
// Use integer step units and integer percentages throughout, including half points.
const scoring=(()=>{
  const highScale=maxScore=>Number.isFinite(maxScore)&&maxScore>=40;
  const isSingle=mode=>mode==='single'||mode?.merge==='single';
  function thresholds(maxScore=null,limits=null){
    const high=highScale(maxScore);
    const thirdGap=high?5:2,balancedHighGap=high?2:1,defaultItemGap=high?4:2;
    const limit=n=>Math.max(2,Math.ceil(n*0.2));
    const itemLimit=i=>Number.isFinite(limits?.[i])?limit(limits[i]):defaultItemGap;
    const itemGap=limits?.length?Math.max(defaultItemGap,...limits.map(limit)):defaultItemGap;
    return {highScale:high,thirdGap,balancedHighGap,defaultItemGap,itemLimit,itemGap};
  }
  // Small questions retain their original two-point sentinel, even for a large subpart.
  function questionThresholds(maxScore,limits=null){
    return thresholds(maxScore,highScale(maxScore)?limits:null);
  }
  function itemText(th,limits,prefix='同一步相差至少 '){
    const gaps=limits?.map((_,i)=>th.itemLimit(i));
    if(!gaps?.length)return prefix+th.itemGap+' 分';
    if(gaps.every(n=>n===gaps[0]))return prefix+gaps[0]+' 分';
    return '任一分项达到对应分差（依次为 '+gaps.join('、')+' 分）';
  }
  function compareItems(a,b,th){
    if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length)return {gap:0,limit:null};
    const gaps=a.map((n,i)=>Math.abs(n-b[i]));
    const index=gaps.findIndex((n,i)=>n>=th.itemLimit(i));
    return {gap:Math.max(0,...gaps),limit:index<0?null:th.itemLimit(index)};
  }
  const balancedLabel=maxScore=>'相差不超过 '+thresholds(maxScore).balancedHighGap+' 分取高分，其他取平均';
  const methods=[['balanced',balancedLabel()],['average','取平均分'],['high','取高分'],['low','取低分'],['weighted','按比例计算']];
  const rounds=[['up','向上取分'],['down','向下取分'],['nearest','四舍五入']];
  const defaults={merge:'balanced',rounding:'up',highShare:60,thirdPair:'average'};
  function normalize(mode='balanced'){
    if(isSingle(mode))throw Error('单评已停用，请重新选择双评规则。已有单评成绩须按新标准重评。');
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
  function describe(value,step=1,maxScore=null){
    const {thirdGap}=thresholds(maxScore);
    const r=normalize(value);
    const method=r.merge==='balanced'?balancedLabel(maxScore):r.merge==='weighted'?'高分占 '+r.highShare+'%，低分占 '+(100-r.highShare)+'%':methods.find(([key])=>key===r.merge)[1];
    const round=rounds.find(([key])=>key===r.rounding)[1];
    const third=r.thirdPair==='same'?'沿用上面的规则':'取平均分';
    return method+'。总分相差超过 '+thirdGap+' 分时再评一次，选最接近的两个分数'+third+'。按 '+step+' 分一档'+round+'。';
  }
  function compute(a,b,c,step=1,value='balanced',third=false,maxScore=null){
    const r=normalize(value);
    const valid=n=>Number.isFinite(n)&&n>=0&&Number.isSafeInteger(n/step);
    if(![1,0.5].includes(step)||!valid(a)||!valid(b))throw Error('分数与本题允许的分值不符。');
    const {thirdGap,balancedHighGap}=thresholds(maxScore);
    let low=Math.min(a,b),high=Math.max(a,b);
    const extra=third||high-low>thirdGap;
    if(extra){
      if(typeof c!=='number'||c<0||!Number.isSafeInteger(c/step))throw Error('缺少三评');
      const [x,y,z]=[a,b,c].sort((m,n)=>m-n);
      if(x!==z&&y-x===z-y)throw Object.assign(Error('三个分数间隔相同，请老师核对原卷。'),{code:'EQUAL_GAPS'});
      [low,high]=y-x<z-y?[x,y]:[y,z];
    }
    const method=extra&&r.thirdPair==='average'?'average':r.merge;
    const weight=method==='weighted'?r.highShare:method==='low'?0:method==='high'||(method==='balanced'&&high-low<=balancedHighGap)?100:50;
    const units=(low/step)*(100-weight)+(high/step)*weight;
    if(!Number.isSafeInteger(units))throw Error('分数超出范围。');
    const rounded=Math.floor((units+({up:99,down:0,nearest:50})[r.rounding])/100);
    return {score:rounded*step,raw:units*step/100,low,high,weight,extra};
  }
  function fromRecord(result,step,value,maxScore=null){
    if(result&&!result.b)throw Error('历史单评不能重算，请按新标准重评。');
    if(!result||result.hold||result.a?.hold||result.b?.hold||result.c?.hold)throw Error('缺少有效的评分记录，请先看原卷。');
    return compute(result.a?.total,result.b?.total,result.c?.total,step,value,!!(result.needThird||result.c),maxScore);
  }
  function historical(value,result){
    return isSingle(value)||result?.b===null;
  }
  const singleBatch=b=>isSingle(b.mergeMode)||b.result?.some(r=>r?.b===null);
  function describeHistory(value,result,step,maxScore){
    if(historical(value,result))return '历史单评'+(Number.isFinite(result?.a?.total)?'，给分 '+result.a.total+' 分':'')+'。';
    return describe(value,step,maxScore);
  }
  // A missing auditRule deliberately follows the current formal rule. A
  // separate rule never changes the grades that were sent to the platform.
  function auditOptions(settings){
    const rule=settings.auditRule??settings;
    if(!rule.merge||!['third','flag'].includes(rule.sentinel))throw Error('请选择抽查给分规则和加评方式。');
    return {auditRate:settings.rate/100,mergeMode:mode(rule),sentinelMode:rule.sentinel};
  }
  function sameAudit(a,b){
    return !isSingle(a.mergeMode)&&!isSingle(b.mergeMode)&&a.auditRate===b.auditRate&&a.sentinelMode===b.sentinelMode&&
      JSON.stringify(mode(a.mergeMode))===JSON.stringify(mode(b.mergeMode));
  }
  function sameAuditSource(previous,current){
    // Legacy receipts may omit the CLI ID. Compare every field they did record.
    return (previous.serviceRoute||'internal')===(current.serviceRoute||'internal')&&
      ['jobHash','engine','model','effort','cliId'].every(k=>previous[k]===undefined||previous[k]===current[k]);
  }
  // Keep reports from older versions understandable without altering saved records.
  function status(s){
    return String(s||'').replace('实锤分差超过2分','相差超过 2 分').replace('零分复核非零','原来是 0 分，抽查有分').replace('正批分项哨兵标黄','同一步给分差距较大').replace('分项偏差≥2','同一步相差至少 2 分').replace('差异在2分内','相差不超过 2 分').replaceAll('HOLD','未能判分').replace('已查回','已核对').replace('请人工核实','请老师核实');
  }
  return {thresholds,questionThresholds,itemText,compareItems,balancedLabel,isSingle,highScale,historical,singleBatch,describeHistory,auditOptions,sameAudit,sameAuditSource,status,methods,rounds,defaults,normalize,mode,describe,compute,fromRecord};
})();
if(typeof module!=='undefined')module.exports=scoring;
