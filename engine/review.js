'use strict';
// One set of rules for trial metrics, the desktop reader and audit sampling.
const reviewRules = (() => {
  const {questionThresholds,compareItems}=typeof module!=='undefined'?require('./scoring.js'):scoring;
  const levels = { critical:'必须核实', priority:'优先看图', reminder:'模型提醒' };
  const bands = ['0 分','低分（<50%）','中分（50%–80%）','高分（≥80%）','满分'];
  function band(s, max) {
    if (!Number.isFinite(s) || s < 0 || s > max) throw Error('存在无效成绩');
    return s === 0 ? 0 : s < max * 0.5 ? 1 : s < max * 0.8 ? 2 : s < max ? 3 : 4;
  }
  const queued = a => ['未开始','已送评'].includes(a?.status);
  const unresolved = r => r.teacher?.pending || (!r.teacher && r.review?.status?.includes('核实'));
  const phrase = (old, score) => '核定 ' + old + ' → ' + score;
  function quickScores({score,result}, {maxScore,step}) {
    const values = new Map();
    for (const [label,n] of [['零分',0],['满分',maxScore],['终分',score],
      ['一评',result?.a?.total],['二评',result?.b?.total],['三评',result?.c?.total]]) {
      if (Number.isFinite(n) && n>=0 && n<=maxScore && Number.isInteger(n/step) && !values.has(n))
        values.set(n,label);
    }
    return values;
  }
  function adjustScore(value,direction,{maxScore,step}) {
    const ticks = (Number.isFinite(value)?value:0)/step;
    const next = direction>0 ? Math.floor(ticks)+1 : Math.ceil(ticks)-1;
    return Math.max(0,Math.min(Math.floor(maxScore/step),next))*step;
  }
  function difference(r) {
    const first=r.result?.a?.total, second=r.result?.b?.total;
    if(r.state==='试评'&&r.result?.sentinelFlag)return '分项差 '+r.result.maxItemDiff+' 分';
    if(r.review?.gap>0)return '抽查差 '+r.review.gap+' 分';
    if(Number.isFinite(first)&&Number.isFinite(second)&&first!==second)return '相差 '+Math.abs(first-second)+' 分';
    for(const g of [r.result,r.review?.graded]){
      if(g?.a?.points && g.b?.points && g.a.points.some((n,i)=>n!==g.b.points[i]))return '步骤分不同';
      if(g?.a && [g.b,g.c].some(x=>x && x.total!==g.a.total))return '评分不同';
    }
    return r.review?.itemGap>0?'步骤分不同':'';
  }
  function warning(result, audit, maxScore = null, limits = null) {
    const th=questionThresholds(maxScore,limits);
    const hard = /HOLD|无法判读|无法评分|未能判分/i;
    const doubt = /请核对|请核实|前后矛盾|字迹不清|无法辨认|看不清|模糊|疑点|存疑|不确定|疑似/;
    const conflict = values => {
      const nums=values.filter(Number.isFinite);
      return nums.length>1 && (Math.max(...nums)-Math.min(...nums)>th.thirdGap || (nums.includes(0)&&Math.max(...nums)>0));
    };
    if(/核实|零分复核非零|实锤分差/.test(audit?.status)||hard.test(audit?.status)||hard.test(audit?.review?.note)||
      audit?.gap>th.thirdGap||audit?.itemGap>=th.itemGap||compareItems(audit?.origPoints,audit?.review?.points,th).limit||conflict([audit?.score,audit?.review?.total])||
      audit?.reasons?.some(x=>['zeroFlip','scoreGap','itemGap','hold','equalGaps'].includes(x)))return 'critical';
    let hints=0, different=!!difference({result,review:audit});
    for(const g of [result,audit?.graded]){
      if(!g)continue;
      const raters=[g.a,g.b,g.c].filter(Boolean);
      if(g.hold||g.equalGaps||hard.test(g.status)||hard.test(g.errorReason)||raters.some(x=>x.hold||hard.test(x.status)||hard.test(x.note))||
        conflict(raters.map(x=>x.total))||g.sentinelFlag||g.maxItemDiff>=th.itemGap)return 'critical';
      for(const x of raters){
        if(doubt.test(x.note))hints++;
        if(x.points && g.a?.points){
          const {gap,limit}=compareItems(g.a.points,x.points,th);
          if(limit)return 'critical';
          if(gap)different=true;
        }
      }
    }
    if(!audit?.graded && doubt.test(audit?.review?.note))hints++;
    return hints>1 || (hints && different) ? 'priority' : hints ? 'reminder' : '';
  }
  function auditCounts(rows) {
    const counts={complete:0,queued:0,consistent:0,small:0,issue:0,decided:0};
    for(const a of rows){
      if(queued(a)){counts.queued++;continue;}
      counts.complete++;
      if(a.teacher&&!a.teacher.pending)counts.decided++;
      else if(a.teacher?.pending||a.status?.includes('核实'))counts.issue++;
      else if(a.gap>0)counts.small++;
      else counts.consistent++;
    }
    return counts;
  }
  function select(job, filters) {
    const {tab,filter='',level,queue='complete',range,exact,unread}=filters;
    const all=[...job.rows,...job.external];
    const groups={formal:job.rows,trial:job.trials,pending:job.waiting,review:all.filter(r=>r.review),
      difference:all.filter(difference),issue:all.filter(unresolved),warning:all.filter(r=>r.warning)};
    const norm=v=>String(v??'').toLowerCase().replace(/\s+/g,'');
    const query=norm(filter);
    const pool=groups[tab].filter(r=>{
      if(tab==='review'&&queue!=='all'&&queued(r.review)!==(queue==='queued'))return false;
      if(tab==='warning'&&level&&r.warning!==level || unread&&r.reviewed)return false;
      return !query||[r.label,r.number,r.id,r.state,r.review?.status,difference(r),levels[r.warning],
        r.teacher&&'教师核定',r.reviewed&&'已看过'].some(v=>v && norm(v).includes(query));
    });
    const bins=new Map(), counts=bands.map(()=>0);
    const rows=pool.filter(r=>{
      if(!Number.isFinite(r.score))return range==null && exact==null;
      const k=band(r.score,job.job.maxScore);
      counts[k]++;
      bins.set(r.score,(bins.get(r.score)||0)+1);
      return (range==null||range===k)&&(exact==null||exact===r.score);
    });
    return {groups,pool,rows,counts,bins};
  }
  return {levels,bands,band,queued,unresolved,phrase,quickScores,adjustScore,difference,warning,auditCounts,select};
})();
if(typeof module!=='undefined')module.exports=reviewRules;
