'use strict';
// A plan is inert data. Only the controls rendered for this specific plan may call the desktop commands.
const assistantCore=(()=>{
  const library=typeof module!=='undefined'?require('./assistant-library.js'):assistantLibrary;
  const guide=typeof module!=='undefined'?require('./advice.js'):advice;
  const options={
    engine:{doubao:'豆包 CLI',codebuddy:'CodeBuddy CLI'},effort:{high:'high',xhigh:'xhigh',max:'max'},
    limit:{all:'批完剩余',until:'批到指定总数',leave:'预留'},merge:{balanced:'默认合分',average:'取平均分',high:'取高分',low:'取低分',weighted:'按比例'},
    rounding:{up:'向上取分',down:'向下取分',nearest:'四舍五入'},thirdPair:{average:'取平均分',same:'沿用双评'},
    sentinel:{third:'加评一次',flag:'标记复核'}
  };
  const labels={engine:'评分服务',model:'模型',effort:'思考强度',batch:'每批份数',chunk:'每次看几份',lanes:'并发数',trialCount:'试评份数',
    rate:'抽查比例（%）',limit:'何时停',quantity:'目标或预留份数',merge:'两次评分',rounding:'取整',highShare:'高分占比（%）',thirdPair:'三评后合分',sentinel:'分项差异'};
  const actions={...library.actions,
    status:'查进度',peerStats:'同组进度与均分',recommend:'推荐配置',recovery:'处理失败',reference:'参考答案',configure:'调整设置',jobs:'切换任务',tasks:'同步考试',
    login:'平台登录',refresh:'刷新本题进度',verify:'核对提交',service:'模型登录',check:'测试识图',probe:'测试并发',
    trial:'试评',once:'正式批一批',full:'连续阅卷',stop:'停止当前任务',audit:'抽查',teacher:'逐份定分',revision:'按新标准重评',
    recalculate:'重算成绩',source:'选择答卷',rubric:'编辑细则',material:'上传试卷和答案',run:'批阅设置',rules:'给分规则',auditRules:'抽查设置',
    results:'看试评结果',records:'看正式成绩',difference:'查看分差',review:'看抽查结果',history:'平台已评记录',exportTrial:'导出试评',
    exportScores:'导出成绩',exportReport:'导出抽查报告',guide:'使用说明',settings:'账号与设置',capture:'读取本题',none:'答疑'
  };
  function catalogue(env){
    const supported=Object.entries(actions).filter(([key])=>library.available(key,env));
    const engines=Object.entries(options.engine).filter(([key])=>env.components?.[key]!==false);
    return {actions:Object.fromEntries(supported),options:{...options,engine:Object.fromEntries(engines)}};
  }
  const field=(key,value)=>options[key]?.[value]??value;
  function proposal(cfg,patch,models,_locked=false,modelCatalog){
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('请说清要修改的设置。');
    const next={...cfg},allowed=Object.keys(labels),extras=[];
    if(Object.hasOwn(patch,'auditAtLimit')){
      if(typeof patch.auditAtLimit!=='boolean')throw Error('自动抽查请选开启或关闭。');
      if(patch.auditAtLimit!==!!cfg.auditAtLimit)extras.push(['到达目标后抽查',cfg.auditAtLimit?'开':'关',patch.auditAtLimit?'开':'关']);
      next.auditAtLimit=patch.auditAtLimit;
    }
    if(Object.hasOwn(patch,'auditRule')){
      const r=patch.auditRule;
      if(r!==null){
        if(!r||typeof r!=='object'||Array.isArray(r)||!Object.keys(r).length||Object.keys(r).some(k=>!['merge','rounding','highShare','thirdPair','sentinel'].includes(k)))throw Error('抽查规则无效。');
        const candidate=proposal({...cfg,...cfg.auditRule},r,models).next;
        next.auditRule=Object.fromEntries(['merge','rounding','highShare','thirdPair','sentinel'].map(k=>[k,candidate[k]]));
      }else delete next.auditRule;
      const show=r=>!r?'跟随批阅':[field('merge',r.merge),...(r.merge==='weighted'?['高分占 '+r.highShare+'%']:[]),field('rounding',r.rounding),field('thirdPair',r.thirdPair),field('sentinel',r.sentinel)].join(' · ');
      if(show(cfg.auditRule)!==show(next.auditRule))extras.push(['抽查规则',show(cfg.auditRule),show(next.auditRule)]);
    }
    for(const [key,v] of Object.entries(patch)){
      if(key==='auditAtLimit'||key==='auditRule')continue;
      if(!allowed.includes(key)||options[key]&&!Object.hasOwn(options[key],v)||!['string','number'].includes(typeof v))
        throw Error('这项设置无法直接应用，请到批阅设置里检查。');
      next[key]=v;
    }
    const issue=guide.error(next);
    if(issue)throw Error(issue);
    if(!Number.isInteger(next.highShare)||next.highShare<0||next.highShare>100)throw Error('高分占比请填 0 到 100 之间的整数。');
    if(['engine','model','effort'].some(k=>Object.hasOwn(patch,k))&&(!Object.hasOwn(models,next.engine)||!models[next.engine].includes(next.model)||!guide.efforts(next.engine,next.model,modelCatalog).includes(next.effort)))
      throw Error('所选服务不支持这个模型或思考强度，请在批阅设置里重新选择。');
    const changed=allowed.filter(k=>cfg[k]!==next[k]);
    const changeset=Object.fromEntries(changed.map(k=>[k,next[k]]));
    if(Object.hasOwn(patch,'auditAtLimit'))changeset.auditAtLimit=next.auditAtLimit;
    if(Object.hasOwn(patch,'auditRule'))changeset.auditRule=next.auditRule||null;
    return {patch:changeset,
      changes:changed.map(k=>[labels[k],field(k,cfg[k])||String(cfg[k]??'未选'),field(k,next[k])]).concat(extras),next};
  }
  function parse(v,materials=false){
    if(!v||!Object.hasOwn(actions,v.action)||typeof v.action!=='string'||typeof v.reply!=='string'||!v.reply.trim())throw Error('没有看懂模型的回复，请换一种问法。');
    const p={reply:v.reply.trim().slice(0,3000),action:v.action};
    if(['paper','details'].includes(p.action)){
      if(Object.hasOwn(library.groups,v.group)&&typeof v.group==='string')p.group=v.group;
      for(const k of ['number','page'])if(Object.hasOwn(v,k)){
        if(!Number.isSafeInteger(v[k])||v[k]<1)throw Error('答卷序号和页码从 1 开始。');
        p[k]=v[k];
      }
    }
    if(p.action==='configure')p.settings=v.settings;
    if(p.action==='reference'&&materials&&typeof v.reference==='string')p.reference=v.reference.trim().slice(0,6000);
    return p;
  }
  function local(input){
    const t=input.trim().replace(/[？?！!。]+$/,'');
    const patterns=[
      ['peerStats',/(同组|全组|其他老师|其他教师|组内).*(进度|均分|平均分|偏松|偏严)|(均分|平均分|给分).*(同组|全组|偏松|偏严)/],
      ['status',/^(?:查(?:看|询)?|看看|现在|当前|任务|阅卷|批阅|评卷|试评|本题|的|一下)*(?:进度|状态|还剩多少份?|评了多少份?|批了多少份?|到哪了)(?:怎么样|如何|了|呢)?$/],
      ['recommend',/^(?:推荐(?:配置|模型|设置)?|试评(?:建议|报告|情况)|怎么调并发|为什么没通过)$/],
      ['recovery',/^(?:任务)?(?:超时|失败|重试|恢复|重连|断线|处理失败|重新分配)(?:怎么办|处理|了)?$/],
      ['reference',/^(?:给(?:我|出)?|生成|写|看看)?(?:本题的?)?(?:参考答案|答案参考)$/],
      ['refresh',/^(?:刷新|同步|核对)(?:本题|平台)?进度$/],
      ['jobs',/^(?:切换|查看|选择|重新分配)(?:作业|任务|题目)$|^作业夹$/],
      ['trial',/^(?:开始|继续|重新)?试(?:阅卷|评卷|评)$/],['full',/^(?:开始|继续)?(?:正式阅卷|连续批阅|连续阅卷)$/],
      ['stop',/^(?:停止|暂停)(?:任务|批阅|阅卷)?$/],['audit',/^(?:开始|继续)?抽查$/],['teacher',/^回评$/]
    ];
    for(const [action,re] of patterns)if(re.test(t))return {action};
    const request=library.match(t);if(request)return request;
    for(const [action,name] of Object.entries(actions))if(t===name)return {action};
    const parts=t.replace(/^(?:请|帮我|请帮我|把|将)+/,'').replace(/\s+(?=\d|份|%|％|路)/g,'').split(/[，,、；;。\s]+/).filter(Boolean),patch={};
    if(!parts.length)return null;
    for(const p of parts){
      const m=/^(并发数?|每批(?:领|最多)?|每次(?:看)?|试评(?:总数)?|抽查(?:比例)?|批到(?:累计)?|留下|预留)(?:调整为|调为|调到|改为|改成|设为|设置为|设置成|开到|开|到|为|=)?(\d+)(?:份|%|％|路)?$/.exec(p);
      if(!m)return null;
      const k=/并发/.test(m[1])?'lanes':/^每批/.test(p)?'batch':/^每次/.test(p)?'chunk':/^试评/.test(p)?'trialCount':/^抽查/.test(p)?'rate':'quantity';
      if(k==='quantity')patch.limit=p.startsWith('批到')?'until':'leave';
      patch[k]=Number(m[2]);
    }
    return {action:'configure',settings:patch};
  }
  function recovery(x,running){
    if(running)return {text:'任务仍在进行。程序会跟踪剩余时间，请勿重复开启。需要中断时，等当前提交核对完再继续。',steps:['status','stop']};
    if(x.teacherPending)return {text:'上次改分尚未查回。请先核对提交，程序只查回，不重交。',steps:['verify','records']};
    if(x.pendingCount)return {text:'有 '+x.pendingCount+' 份还不知道平台是否收到。先核对提交，确认前不会重新领卷或补交。',steps:['verify','records']};
    if(x.revision)return {text:'上次重评还未完成。请先查看已处理的成绩，再继续同一轮。',steps:[x.recalculating?'recalculate':'revision','records']};
    if(x.lastRun?.mode==='audit'&&!x.lastRun.ok)return {text:'上次抽查没有做完，可以接着抽查。',steps:['review','audit']};
    if(x.pilot&&!x.pilot.passed)return {text:x.pilot.metrics?'上轮没有通过。先看用时和分差，调整后用相同样卷复试。':'试评中断了。保持原设置可以接着评已保存的样卷。',steps:['recommend','trial','check']};
    return {text:'请先核对平台进度，测试模型能否读图，再从当前进度继续。不会自动重交旧成绩。',steps:['refresh','check','trial']};
  }
  function peerSummary(stats){
    const s=stats?.summaries?.[stats.currentIndex];
    if(!s||!Number.isFinite(stats.fetchedAt))return null;
    const out={fetchedAt:stats.fetchedAt};
    for(const k of ['completedCount','totalCount','percent','groupAvg','sampleCount','myAvg','delta'])
      out[k]=Number.isFinite(s[k])?s[k]:null;
    return out;
  }
  return {actions,labels,options,catalogue,local,parse,proposal,recovery,peerSummary};
})();
if(typeof module!=='undefined')module.exports=assistantCore;
