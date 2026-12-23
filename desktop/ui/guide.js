'use strict';
// Single source of truth for the in-app walkthrough and the standalone teacher handbook.
const walkthrough=({doubao=true,codebuddy=true}={},capabilities={})=>[
  ['第一次用','从选考试到提交成绩','book-open',[
    ['登录两个账号','先登录智慧教育云，找到自己的考试。再点右上角「账号与设置」，登录'+(doubao&&codebuddy?'豆包或 CodeBuddy，二选一即可':codebuddy?'CodeBuddy':'评分服务')+'。'],
    ['准备这道题','点考试下方的「试卷与答案」，放入原题和参考答案。学生答卷由程序从平台领取。'],
    ['先试评 10 到 20 份','核对题号和细则，在「批阅工作台」选试评总数。默认 10 份，剩余不足就用剩下的答卷。试评分只保存在本机。'],
    ['决定批几份','先看试评结果和建议。通过后，在「提交一批」和「连续阅卷」中选一种，核对范围再确认。看到「可继续批阅」时可直接确认续批范围。'],
    ['随时切换和返回','点底栏切换页面。点顶部考试名，可在同一个页面换题。左上角显示从哪里来、现在在哪页。点上一页的名字或左箭头返回，点右箭头前进。Mac 也可按 ⌘ [ 和 ⌘ ]，Windows 按 Alt 加左、右方向键。'],
    ['想先练习一次','从「作业夹 → 体验样卷」试用 8 份虚构答卷。练习不会连接平台。以后从「账号与设置 → 使用指南」回到这里。']
  ]],
  ['平台登录','怎样找到我的考试？','cloud',[
    ['登录智慧教育云','首页点「登录智慧教育云」。输入教师账号和密码，或用微信扫码。遇到验证码或滑块，请在登录页完成。'],
    ['自己的电脑可以记住密码','登录前点「记住账号和密码」，输入一次后点「加密保存并填入」，再点右侧登录。重开程序会尝试恢复登录。平台要求重新验证时，确认账号后再登录。'],
    ...capabilities.resident===false?[]:[['关窗后继续运行','在「账号与设置 → 智慧教育云」开启后台驻留。从菜单栏或托盘查看进度，结束时选「彻底退出」。登录自然过期后仍要手动验证。']],
    ['列表里找不到考试','先清空搜索，取消「只看未完成」。点「学期与月份」，在平台切换学期、月份或页码，再点「同步任务」。程序只同步当前页。'],
    ['怎样回到刚才的位置','「平台上一页」只在平台里后退。右上角的「返回」会写明你刚才打开平台的页面，点它就能回去。也可按 ⌘ 1 或 Ctrl 1。全屏时按 Esc 或点「退出全屏」。'],
    ['换老师使用这台电脑','结束批阅后，点顶部教师名新建或切换档案。每位教师使用独立登录分区，作业按教师核对。共用电脑不要保存密码，离开前在「账号与设置」清除自己的登录，评分服务需分别退出。']
  ]],
  ['评分账号','用哪个账号和模型？','circle-user-round',[
    ['选择一个评分服务','在「账号与设置」点「扫码登录」。'+(doubao?'豆包用手机豆包扫码。':'')+(codebuddy?'CodeBuddy 用微信扫码。':'')+'手机确认后回到程序。登录工具已装好，不用输入命令。'],
    ['使用 API 档案','在「管理 API Key」加密保存档案，再手动切换。仅将答卷发给可信且获得授权的服务。换站点或网关后要重新试评。'],
    ['核对积分','账号卡只统计本机调用。部分统计只含已上报的积分，官方额度请点「查看官方额度」。可在账号设置中开启同站点自动切号。有待查回记录时，请先核对提交。'],
    ['没看到二维码','如果提示已登录，可以直接使用。二维码过期就点「重新获取」。'+(doubao?'豆包仍不显示时，可点「备用扫码」。':'')+(codebuddy?'CodeBuddy 可在登录成功后点「切换账号」。':'')],
    ['不知道怎么选就用默认值','选择已登录的服务，先试 DeepSeek V4.1 Flash 和「常用 · high」。点「测试识图」，程序会发一张练习图，检查能否读图。测试会用少量额度。'],
    ['遇到证明题或长计算','试评时看看符号和关键步骤。需要更多推理时，可在正式批阅前试「最深入 · max」。它可能更慢、用更多额度。服务按模型列出可用的 high、xhigh、max 档位。'],
    ['刷新模型','在工作台「评分服务」或「账号与设置 → 查看可选模型与思考强度」点「刷新模型」。登录或切换账号后也会自动更新。只读查询不扣费，失败时沿用本站点上次的目录或内置清单。'],
    ['还可以选哪些模型','点「模型怎么选」看更新时间、各模型的档位和积分倍率。'+(doubao?'豆包内置 20 款。':'')+(codebuddy?'CodeBuddy 内置 17 款，另兼容 GLM 5.4 和 GLM 5.3 FlashX。Hy4 与 Hy4 (免费) 分开列出。':'')+'刷新保留作业原设置，列表外的模型标为「历史配置」。']
  ]],
  ['试卷与答案','怎样把材料放到对应的题目？','file-text',[
    ['左边放原题，右边放答案','在考试下点「试卷与答案」。可以拖文件，也可以粘贴文字。支持 PDF、DOCX、PNG、JPG、WebP、TXT、MD。公式多的文档建议用 PDF。'],
    ['只选与本题有关的页','先填页码再选文件。填 2,5-6 表示第 2、5、6 页。试卷和答案在同一份 PDF 时，两边分别填页码，再选同一文件。单个文件最多 40 MB，每次最多 12 页 PDF，两边合计最多 16 张图。'],
    ['确认要批哪道题','点「前往选择题块」。在平台打开这道题的普通单份批阅页，点「关联题目」或回工作台点「使用本题」。题块是平台分给你批的题目范围。核对考试、题号和满分。'],
    ['同一场考试还要批另一题','本次打开程序期间，可以点「载入本场材料」。先看所选页是否包含新题。关闭程序后需重新选原文件，已采用的题目、答案和评分细则会保留。']
  ]],
  ['评分细则','每一步给多少分？','file-pen-line',[
    ['答案里已经写了分值','选「沿用答案标准」。如果前一步累计 4 分、下一步累计 10 分，第二步只加 6 分。可点「对照答案图」核实。'],
    ['答案里没有分值','选「请模型拟定」，也可以点「手动填写」。核对考试和材料，勾选同意后点「生成评分细则」。这一步只发原题和答案，尚未领学生答卷。'],
    ['把容易误判的地方写清楚','例如题目问角度，可以写「算出余弦值得 1 分，写对角度再得 1 分」。说明其他解法如何得分，前面算错后面的步骤如何计分。'],
    ['对照满分检查','点「采用并编辑」。每项要有不同的名称，分数合计等于满分。按题目要求选整分或半分。长段文字可放大编辑，再点「应用修改」。'],
    ['决定下一步','想先调整点「采用并编辑」。点「采用并试评」会先让你确认试评份数和评分服务，试评后不会自动提交。']
  ]],
  ['速度与并发','每批领几份，怎样避免超时？','gauge',[
    ['试评总数和每批份数有什么区别','试评总数填 10，每批填 2，程序取 10 份不同的答卷，分 5 批试评。正式阅卷才会每批领 2 份。'],
    ['长解答和短答案怎么选','证明题、多页题选「长解答」，每批 2 份，每份单独看。短答案可试「短答案」，每批 4 份，一次最多看 2 份。先用样卷检查有没有漏看。'],
    ['并发数就是同时能做几次评分','2 份长解答，每份评两次，同时做 4 次就够了。选「预留重试」会把上限调到 8，空出的名额可在评分慢时帮忙重试。不会多领卷，也不保证更快。'],
    ['需要自己调时','直接改数字。每批可领 1 到 30 份，每次看 1 到 4 份，并发数可填 1 到 24。「下批」会显示实际计划领取的份数。快到目标或同时能评的份数不够时，程序会少领。'],
    ['怎样知道账号能不能同时评','先填并发数，再点「测试并发」。超过 4 会先测 4。测试用练习图，会消耗额度。测试通过后，仍要看真实试评用了多久。'],
    ['经常超时怎么办','先少领几份，长题每次只看 1 份。提示请求太多时，等一会儿再试，把并发从 8 降到 4，仍不稳定就选「逐份批阅」。']
  ]],
  ['给分规则','两次分数不同，最后给几分？','sliders-horizontal',[
    ['点「批阅给分规则」先试算','在「批阅工作台」先看示例，再保存。试评和正式评分都会采用这套规则。两次分数相同就用这个分数。'],
    ['想取高分、低分或平均分','假设两次是 8 分和 9 分。取高分得 9，取低分得 8，平均是 8.5。满分低于 40 分时，默认相差不超过 1 分取高分，超过 1 分且不超过 2 分取平均。'],
    ['想自己定比例','选「按比例计算」。高分占 70%，低分就占 30%。8 分和 9 分算出 8.7 分。高低按分数大小区分，哪次先评完都一样。'],
    ['有小数怎么办','本题只给整分时，8.7 向上取 9，向下取 8，四舍五入取 9。如果允许半分，向上取 9，向下或四舍五入取 8.5。刚好落在允许的分数上就保持原分。'],
    ['高分大题','满分达到 40 分时（如 60 分大题），默认相差不超过 2 分取高分，超过 2 分且不超过 5 分取平均，超过 5 分加评。每个分项的分差门槛为该项满分的 20% 向上取整，最低 2 分。已按旧规则核对过正式成绩的题目沿用旧门槛。'],
    ['两次相差很大','小题总分相差超过 2 分，再独立评一次。某一步相差至少 2 分时，可选再评一次或留给抽查。三次评分选最接近的两个，默认取平均，也能沿用两次评分的规则。三个不同分数间隔相同时，暂停请老师核对。'],
    ['已有正式成绩','点「仅用于后续批阅」可保留之前的分数。想调整已阅卷的取分方法，点「核对重算结果」，检查差异后再确认。重算使用各批原有双评或三评分数，不发答卷。老师已定分的卷会跳过，完成后旧抽查报告存档。']
  ]],
  ['开始批阅','这次批几份，会不会提交？','scan-line',[
    ['先看试评','确认学校允许使用所选服务。10 到 20 份真实答卷会发给该服务，原图和试评分留在本机。正式分数不会改变。再试同样份数时，优先用相同的答卷。'],
    ['怎么看建议','有超时、未完成、分数待定，或较慢一批用了超过八成时间，先调低每批份数。超过三成答卷的总分差超过本题门槛，或过半要三评，先核对细则和分歧大的卷。'],
    ['通过后怎么办','比较同一组卷子，先看分歧，再看速度。两次分数相同也可能看错，请先抽看原图。试评报告有效期为 24 小时。本轮已有正式提交核对通过，沿用原设置或只减少每批份数即可续批。即使已做半程抽查，也能换服务、模型、强度或微调细则。新配置试评通过后，确认范围即可续批，旧批次保留原记录。'],
    ['只提交一批','点「提交一批」，核对题号和份数后确认。平台收到成绩后，程序会逐份核对。想改设置，可先返回工作台。'],
    ['连续批到指定数量','例如一共 54 份，已阅 24 份，想再批 6 份，就选「批到指定总数」填 30。想把最后 10 份留给自己，就选「留下几份」填 10。看清「再批几份」再确认。'],
    ['限时内怎么评','领卷后，两次评分直接看原图，各自给分。单份限时 360 秒，批量限时 180 秒。尾批仅剩一份也按单份计时。程序会留出 15 秒用于提交。倒计时显示这批还可以用多久评分，等结果时进度条会暂时停住。请勿切换账号、换题或同时手动改分。'],
    ['什么时候抽查','批完整题会自动抽查。只批一部分时，可勾选「到达目标后抽查」再点「连续阅卷」。程序先核对已交的成绩，再抽查已阅卷。抽查不领新卷，不自动改分。']
  ]],
  ['核对与改分','哪些卷需要再看一眼？','clipboard-check',[
    ['抽查时就能看','点顶部或工作台的「查看实时抽查」。默认显示已完成的卷，可切到「排队中」。运行期间只能看图和回评依据。'],
    ['按分数筛选','点分数段或某一根柱子，再选页签、输入关键词。再次点同一根柱子取消精确分值。「逐份看原图」和「导出当前筛选清单 CSV」都使用这份清单。'],
    ['按预警复查','先核实红色的零分翻转、大分差或无法判读，再看橙色的多处疑点或评分冲突。黄色表示单路提醒。点「标为已看过」只记本机进度。'],
    ['先看「有分差」','「成绩与复核」里可以看两次分数、每步得分和抽查结果。分数相同也可能看错同一个符号。点「逐份看原图」，先看学生最后写了什么，再点「显示评分」。'],
    ['怎样翻卷和看细节','左右方向键翻卷，空格显隐评分，+ 和 − 缩放。同一轮保留缩放比例。按 E 定位到分数框，输入时暂停翻卷快捷键。'],
    ['改抽查比例和给分方式','在「批阅工作台」点「抽查给分规则」，或在「成绩与复核」点「抽查设置」。比例可填 1 到 100。想用不同的给分方式，取消勾选「沿用批阅给分规则」，选好后保存。'],
    ['想重新抽查','点「开始或继续抽查」并确认。同一批已阅卷沿用相同设置时只续查未完成的部分。调高或调低比例都会存档旧报告，保留已完成的抽查，只补查新增卷。调低后实际份数可能高于新目标。'],
    ['想换模型交叉抽查','可更换服务、模型、思考强度、细则或抽查给分规则。旧报告会存档，新抽中的卷会重新盲评。老师已定分的卷留在表中，不再送评。抽查不改正式成绩，也不会替换正批确认记录。'],
    ['为什么抽查的份数比预计多','零分卷、评了三次的卷和单项分差达到对应门槛的卷全部检查。其余答卷默认按总数的 25% 分层随机抽取，每个有普通卷的分数段至少抽 1 份。'],
    ['老师确认分数','切换模型或微调细则后也能单卷定分。任务结束且没有待查回提交时，即使还有未批卷也可打开任一本机已核对答卷的详情。核对原图、原分和新分，输入确认短语。查回前仍显示原分。断线后点「核对提交」，不要重交。接手前的外部手批卷及缺少本机原图的卷，请到平台人工处理。'],
    ['整道题的评分标准变了','即使已经抽查，也可修改细则后选「按新标准重评」。只发送需要重评且老师未定分的答卷。核对差异后决定是否改分。有待查回提交或改分时先核对，重评或重算中断后先完成原操作。']
  ]],
  ['遇到问题','超时、断网或成绩没显示怎么办？','circle-help',[
    ['评分超时，明确提示未提交','连续阅卷会等 3 秒，核对进度后重试。同一进度连续两次超时会减少每批份数，最少 1 份。第三次超时就暂停。每核对成功一批，超时次数清零。试评超时仍会尽量保存结果，供你核对。'],
    ['断网、点了停止或不确定是否提交','回到原题，先点「核对提交」。停止无法撤回已经发出的成绩。打开「平台已阅清单」核对实际分数，避免再交一次。'],
    ['确定平台没有收到这一批','提交满 3 分钟后，再点「处理未提交记录」。按提示确认，只清除本机这批待核对的标记，平台成绩不受影响。'],
    ['换评分服务或模型','可直接用当前设置抽查或试评。想切回上批的服务、模型和思考强度，在工作台点「恢复上批设置」。抽查比例和给分方式保留。'],
    ['清理诊断日志','在「账号与设置」点「清理诊断日志」。每份作业保留最近 7 天内至多 100 MB 的日志。成绩、原图、抽查记录不受影响。'],
    ['换电脑复查','任务结束后点「成绩与复核 → 导出备份包」。到另一台 Mac 或 Windows 电脑，点「我的阅卷 → 导入作业包」，核对考试、题号和份数。仅打开可信的 .autograde.zip。包内有原图，未加密，请妥善保管。'],
    ['接着批卷','相同作业不重复导入，记录冲突时先只读复查。确认「设为唯一可写主本」后原主本转为只读。在线续批前登录对应教师档案，进入原题核对提交和改分。确认进度及试评有效后，再调整停批目标。'],
    ['找回作业和导出记录','点「作业夹」继续上次的题。在「成绩与复核」可导出成绩和抽查报告。原图和记录放在「账号与设置 → 作业目录」。移走作业只把本机副本放入回收站。请妥善保管学生资料。'],
    ['只有本机扫描件时','到「作业夹 → 本地作业」导入，每份一张 PNG 或 JPG，先遮住姓名和考号。评分需要登录评分服务，成绩只保存在本机。']
  ]],
  ['阅卷助手','怎样用一句话安排阅卷？','notebook-pen',[
    ['随时叫出助手','点顶部「阅卷助手」，或按 ⌘ K（Windows 用 Ctrl K）。先看顶部的考试、题号，确定操作的是哪一题。'],
    ['直接查进度','点「查进度」看本机最近记录，或让大脑核对平台已阅清单。想查找异常时，可以要求查看最近的运行日志。'],
    ['比较同组均分','进入本题阅卷页，在「题目与进度」或「成绩与复核」点「刷新同组进度与均分」。展开「整场考试监控」可单查其他题块。输入「我的均分和同组相比如何」可在本机查看上次统计。问模型时只附本题汇总，不附教师名单。'],
    ['安排接下来的工作','输入「试评 12 份，每批 2 份，并发 4，批到 24」，核对变化再点「确认应用」。24 是累计已阅数。已有成绩也可请助手建议模型、强度和给分规则，应用设置不会自动提交或改分。输入「切换任务」可以换到自己名下的其他题。'],
    ['延续对话','按回车或点「发送」交给已选模型，点「本机处理」使用本机指令。每题在本机保留最近 60 条大脑消息。换模型或重连时自动带入近期摘要。点「新建对话」清空本题历史。请勿发送登录凭据。'],
    ['用模型处理多步任务','点「深化一题多解」「分析高分差卷」或「测最优并发」，按需要改写问题再发送。云端提交和改分默认需要确认。「全自动执行」打开时会直接执行，批量定分仍逐份查回。'],
    ['超时或断线','点「处理失败」。有待核对成绩就先查平台。查询遇到网络问题会自动再试一次。助手不会擅自补交或改分。']
  ]],
  ['读试卷','怎样让助手看原图？','scan-eye',[
    ['按卷序找到答卷','在原卷窗口点「问助手」，自动带入当前答卷的原图和评语。只看某一页时，点「读取试卷」按来源选择试评、已阅或抽查，序号以该来源的原始顺序为准。'],
    ['确认页码和评分','点图片放大。想看完整解题过程，就勾选所有相关页。分析分差时可勾选「附上各次评分和评语」。想让模型独立看一遍，取消勾选。'],
    ['再添加试卷和答案','点「读取试卷」，选「考试原题」「参考答案」或「上传文件」。上传 PDF 前可填页码。选好后点「加入对话」。同一次提问可放多份材料，合计最多 16 页图片。'],
    ['何时会发给模型','可直接粘贴截图或添加 TXT、MD 附件。发送前请核对题号、材料、服务和模型。点「发送」后，模型可按需读取作业材料和答卷。点消息里的缩略图可以放大核对。'],
    ['如何拟定细则','上传教师材料时勾选「这是教师原题或参考答案」。只使用教师材料，明确要求拟定评分细则。本题题号、分值和步长都符合时，可核对后写入草稿。学生答卷只用于分析。'],
    ['本机没有保存原图','如果原卷已在平台提交，可以选择「平台已阅」，按平台顺序只读查询。程序不会为聊天领取新卷。重新登录后要核对账号和题块。']
  ]]
];
const guide=(()=>{
  const key='autograding.guide.v32';
  let fromSettings=false;
  function entry(idx){
    if(!modal.open||!modal.classList.contains('guide'))fromSettings=modal.open&&!!modal.querySelector('.account-settings');
    const guidePages=walkthrough(env.components,env.capabilities);
    const [name,title,icon,lines]=guidePages[idx];
    const nav=guidePages.map(([label,,ico],i)=>`<button class="${i===idx?'chosen':'quiet'}" data-cmd="guide:${i}" ${i===idx?'aria-current="step"':''}>${I(ico)}${label}</button>`).join('');
    const extra='';
    const direct=idx===1?btn(state.cloud?.connected?'cloud:tasks':'cloud:login',state.cloud?.connected?'阅卷任务':'平台登录','cloud','',busy()):idx===2?
      services().map(k=>k==='doubao'?btn('auth:doubao','豆包扫码','log-in','',busy()):btn('auth:codebuddy','CodeBuddy 登录','circle-user-round','',busy())).join(''):'';
    const content=`<div class="guide-wrap"><aside><div class="guide-brand"><img src="assets/mark.svg" alt="">自动阅卷</div>${nav}</aside>
      <section><div class="guide-lead"><div><div class="overline">使用指南　${String(idx+1).padStart(2,'0')} / ${String(guidePages.length).padStart(2,'0')}</div><h1>${title}</h1></div>${idx===0?'<img src="assets/folio.svg" alt="">':'<div class="tile-icon">'+I(icon)+'</div>'}</div>
      <div class="guide-progress"><span style="transform:scaleX(${(idx+1)/guidePages.length})"></span></div>
      ${lines.map(([h,t],n)=>`<article><small>${n+1}</small><div><h3>${h}</h3><p>${t}</p></div></article>`).join('')}${extra}</section></div>`;
    const back=fromSettings?'settings':'close',destination=fromSettings?'账号与设置':deskNav.label(state.page);
    const footer=btn(back,'返回'+destination,'arrow-left','quiet')+'<span class="grow"></span>'+direct+
      (idx?btn('guide:'+(idx-1),'上一步','arrow-left'):'')+
      (idx===guidePages.length-1?btn(back,'完成','check','primary'):btn('guide:'+(idx+1),'下一步','arrow-right','primary'));
    if(modal.open&&modal.classList.contains('guide')){
      const previous=Number(modal.querySelector('aside [aria-current]').dataset.cmd.split(':')[1]);
      const {scrollLeft,scrollTop}=modal.querySelector('aside');
      const lastFocus=modal.contains(document.activeElement)?document.activeElement.dataset.cmd:null;
      modal.querySelector('.dialog-main').innerHTML=content;
      modal.querySelector('.dialog-foot').innerHTML=footer;
      modal.querySelector('.dialog-main').scrollTop=0;
      modal.querySelector('aside').scrollTo({left:scrollLeft,top:scrollTop,behavior:'instant'});
      const current=modal.querySelector('aside [aria-current]');
      current.scrollIntoView({block:'nearest'});
      if(lastFocus?.startsWith('guide:'))current.focus({preventScroll:true});
      viewMotion.arrive(modal.querySelector('section'),Math.sign(idx-previous));
      const at=i=>'scaleX('+((i+1)/guidePages.length)+')';
      viewMotion.move(modal.querySelector('.guide-progress span'),{transform:at(previous)},{transform:at(idx)},230);
    }else{
      dialog('使用指南',content,footer,'guide');
      if(idx&&matchMedia('(max-width: 820px)').matches)
        modal.querySelector('aside [aria-current]').scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    }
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
    const src=result?['测试建议',result.batch,result.chunk,result.lanes]:advice.presets[id];
    if(!src)return;
    const [name,batch,chunk,lanes]=src;
    Object.assign(C(),{batch,chunk,lanes});dirty();
    for(const [key,value] of Object.entries({batch,chunk,lanes})){
      const field=stage.querySelector('[data-bind="settings.'+key+'"]');
      if(field)field.value=value;
    }
    controls.refresh($('.run-controls'));updatePlan();
    toast('已选「'+name+'」，尚未领卷。');
  }
  function markPreset(){
    const group=$('.guide-presets');
    if(!group)return;
    const {batch,chunk,lanes}=C();
    const index=advice.presets.findIndex(([,b,c,l])=>b===batch&&c===chunk&&l===lanes);
    viewMotion.select(group,group.querySelector('[data-cmd="preset:'+index+'"]'));
    const probe=group.querySelector('[data-cmd="preset:probe"]'),rec=report();
    if(probe&&rec)probe.disabled=busy()||rec.batch===batch&&rec.lanes===lanes&&rec.chunk===chunk;
  }
  function suggestions(){
    if(!d()||sample())return '';
    const {batch,chunk,lanes}=C(),rec=report();
    const presets=advice.presets.map(([n,b,c,l],i)=>{
      const active=b===batch&&c===chunk&&l===lanes;
      return `<button class="small${active?' chosen':''}" data-cmd="preset:${i}" aria-pressed="${active}" data-tip="每批最多 ${b} 份，每次看 ${c} 份，并发数 ${l}" ${busy()?'disabled':''}>
      ${n}</button>`;
    });
    return `<div class="guide-presets">
      <div class="actions">${presets.join('')}</div>
      ${rec?`<div class="probe-advice spread"><small>练习图测试通过，并发数可试 ${rec.lanes}。请用真实试评确认速度。</small>${btn('preset:probe','使用建议','','small',busy()||rec.batch===batch&&rec.lanes===lanes&&rec.chunk===chunk)}</div>`:''}</div>`;
  }
  function pick(key,value){
    if(!d()||sample()||busy())return;
    const next=advice.selection(C(),key,value,env.models,env.modelCatalog);
    Object.assign(C(),next);dirty();
  }
  function modelLabel(engine,name){
    const credits=advice.info(engine,name,env.modelCatalog)?.credits;
    return name+(Number.isFinite(credits)?' · x'+credits.toFixed(2)+' 积分':'');
  }
  function pickerOptions(c){
    const list=env.models[c.engine]||[];
    const models=[['','选择模型'],...list.map(name=>[name,modelLabel(c.engine,name)])];
    if(c.model&&!list.includes(c.model))models.push([c.model,c.model+'（历史配置）']);
    const levels=advice.efforts(c.engine,c.model,env.modelCatalog);
    const prompt=c.effort&&!levels.includes(c.effort)?'原档位不可用，请重选':'选择强度';
    return {models,efforts:[['',prompt],...levels.map(k=>[k,advice.effortLabel(k)])]};
  }
  function modelsList(engine){
    if(!services().includes(engine)||!env.models[engine])return '';
    const updated=env.modelCatalog?.[engine]?.updatedAt;
    const rows=env.models[engine].map(name=>{
      const levels=advice.efforts(engine,name,env.modelCatalog).join(' / ');
      const note=Object.hasOwn(advice.modelNotes,name)?advice.modelNotes[name]:'实时抓取模型，建议先用 10 份样卷试评核对识图与步骤分。';
      return '<li><b>'+enc(modelLabel(engine,name))+'<br>'+enc(levels)+'</b><span>'+enc(note)+'</span></li>';
    });
    return '<small>'+(updated?'更新于 '+fmt(updated):'内置目录')+' · '+rows.length+' 个模型</small><ul class="model-list">'+rows.join('')+'</ul>';
  }
  function allModels(){
    return services().filter(k=>env.models[k]).map(k=>'<h3>'+names[k]+'</h3>'+modelsList(k)).join('');
  }
  function modelHelp(c,inDialog=false){
    const {engine,model,effort}=c;
    const has=env.models[engine]?.includes(advice.recommended);
    const first=has&&model===advice.recommended&&effort==='high'&&!d()?.pilot?.passed;
    const hint=!engine?'选一个已登录的服务，模型和强度会自动填好。':
      !model?'可先用 DeepSeek V4.1 Flash 试评。':
      first?'先试评，核对原文和分项分数。':
      !env.models[engine]?.includes(model)?'历史配置已保留，请核对当前账号能否使用。':
      advice.efforts(engine,model,env.modelCatalog).length===1?'此模型只有一档。请先测试识图。':
      !effort?'先选常用档，长推导可以试最深入。':
      effort==='high'?'漏看步骤时可试更高档位。':
      effort==='xhigh'?'这一档会多想一会儿，请留意试评用时。':
      '这一档可能更慢。建议每次只看 1 份。';
    const link=inDialog?`<details><summary>${I('circle-help')}模型怎么选</summary>${modelOptions(c,true)}</details>`:btn('modelHelp','模型怎么选','circle-help','small quiet');
    return `<div class="model-help"><small>${hint}</small>${link}</div>`;
  }
  function modelOptions(c,inDialog=false){
    const {engine,model,effort}=c;
    const has=env.models[engine]?.includes(advice.recommended);
    const preset=(val,label)=>btn((inDialog?'ref:recommend:':'recommend:')+val,label,'','small',busy()||model===advice.recommended&&effort===val);
    const items=env.models[engine]?modelsList(engine):allModels();
    const presets=advice.efforts(engine,advice.recommended,env.modelCatalog).map(k=>preset(k,advice.effortLabel(k))).join('');
    return `<div class="model-tips">
        <b>${has||!engine?'推荐从 DeepSeek V4.1 Flash 开始':'用同一组样卷比较模型'}</b>
        <p>先用常用档试评。证明题可试最深入档，再比较步骤分和用时。强度越高，可能耗时越长、消耗更多额度。</p>
        ${has?`<div class="actions">${presets}</div>`:''}
        ${items}<p>选好后点「测试识图」。可换模型或强度抽查。新设置用于正式批阅前请先试评。</p>
      </div>`;
  }
  function recommend(effort){
    if(!advice.efforts(C().engine,advice.recommended,env.modelCatalog).includes(effort)||!env.models[C().engine]?.includes(advice.recommended))return;
    pick('model',advice.recommended);pick('effort',effort);
  }
  function nextHint(x){
    if(x.pendingCount)return '有成绩还没核对。请先点「核对提交」，避免重复。';
    if(x.revision)return x.recalculating?'上次重算还没完成，请点「继续重算」。':'上次重评还没完成，请点「按新标准重评」。';
    if(x.lastRun?.stopped)return '已停止。请先点「核对提交」确认平台收到了哪些成绩。';
    if(x.issueCount)return '有答卷需要你确认。到「成绩与复核」查看原图。';
    if(x.total&&x.count===x.total)return '本题已批完。到「成绩与复核」看抽查结果。';
    if(x.checked)return '继续前先看这次还要批几份。';
    if(x.trials.length)return '先在「成绩与复核」看试评结果，再决定是否提交。';
    return '作文和多页题建议每次看 1 份。';
  }
  return {first,entry,choose,suggestions,markPreset,modelHelp,modelOptions,allModels,pickerOptions,pick,recommend,nextHint};
})();
if(typeof module!=='undefined')module.exports=walkthrough();
