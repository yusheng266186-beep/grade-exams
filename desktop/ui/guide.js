'use strict';
// Single source of truth for the in-app walkthrough and the standalone teacher handbook.
const guidePages=[
  ['起步','从选考试到核对成绩','book-open',[
    ['先了解两个账号','智慧教育云负责考试、学生答卷和成绩。豆包或 CodeBuddy 负责看图和评分，登录其中一个评分服务即可。浏览器、Node 和 CLI 都随程序安装。'],
    ['线上评阅是主流程','登录 → 选考试 → 上传教师材料 → 关联题块 → 核对评分细则 → 试评或连续阅卷 → 查回复核。学生答卷由程序从平台领取。'],
    ['第一次可以先离线练习','打开「作业夹 → 体验样卷」，用 8 份虚构样卷练习试评、正式批阅、核对和裁定。体验作业不会连接账号或提交真实成绩。'],
    ['随时回来查阅','点右上角「账号与设置 → 使用指南」。下方可逐步翻阅，左侧目录可直接跳转。']
  ]],
  ['平台登录','连接智慧教育云','cloud',[
    ['进入教师工作台','在首页点「登录智慧教育云」。右侧选择账号或扫码登录。用微信扫描平台展示的二维码，并在手机上确认。已登录时可以直接进入阅卷任务。'],
    ['验证码与账号安全','按平台提示在登录区域输入验证码或完成滑块验证。验证码失效时点击平台提供的刷新入口。账号、密码和验证码只在平台验证区域输入，不发给评分模型。'],
    ['找到考试','登录后同步当前任务页。可搜索考试、筛选未完成任务。若列表不全，从「选择考试与题块」切换学期、月份或翻页，再返回工作台同步。'],
    ['登录过期或切换账号','先结束任务。必要时从「账号与设置 → 清除登录状态」清除平台会话并重新登录。已保存的本机作业会保留，模型服务的登录独立管理。']
  ]],
  ['评分服务','登录内置 CLI','circle-user-round',[
    ['豆包 CLI','在「账号与设置」点豆包的「扫码登录」。用豆包客户端扫描弹窗中的二维码，在手机上确认。已有有效会话时直接显示登录完成。若图片未出现，点「终端扫码」使用官方字符二维码。'],
    ['CodeBuddy CLI','点「登录 / 管理」，在内置终端按方向键选择官方登录方式，按回车确认。按提示完成扫码、浏览器授权或输入授权码。已有会话时可输入 /login 切换账号。只在对应服务中授权。'],
    ['选择模型和思考强度','在「试卷与答案」或批阅工作台选服务、模型和强度。初次可试 DeepSeek V4.1 Flash 与 high。推导复杂时可试 max，再比较试评质量和耗时。Hy4 只支持 high。'],
    ['检查识图与额度','在批阅工作台点「识图预检」。预检使用合成数字图，会消耗模型额度。失败时检查登录、模型权限、网络和额度，先解决预检再领取真实答卷。']
  ]],
  ['考试与材料','上传试卷和参考答案','file-text',[
    ['选择一场考试','点考试行的「试卷与答案」，选文件或拖入两栏。也可直接粘贴题干和答案。若答案附在同一 PDF，可在两栏分别填页码，再选同一文件。'],
    ['只选本题所在页','支持 PDF、DOCX、PNG、JPG、WebP、TXT、MD。先填 PDF 页码，例如 2,5-6，再选文件。单文件 ≤ 40 MB，一次最多 12 页 PDF，两栏合计最多 16 张图。扫描件注意清晰度，复杂 Word 公式建议另存为 PDF。'],
    ['关联题块','点「前往选择题块」，在平台打开对应考试的一道题，使用普通单份批阅模式。回工作台点「使用本题」，核对题号、题块、满分和给分步长。只保留一个目标题块。'],
    ['材料如何保存','点生成前只在本机读取材料。原文件仍由你保管。本次运行中，同一教师、学校及试卷的其他题块可点「载入本场材料」。退出后重新选文件，已采用的题干、答案及细则保留。']
  ]],
  ['评分细则','决定每一步给多少分','file-pen-line',[
    ['沿用答案标准','参考答案已有明确分值时使用。核对每项引用和分数，特别注意累计分。例如两处累计 4 分、10 分，对应分项应为 4 分和 6 分。扫描件可点「对照答案图」复查。'],
    ['Agent 拟定','没有现成分值时选这一项。确认发送教师材料后，模型根据题干、解法和满分给出草稿。检查符号、图表、等价解法、步骤分、前错后对的处理。'],
    ['先核对，再采用','「采用并编辑」可以修改。分项名不能重复，总分必须等于平台满分，每项符合 1 分或 0.5 分步长。也可手动填写，或导入项目的 JSON 细则。'],
    ['下一步由你决定','「采用并试评」先看判分效果。「采用并核对开评」进入正式确认页。生成、编辑、采用草稿均不会自动提交。进入正式阅卷后修改标准请使用变更回评。']
  ]],
  ['并发与批量','让每一批在时限内完成','gauge',[
    ['三个数字分别控制什么','每批份数是一次向平台领取的数量。每组份数是一个模型会话一次评几份。并发会话是同时运行的模型会话上限。每组需要两次独立评分，分歧还可能触发第三次。'],
    ['先小批试评','第一次建议每批 2 份、每组 1 份、并发 2。稳定后试每批 4 份、每组 2 份、并发 4。复杂题或多页图优先减少每组份数。并发越大越可能遇到限流。'],
    ['如何选常规档','先用「并发探测」测试合成图。若账号实测可稳定支持 8 路，常规题可用 12 / 3 / 8，表示每批 12 份，分成 4 组，双评约需 8 个会话。多页题可改 8 / 2 / 8。探测会使用额度。'],
    ['怎样调低负载','出现限流、429 或排队时先暂停，等待恢复后将并发从 8 降到 4，仍不稳定降到 2。超时或漏读时，优先减小每组和每批份数。每次只调整一项后试评，避免连续重试。']
  ]],
  ['试评与开评','确认后开始自动阅卷','scan-line',[
    ['先以 1 至 2 份试评','点击「拉卷试评」并核对范围。试评会领取平台答卷，将原图及评分要求交给选定服务，但不会提交分数。先确认学校允许该服务处理材料和答卷。'],
    ['检查双评','到「成绩与复核 → 试评」查看原图、分项和评语。默认分差 1 分以内取高分，大于 1 且不超过 2 分取均值并按步长向上取整。超过 2 分触发三评。分项差异和抽查比例可在合分与质控中设置。'],
    ['限定范围','「提交一批」只处理一批。「连续阅卷」按停批方式自动循环。累计批至 100 份包含平台已有成绩，保留未阅 10 份则会留下最后 10 份。'],
    ['最后确认','核对考试、题目、参考答案、分值和范围，勾选授权并确认后自动拉卷、双评、合分、提交、查回。保持目标页面和网络稳定，期间不要在平台手动改分或切换账号。']
  ]],
  ['查回与复核','核对成绩和异常记录','clipboard-check',[
    ['查回与停止','每批完成后按学生记录核对平台成绩。点击停止不能撤回已发出的提交。断网或回执中断后，回到原题先点「查回核对」，不要反复提交。'],
    ['处理待核记录','先核对平台已阅清单和本机记录。确定未入账时按提示核销待核记录，再继续。若考试、教师、题块变化，请切回原账号和原题。'],
    ['分层抽查与教师裁定','结卷后按分段抽查，默认 25%。在「成绩与复核」查看原图和各评意见。争议卷由教师核实，确认实际分数后才改分。'],
    ['变更回评与导出','有正式成绩后，修改细则应使用「变更回评」，核对新旧差异后确认。进入抽查后需保持原评分设置。导出 CSV 和抽查报告时注意学生隐私。']
  ]],
  ['其他功能','平台功能、作业与数据','layout-grid',[
    ['更多平台功能','从「平台功能」进入教师首页、智能测评、评阅监控、成绩分析、命题备课、智慧作业、资源中心和课表。更多业务以账号权限为准。页面在当前窗口切换，子页面可从上方标签切回。'],
    ['返回、刷新与快捷键','点「返回工作台」收起平台。Cmd / Ctrl + 1 回工作台，Cmd / Ctrl + 2 返回平台。刷新会重新加载当前页面，未保存的输入可能丢失。'],
    ['作业管理','「作业夹」可以继续上次作业。只有批阅本机扫描件时才使用「本地作业」，每份一张 PNG 或 JPG，先遮挡姓名和考号。教师试卷和参考答案应在在线考试中添加。'],
    ['数据与隐私','评分细则、作业记录、已保存的答卷图和日志存于本机。用「账号与设置 → 作业目录」查看。移走作业会把本地副本移到废纸篓或回收站，不删除平台成绩。']
  ]]
];
const guide=(()=>{
  const key='autograding.guide.v32';
  const presets=[['初次试评',2,1,2],['稳妥起步',4,2,4],['常规题',12,3,8],['复杂题',8,2,8]];
  function entry(idx){
    const [name,title,icon,lines]=guidePages[idx];
    const nav=guidePages.map(([label,,ico],i)=>`<button class="${i===idx?'chosen':'quiet'}" data-cmd="guide:${i}" ${i===idx?'aria-current="step"':''}>${I(ico)}${label}</button>`).join('');
    const extra=idx===5?table(['建议档位','每批','每组','并发'],presets.map(r=>r.map(enc)),'compact'):'';
    const direct=idx===1?btn(state.cloud?.connected?'cloud:tasks':'cloud:login',state.cloud?.connected?'阅卷任务':'平台登录','cloud','',busy()):idx===2?btn('auth:doubao','豆包扫码','log-in','',busy())+btn('auth:codebuddy','CodeBuddy 登录','circle-user-round','',busy()):'';
    const content=`<div class="guide-wrap"><aside><div class="guide-brand"><img src="assets/mark.svg" alt="">自动阅卷</div>${nav}</aside>
      <section><div class="guide-lead"><div><div class="overline">使用指南　${String(idx+1).padStart(2,'0')} / 09</div><h1>${title}</h1></div>${idx===0?'<img src="assets/folio.svg" alt="">':'<div class="tile-icon">'+I(icon)+'</div>'}</div>
      <div class="guide-progress"><span style="width:${(idx+1)/guidePages.length*100}%"></span></div>
      ${lines.map(([h,t],n)=>`<article><small>${n+1}</small><div><h3>${h}</h3><p>${t}</p></div></article>`).join('')}${extra}</section></div>`;
    const footer=btn('close','稍后查看','','quiet')+'<span class="grow"></span>'+direct+
      (idx?btn('guide:'+(idx-1),'上一步','arrow-left'):'')+
      (idx===guidePages.length-1?btn('close','回到工作台','check','primary'):btn('guide:'+(idx+1),'下一步','arrow-right','primary'));
    if(modal.open&&modal.classList.contains('guide')){
      modal.querySelector('.dialog-main').innerHTML=content;
      modal.querySelector('.dialog-foot').innerHTML=footer;
      modal.querySelector('.dialog-main').scrollTop=0;
      if(!calm())modal.querySelector('section').animate([{opacity:.55,transform:'translateX(9px)'},{opacity:1,transform:'none'}],{duration:230,easing:'ease-out'});
    }else dialog('使用指南',content,footer,'guide');
    localStorage.setItem(key,'seen');
  }
  function first(){
    if(!localStorage.getItem(key)&&!busy())entry(0);
  }
  function choose(i){
    if(!d()||sample()||busy())return;
    const [name,batch,chunk,lanes]=presets[i];
    Object.assign(C(),{batch,chunk,lanes});dirty();render();
    toast('已设为「'+name+'」 · 每批 '+batch+' 份 / 每组 '+chunk+' 份 / 并发 '+lanes+'。');
  }
  function suggestions(){
    if(!d()||sample())return '';
    const {batch,chunk,lanes}=C();
    const groups=Math.ceil(batch/chunk),needed=groups*2;
    const text=chunk>0&&batch>0&&lanes>0?'本批约分 '+groups+' 组，双评需要约 '+needed+' 个会话。'+
      (needed>lanes?'超过当前上限，部分任务将排队。':'三评另占会话。'):'请填写正整数。';
    return `<div class="guide-presets"><div class="spread"><small>快速设置</small>${btn('guide:5','如何调并发','circle-help','quiet small')}</div>
    <div class="actions">${presets.map(([n,b,c,l],i)=>btn('preset:'+i,n,'','small'+(b===batch&&c===chunk&&l===lanes?' chosen':''),busy(),n+' · 每批 '+b+' / 每组 '+c+' / 并发 '+l)).join('')}</div>
    <small id="laneHelp">${text}</small></div>`;
  }
  return {first,entry,choose,suggestions};
})();
if(typeof module!=='undefined')module.exports=guidePages;
