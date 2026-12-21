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
    ['下次自动恢复','成功登录后，即使当前没有考试，重启也会尝试恢复有效的平台登录。登录有效期由智慧教育云决定。若提示过期，请重新验证。'],
    ['记住账号和密码（可选）','在个人电脑上，第一次先点登录页左侧「记住账号和密码」，输入一次，点「加密保存并填入」。核对右侧账号并点平台的登录按钮。无需再勾选网页的记住密码。已经登录的用户也可在「账号与设置 → 智慧教育云」中单独设置。'],
    ['验证码与扫码','自动填入只用于官方账号登录。验证码、滑块和微信扫码仍须本人完成，程序不会记录验证码，也不会用扫码推断密码。不要将密码或验证码发给评分模型。'],
    ['返回工作台','平台不会自动占满桌面。手动全屏时，按 Esc 或点顶栏「退出全屏」。在平台中按 ⌘ + 1（Windows 用 Ctrl + 1）可返回工作台，保留当前题块。'],
    ['找到考试','登录后同步当前任务页。可搜索考试、筛选未完成任务。若列表不全，从「选择考试与题块」切换学期、月份或翻页，再返回工作台同步。'],
    ['更新、忘记或换账号','从「账号与设置 → 智慧教育云」可更新或忘记本机加密保存的账号和密码。忘记后当前会话仍然有效。换账号或离开共享设备前，先结束任务，再点「清除登录状态」，同时移除平台会话、网页数据和本机保存的账号密码。作业和评分服务授权会保留。']
  ]],
  ['登录与模型','选评分服务、模型和思考强度','circle-user-round',[
    ['豆包 CLI','在「账号与设置」点豆包的「扫码登录」。用豆包客户端扫描弹窗中的二维码，在手机上确认。已有有效会话时直接显示登录完成。若图片未出现，点「终端扫码」使用官方字符二维码。'],
    ['CodeBuddy CLI','点 CodeBuddy 的「扫码登录」，用微信扫描国内站官方二维码并在手机上确认。有效登录会直接沿用。二维码过期请点「重新获取」，已登录时可点「切换账号」。只扫描自己发起的登录请求。'],
    ['日常先试 DeepSeek V4.1 Flash · high','选好已登录的服务后，程序会填入这组建议值。在「试卷与答案」或「批阅工作台」点「模型怎么选」可以切换。先试评 1 到 2 份，核对手写公式、图表和每步给分。'],
    ['复杂推导先保持模型不变','证明题、跨页推导或等价解法容易漏步时，可用同一批样卷把 high 调到 max，再比较分项与耗时。豆包还可用中间档 xhigh。更高强度可能更慢、消耗更多额度，读图模糊应先换清晰图片。'],
    ['两种服务的可选模型','两者都有 DeepSeek V4.1 Flash、GLM 5.3 Flash 和 GLM 5.4。豆包另有 DeepSeek V4 Pro、Qwen 4 Max。CodeBuddy 另有 GLM 5.3 FlashX、Hy4。Hy4 仅支持 high。实际权限以账号为准。'],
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
  ['并发与批量','并发数怎么设，什么时候调','gauge',[
    ['三个数字分别控制什么','每批份数是一次向平台领取的数量。每组份数是一次交给一个模型会话的答卷上限。并发数是同时运行的模型会话上限。每组需要两次独立评分，分歧还可能触发第三次。'],
    ['新作业从并发 2 开始','每批 2 份、每组 1 份会分为 2 组。独立双评共需 4 个初评会话，先跑 2 个，其余 2 个排队。完成一个就补一个。排队本身正常，三评和重试也会占用并发名额。'],
    ['何时升到 4 路','先做识图预检。看过试评结果、没有漏读或超时，再试「稳妥起步」每批 4 份、每组 2 份、并发 4。复杂题可用「复杂多图」每批 2 份、每组 1 份、并发 4。先确认账号可用 4 路。'],
    ['要增加并发，先探测','先输入想测试的并发数，点「并发探测」。超过 4 路会先测 4 路。探测用合成图并消耗额度，不领学生卷。确认通过 8 路后，常规题可试每批 12 份、每组 3 份、并发 8。换账号、模型或思考强度后要重新测试。'],
    ['自定义范围','每批可填 1 到 30 份，每组上限可填 1 到 4 份，并发数可填 1 到 24。先用每批份数除以每组上限，有余数就多分一组。组数乘 2 是满批初评会话数。提高并发不会改变领取份数，超过这个数对初评帮助有限。'],
    ['怎样调低负载','出现限流或 429 时先暂停，等待恢复后将并发从 8 降到 4，仍不稳定降到 2。超时或漏读时，优先减小每组和每批份数。每次只调整一项后试评，避免连续重试。']
  ]],
  ['试评与开评','确认后开始自动阅卷','scan-line',[
    ['先以 1 至 2 份试评','点击「拉卷试评」并核对范围。试评会领取平台答卷，将原图及评分要求交给选定服务，但不会提交分数。先确认学校允许该服务处理材料和答卷。'],
    ['文字较长时','题干、参考答案和给分依据旁的放大按钮可打开独立编辑区。点「应用修改」或按 Ctrl / ⌘ + Enter 回填，取消会保留原内容。分项合计旁会显示还差或超出多少分。'],
    ['检查双评','到「成绩与复核 → 试评」查看原图、分项和评语。默认分差 1 分以内取高分，大于 1 且不超过 2 分取均值并按步长向上取整。超过 2 分触发三评。分项差异和抽查比例可在「批量与质控」中设置。'],
    ['怎样看进度','任务条按本次领取、双评、合分、提交和查回的实际步骤更新。等待模型或三评时可能停留。结卷或勾选到达目标后抽查时，最后 10% 用于抽查。下方「本题已阅」单独显示已有成绩份数，试评不会增加这个数字。'],
    ['限定范围','「提交一批」只处理一批。「连续阅卷」按停批方式自动循环。累计批至 100 份包含平台已有成绩，保留未阅 10 份则会留下最后 10 份。'],
    ['最后确认','核对考试、题目、参考答案、分值和范围，勾选授权并确认后自动拉卷、双评、合分、提交、查回。保持目标页面和网络稳定，期间不要在平台手动改分或切换账号。']
  ]],
  ['查回与复核','核对成绩和异常记录','clipboard-check',[
    ['连续阅卷超时','若评分超时且本批尚未提交，程序核对平台进度后按原目标自动重试，最多 3 次。连续两批超时会缩小批次，已设为每批 1 或 2 份时保持不变。平台可能重新分配答卷，只有图像和评分条件都相同才复用已完成结果。'],
    ['查回与停止','每批完成后按学生记录核对平台成绩。点击停止不能撤回已发出的提交。断网或回执中断后，回到原题先点「查回核对」，不要反复提交。'],
    ['处理待核记录','先核对平台已阅清单和本机记录。确定未入账时按提示核销待核记录，再继续。若考试、教师、题块变化，请切回原账号和原题。'],
    ['浏览成绩','在成绩表内向下滚动，表头保留在上方。长清单可点「到页尾」查看核对按钮与分布图。「有分差」可单看双评或抽查有分差的记录。按 ⌘ + F（Windows 用 Ctrl + F）查找答卷，按 Esc 清空。'],
    ['查看细节','双击答卷放大或恢复适宽，拖动平移。按住 Ctrl 滚动可在指针处缩放，点百分比恢复适宽。原图和评语分别滚动，关闭后回到清单原位置。'],
    ['逐份看原图','按清单筛选答卷，点「逐份看原图」，先独立判断再显示评分。左右方向键或「上一份」「下一份」可翻卷。每次翻页重新隐藏成绩。核实最后一行是否真的写出了结论，尤其要区分中间值和最终答案。此操作只读本机缓存，不发送图片或改分。'],
    ['分层抽查与教师裁定','结卷后按分段抽查，默认 25%，零分和三评卷必查。限量连续阅卷可勾选到达目标后抽查。在「成绩与复核」查看原图和各评意见。争议卷由教师核实，确认实际分数后才改分。'],
    ['变更回评与导出','有正式成绩后，修改细则应使用「变更回评」，核对新旧差异后确认。进入抽查后需保持原评分设置。导出 CSV 和抽查报告时注意学生隐私。']
  ]],
  ['其他功能','平台功能、作业与数据','layout-grid',[
    ['更多平台功能','从「平台功能」进入教师首页、智能测评、评阅监控、成绩分析、命题备课、智慧作业、资源中心和课表。更多业务以账号权限为准。页面在当前窗口切换，子页面可从上方标签切回。'],
    ['返回、刷新与快捷键','点「返回工作台」收起平台。Cmd / Ctrl + 1 回工作台，Cmd / Ctrl + 2 返回平台。刷新会重新加载当前页面，未保存的输入可能丢失。'],
    ['快速查找','在任务页或成绩页按 Ctrl / ⌘ + F 搜索，按 Esc 清空。选择「静读模式」可以减少动效。'],
    ['作业管理','「作业夹」可以继续上次作业。只有批阅本机扫描件时才使用「本地作业」，每份一张 PNG 或 JPG，先遮挡姓名和考号。教师试卷和参考答案应在在线考试中添加。'],
    ['数据与隐私','评分细则、作业记录、已保存的答卷图和日志存于本机。用「账号与设置 → 作业目录」查看。移走作业会把本地副本移到废纸篓或回收站，不删除平台成绩。']
  ]]
];
const guide=(()=>{
  const key='autograding.guide.v32';
  function entry(idx){
    const [name,title,icon,lines]=guidePages[idx];
    const nav=guidePages.map(([label,,ico],i)=>`<button class="${i===idx?'chosen':'quiet'}" data-cmd="guide:${i}" ${i===idx?'aria-current="step"':''}>${I(ico)}${label}</button>`).join('');
    const extra=idx===5?table(['建议档位','每批份数','每组上限','并发数'],advice.presets.map(r=>r.map(enc)),'compact'):'';
    const direct=idx===1?btn(state.cloud?.connected?'cloud:tasks':'cloud:login',state.cloud?.connected?'阅卷任务':'平台登录','cloud','',busy()):idx===2?btn('auth:doubao','豆包扫码','log-in','',busy())+btn('auth:codebuddy','CodeBuddy 登录','circle-user-round','',busy()):'';
    const content=`<div class="guide-wrap"><aside><div class="guide-brand"><img src="assets/mark.svg" alt="">自动阅卷</div>${nav}</aside>
      <section><div class="guide-lead"><div><div class="overline">使用指南　${String(idx+1).padStart(2,'0')} / ${String(guidePages.length).padStart(2,'0')}</div><h1>${title}</h1></div>${idx===0?'<img src="assets/folio.svg" alt="">':'<div class="tile-icon">'+I(icon)+'</div>'}</div>
      <div class="guide-progress"><span style="width:${(idx+1)/guidePages.length*100}%"></span></div>
      ${lines.map(([h,t],n)=>`<article><small>${n+1}</small><div><h3>${h}</h3><p>${t}</p></div></article>`).join('')}${extra}</section></div>`;
    const footer=btn('close','稍后查看','','quiet')+'<span class="grow"></span>'+direct+
      (idx?btn('guide:'+(idx-1),'上一步','arrow-left'):'')+
      (idx===guidePages.length-1?btn('close','回到工作台','check','primary'):btn('guide:'+(idx+1),'下一步','arrow-right','primary'));
    if(modal.open&&modal.classList.contains('guide')){
      modal.querySelector('.dialog-main').innerHTML=content;
      modal.querySelector('.dialog-foot').innerHTML=footer;
      modal.querySelector('.dialog-main').scrollTop=0;
      modal.querySelector('aside [aria-current]').scrollIntoView({block:'nearest'});
      controls.arrive(modal.querySelector('section'));
    }else dialog('使用指南',content,footer,'guide');
    localStorage.setItem(key,'seen');
  }
  function first(){
    if(!localStorage.getItem(key)&&!busy())entry(0);
  }
  function report(){
    return d()?.lastRun?.ok&&d().lastRun.mode==='probe'?advice.probeResult(C(),d().lastRun.probe):null;
  }
  function choose(id){
    if(!d()||sample()||busy())return;
    const result=id==='probe'?report():null;
    const src=result?['探测建议',result.batch,result.chunk,result.lanes]:advice.presets[id];
    if(!src)return;
    const [name,batch,chunk,lanes]=src;
    Object.assign(C(),{batch,chunk,lanes});dirty();render();
    toast('已设为「'+name+'」 · 每批 '+batch+' 份 / 每组 '+chunk+' 份 / 并发 '+lanes+'。');
  }
  function suggestions(){
    if(!d()||sample())return '';
    const {batch,chunk,lanes}=C(),plan=advice.plan(C()),rec=report();
    const presets=advice.presets.map(([n,b,c,l],i)=>{
      const active=b===batch&&c===chunk&&l===lanes;
      return `<button class="small${active?' chosen':''}" data-cmd="preset:${i}" aria-pressed="${active}" data-tip="每批 ${b} 份，每组最多 ${c} 份，并发 ${l} 路" ${busy()?'disabled':''}>
      ${n}<small>每批 ${b} · ${l} 路</small></button>`;
    });
    return `<div class="guide-presets">
      <div class="spread"><small>并发数决定同时运行的模型会话上限</small>${btn('guide:5','如何调并发','circle-help','quiet small')}</div>
      <div class="actions">${presets.join('')}</div>
      <div id="laneHelp" role="status">${plan.error?'<span class="warn">'+plan.error+'</span>':plan.summary+'<small>'+plan.hint+'</small>'}</div>
      ${rec?`<div class="probe-advice spread"><small>上次合成图通过 ${rec.lanes} 路，建议每批 ${rec.batch} 份，每组 ${rec.chunk} 份。请先小批试评。</small>${btn('preset:probe','采用建议','','small',busy()||rec.batch===batch&&rec.lanes===lanes)}</div>`:''}</div>`;
  }
  function pick(key,value){
    if(!d()||sample()||busy())return;
    const next=advice.selection(C(),key,value,env.models);
    Object.assign(C(),next);dirty();
  }
  function modelsList(engine){
    return `<ul class="model-list">${env.models[engine].map(m=>`<li><b>${enc(m)}</b><span>${enc(advice.modelNotes[m]||'请先小批试评。')}</span></li>`).join('')}</ul>`;
  }
  function modelHelp(c,inDialog=false){
    const {engine,model,effort}=c;
    const has=env.models[engine]?.includes(advice.recommended);
    const first=has&&model===advice.recommended&&effort==='high';
    const hint=!engine?'先选已登录的服务，将填入 DeepSeek V4.1 Flash · high。':
      !model?'推荐 DeepSeek V4.1 Flash，先用 high 试评。':
      first?'已选日常推荐。先用 high 试评，核对公式和步骤分。':
      model==='Hy4'?'Hy4 仅支持 high。请先确认账号有识图权限。':
      !effort?'日常推荐 high，长推导可以试 max。':
      effort==='high'?'high 适合先试评。多步证明易漏步骤，可对比 max。':
      effort==='xhigh'?'xhigh 介于 high 和 max 之间。先小批比较耗时和分项。':
      'max 可用于多步推导，可能更慢。建议每组 1 份。';
    const link=inDialog?`<details><summary>${I('circle-help')}模型怎么选</summary>${modelOptions(c,true)}</details>`:btn('modelHelp','模型怎么选','circle-help','small quiet');
    return `<div class="model-help"><small>${hint}</small>${link}</div>`;
  }
  function modelOptions(c,inDialog=false){
    const {engine,model,effort}=c;
    const has=env.models[engine]?.includes(advice.recommended);
    const preset=(val,label)=>btn((inDialog?'ref:recommend:':'recommend:')+val,label,'','small',busy()||model===advice.recommended&&effort===val);
    const items=engine?modelsList(engine):'<p>两种服务都提供 DeepSeek V4.1 Flash、GLM 5.3 Flash 和 GLM 5.4。选好服务后，可在这里查看全部模型。</p>';
    return `<div class="model-tips">
        <b>推荐从 DeepSeek V4.1 Flash 开始</b>
        <p>日常先用 high。证明题或复杂推导可试 max，再用同一份样卷比较分项和耗时。${engine==='doubao'?'豆包还可选中间档 xhigh。':''}强度越高，可能耗时越长、消耗更多额度。</p>
        ${has?`<div class="actions">${preset('high','日常 · high')+preset('max','复杂题 · max')}</div>`:''}
        ${items}<p>以上为选用建议，账号实际权限以识图预检为准。正式批阅后，请勿随意更换模型和强度。</p>
      </div>`;
  }
  function recommend(effort){
    if(!['high','max'].includes(effort)||!env.models[C().engine]?.includes(advice.recommended))return;
    pick('model',advice.recommended);pick('effort',effort);
  }
  function nextHint(x){
    if(x.pendingCount)return '有待核对的提交。先查回核对，不要重复提交。';
    if(x.lastRun?.stopped)return '任务已停止。先查回核对，再决定是否继续。';
    if(x.lastRun&&!x.lastRun.ok){
      if(x.lastRun.mode==='check')return '请检查登录、识图权限、网络和额度，再做预检。';
      if(x.lastRun.mode==='probe'||/429|710022004|限流/.test(x.lastRun.error||''))return '请检查账号额度和网络。若遇限流，等服务恢复后降低并发数，再做探测。';
      if(/超时|timeout/i.test(x.lastRun.error||''))return '请先核对提交记录。超时可先减小每批份数，多图题每组设为 1。';
    }
    if(x.issueCount)return '有争议卷，前往「成绩与复核 → 待裁定」对照原图。';
    if(x.total&&x.count===x.total)return '已批完。请在「成绩与复核」核对抽查结论，确认无误后导出。';
    if(x.trials.length)return '已试评。核对分项后可提交一批，确认稳定再连续阅卷。';
    if(!x.checked)return '首次建议先试评 1 至 2 份，核对原图、分项和评语。';
    return '已核对的成绩可在「成绩与复核」查看。连续阅卷将按停批方式执行。';
  }
  return {first,entry,choose,suggestions,modelHelp,modelOptions,modelsList,pick,recommend,nextHint};
})();
if(typeof module!=='undefined')module.exports=guidePages;
