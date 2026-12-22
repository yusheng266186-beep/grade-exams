'use strict';
// The same module supplies the model's action catalogue and the desktop dispatch table.
const assistantLibrary=(()=>{
  const groups={trial:'试评',formal:'已阅',audit:'抽查',pending:'待核对',local:'本地答卷',history:'平台已阅',question:'考试原题',answer:'参考答案',upload:'上传文件'};
  const actions={paper:'读取试卷',file:'添加材料',details:'查看单卷评分',overview:'分数概览',log:'运行记录',workflow:'查看操作清单',
    pending:'待核对提交',issues:'待老师确认',blind:'逐份看原图',pilotRules:'试评判断规则',restoreService:'恢复上批设置',modelHelp:'可选模型',
    rubricFile:'导入细则',exportRubric:'导出细则',validate:'检查细则',calibrate:'导出样卷',void:'处理未提交记录',
    local:'新建本地作业',sample:'体验样卷',select:'导入答卷',directory:'导入答卷文件夹',folder:'打开作业目录',openRecords:'打开记录目录',
    home:'我的阅卷',back:'返回上页',forward:'向前一页',account:'平台账号',cbSwitch:'切换 CodeBuddy 账号',about:'关于程序',draft:'拟定评分细则'};
  const routes={home:'home',back:'back',forward:'forward',account:'cloudAccount',cbSwitch:'cbSwitch',about:'about',pilotRules:'pilotRules',restoreService:'restoreService',
    modelHelp:'modelHelp',rubricFile:'rubricFile',exportRubric:'export:rubric',local:'create:local',sample:'create:demo',select:'select',directory:'directory',folder:'folder:',openRecords:'folder:records'};
  function available(key,{capabilities={},components={}}={}){
    if(key==='cbSwitch')return components.codebuddy!==false;
    if(key==='directory')return capabilities.directory!==false;
    if(key==='folder'||key==='openRecords')return capabilities.folder!==false;
    return true;
  }
  const areas=[
    ['选题与材料','home tasks login jobs capture source material file local sample select directory rubric rubricFile reference draft validate exportRubric'],
    ['模型与设置','service check probe run modelHelp restoreService rules auditRules configure'],
    ['试评与正式阅卷','trial recommend pilotRules results once full status stop log recovery verify pending void refresh'],
    ['查卷与回评','paper details overview peerStats blind history difference audit teacher review issues records revision recalculate'],
    ['文件与帮助','exportTrial exportScores exportReport calibrate folder openRecords guide account cbSwitch settings about back forward']
  ];
  const flow='我的阅卷选考试和题块 → 题目与进度关联作业 → 试卷与答案读教师材料 → 核对细则和满分 → 批阅工作台选模型、双评和抽查规则 → 试评 → 查看证据与用时 → 确认后正式批阅 → 逐批核对 → 抽查 → 老师核对争议卷。每份可有多页，试评分与正式成绩分开保存。作业夹切换题目，不混用不同题的记录。';
  function rows(x,group){
    if(!x)return [];
    return ({trial:x.trials,formal:x.rows,pending:x.waiting,local:x.files,audit:[...(x.rows||[]),...(x.external||[])].filter(r=>r.review)})[group]||[];
  }
  function summary(list){
    const scores=list.map(r=>r.score).filter(Number.isFinite);
    const diffs=list.map((r,i)=>{
      const a=r.result?.a?.total,b=r.result?.b?.total;
      if(Number.isFinite(a)&&Number.isFinite(b))return {number:i+1,gap:Math.abs(a-b)};
    }).filter(Boolean).sort((a,b)=>b.gap-a.gap).slice(0,5);
    return {count:list.length,scored:scores.length,thirds:list.filter(r=>r.result?.c).length,
      ...(scores.length?{mean:+(scores.reduce((m,x)=>m+x,0)/scores.length).toFixed(2),min:Math.min(...scores),max:Math.max(...scores)}:{}),diffs};
  }
  function counts(x){
    return Object.fromEntries(['trial','formal','audit','pending','local'].map(k=>[k,rows(x,k).length]));
  }
  function toInt(raw){
    if(/^\d+$/.test(raw))return Number(raw);
    const digits='零一二三四五六七八九';
    const [a,b]=raw.replace('两','二').split('十');
    return b===undefined?digits.indexOf(a):(a?digits.indexOf(a):1)*10+(b?digits.indexOf(b):0);
  }
  function match(t){
    if(/^(?:查看|显示|打开|读|读取|看)(?:本题的?)?(?:原题|题干|考试原题)$/.test(t))return {action:'paper',group:'question'};
    if(/^(?:读|读取)(?:本题的?)?(?:参考答案|答案)$/.test(t))return {action:'paper',group:'answer'};
    if(/^(?:查看|显示|打开|读|读取)?(?:试卷|答卷|原卷|原图|学生答卷|看卷)$/.test(t))return {action:'paper'};
    if(/^(?:添加|导入|上传|打开|读|读取)(?:文件|材料|原题|试卷文件|答案文件|PDF|图片|老师的试卷)$/i.test(t))return {action:'file'};
    if(/^(?:查|看|查询|查看)?(?:统计|分数概览|分数分布|成绩概览|平均分|哪些卷分差最大|分差最大的答卷)$/.test(t))return {action:'overview'};
    if(/^(?:能做什么|使用权限|操作清单|功能清单|你的权限|程序架构|你能做什么)$/.test(t))return {action:'workflow'};
    const m=/第\s*([一二两三四五六七八九十\d]+)\s*(?:份|张卷|篇)/.exec(t);
    if(!m||/(?:不准|不要|禁止)(?:打开|看|读)/.test(t))return null;
    const group=/平台已阅/.test(t)?'history':/抽查/.test(t)?'audit':/试评|试阅/.test(t)?'trial':/正式|已阅/.test(t)?'formal':/待核对/.test(t)?'pending':/本地/.test(t)?'local':undefined;
    const page=/第\s*([一二两三四五六七八九十\d]+)\s*页/.exec(t);
    return {action:/(?:评分记录|评分详情|评分明细|各项得分|每项得分)/.test(t)?'details':'paper',group,number:toInt(m[1]),page:page?toInt(page[1]):undefined};
  }
  function evidence(r,withNotes=false){
    const fields=[['一评',r?.result?.a],['二评',r?.result?.b],['三评',r?.result?.c],['回评一',r?.review?.graded?.a],['回评二',r?.review?.graded?.b],['回评三',r?.review?.graded?.c]];
    return ['记录得分 '+(r?.score??'待定'),...fields.filter(([,v])=>v).map(([name,v])=>name+' '+(v.total??'待定')+' 分　'+(v.points||[]).join(' / ')+(withNotes&&v.note?'\n'+v.note:''))].join('\n');
  }
  return {actions,routes,available,groups,areas,flow,summary,counts,match,evidence,rows};
})();
if(typeof module!=='undefined')module.exports=assistantLibrary;
