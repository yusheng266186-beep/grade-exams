<p align="center">
  <img src="desktop/ui/assets/mark.svg" width="88" height="88" alt="自动阅卷羽笔标志">
</p>

<h1 align="center">自动阅卷 · grade-exams</h1>

<p align="center">
  <strong>让每一次给分，都有据可查。</strong><br>
  面向中高考与日常考试主观题的自动化阅卷工作台 · 独立双评 · 实测试评 · 分层盲查 · 教师终审
</p>

<p align="center">
  <a href="https://github.com/yusheng266186-beep/grade-exams/releases/latest"><img alt="Release v4.2.0" src="https://img.shields.io/badge/Release-v4.2.0-326891?style=flat-square"></a>
  <a href="docs/cli.md"><img alt="Core Engine Pure Node.js · 0 Deps" src="https://img.shields.io/badge/Core_Engine-Pure_Node.js_%C2%B7_0_Deps-31765B?style=flat-square"></a>
  <a href="#下载安装"><img alt="Platform macOS | Windows | Android" src="https://img.shields.io/badge/Platform-macOS_%7C_Windows_%7C_Android-536580?style=flat-square"></a>
  <a href="https://github.com/yusheng266186-beep/grade-exams/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/yusheng266186-beep/grade-exams/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/License-MIT-886137?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://github.com/yusheng266186-beep/grade-exams/releases/latest"><strong>下载 Mac / Windows / Android 版</strong></a> ·
  <a href="#一分钟离线体验">离线体验</a> · <a href="#界面全景">界面预览</a> ·
  <a href="#一份答卷如何得到最终成绩">给分规则</a> · <a href="#系统架构与模块全景">架构</a> ·
  <a href="docs/guide.md">图解指南</a> · <a href="docs/cli.md">CLI 手册</a>
</p>

**先用 8 份合成答卷离线体验，无需账号。** 真实试评会把原图发给所选评分服务，须先取得学校授权。试评不交分，正式提交范围由教师确认。

![我的阅卷任务，可按考试筛选题块、查看已阅进度并继续批阅](docs/images/online-tasks.png)

*截图使用合成示例数据，部分画面来自早期版本。*

## 下载安装

| 系统 | 在最新发布页选择 | 安装方式 |
| --- | --- | --- |
| macOS 13+ · Apple Silicon | [macOS arm64 · .dmg](https://github.com/yusheng266186-beep/grade-exams/releases/latest) | 打开磁盘映像，将「自动阅卷」拖到「应用程序」 |
| Windows 10 / 11 · x64 | [Windows x64 · Setup.exe](https://github.com/yusheng266186-beep/grade-exams/releases/latest) | 运行安装向导，从开始菜单或桌面打开 |
| Android 9+ · ARM64 | [Android arm64 · .apk](https://github.com/yusheng266186-beep/grade-exams/releases/latest) | 下载单 APK 直接安装，完全独立运行（内置 Node.js 24 与 CodeBuddy CLI） |

三端均为单安装包独立运行，无需预装 Node、Python 或依赖其他设备。线上阅卷需联网登录智慧教育云，并在「账号与设置」登录评分服务（桌面端内置豆包 CLI 与 CodeBuddy CLI，Android 端内置纯 JS 版 CodeBuddy CLI）。v4.2.0 的构建配置锁定以下组件。

| Electron | Node.js | Doubao CLI | CodeBuddy CLI |
| --- | --- | --- | --- |
| `45.8.2` | `24.22.3` | `2.40.2` | `2.191.3` |

<details>
<summary>安装前核对 SHA-256</summary>

在下载目录运行对应命令，逐位对照同一版本发布页的 SHA-256。以下以 v4.2.0 为例。

```sh
# macOS
shasum -a 256 "grade-exams-v4.2.0-macos-arm64.dmg"
```

```powershell
# Windows PowerShell
Get-FileHash -Algorithm SHA256 -LiteralPath ".\grade-exams-v4.2.0-windows-x64-setup.exe"
```

```sh
# Android APK
shasum -a 256 "grade-exams-v4.2.0-android-arm64.apk"
```

</details>

> [!WARNING]
> macOS 默认使用本地签名，未经 Apple 公证。自行构建时可用 `JW_MAC_SIGN_IDENTITY` 指定签名身份。Windows 安装包未做发布者签名。请核实下载来源，摘要不符时停止安装。

### 一分钟离线体验

打开「**作业夹 → 体验样卷**」。从 8 份合成答卷里选一份，点「逐份看原图」，先按自己的尺度打分，再按空格显示评分。用左右键换卷，看看两次评分在哪一步出现分歧。体验使用预设评审结果，不连接评分服务，不上传成绩。想了解真实题目的识图效果和耗时，请用下面的试评流程。

### 首次正式阅卷

1. **选对任务。** 登录智慧教育云，在「我的阅卷」找到考试，核对教师档案。登录豆包或 CodeBuddy，二选一。
2. **关联题块。** 点「试卷与答案」，左侧放原题、右侧放答案。进入平台普通单份批阅页，关联题目并核对满分。
3. **定好尺度。** 沿用答案标准、请模型拟定或手工编辑。确认分项合计、整分或半分步长、等价解法和连带错给分口径。
4. **先试评。** 获得授权后，在「批阅工作台」选 10–20 份真实答卷，默认 10 份。余卷不足时只评剩余卷。试评不提交成绩。
5. **看卷再开评。** 在「成绩与复核 → 试评」核对原图、分差与耗时。通过后确认「提交一批」或「连续阅卷」。已阅 20 份、想再批 6 份，就把累计目标填为 26。
6. **查回并复核。** 核对平台入账，查看抽查报告。先看有争议的原图，再决定是否改分。中断后有待核记录时，先点「核对提交」。

## 为什么选择自动阅卷

| 阶段 | 定下给分尺度 | 核实每次给分 |
| --- | --- | --- |
| **开评前** | **教师定标** · 从原题、答案和已阅样卷明确每一步的得分证据 | **实测试评** · 用同一组原卷比较配置，看到分歧和时间余量 |
| **开评后** | **独立双评** · 同一细则分开读图，逐项检查，总分相同也能发现分歧 | **教师终审** · 先盲看原图，再查历次评分和平台入账结果 |

### 五个值得核对的细节

**1 · 两路评分各自看过原卷吗？** A、B 使用隔离上下文，B 路逆序读卷。程序核验每页原图的读取记录，逐项比对两路结果。总分或分项差异触发第三路 C 独立仲裁，高分大题适用单独门槛。

**2 · 这组配置能在本题上跑稳吗？** 首次开评要有 24 小时内的匹配试评报告。任何一批超时、批次耗时 P95 超过预算的 80%、两评总分差超过本题加评门槛的卷占比超过 30% 或三评占比超过 50%，都要先调整复试。未评完、待定分、请求失败或进度冲突也会拦截开评。

**3 · 断网前那一份交上去了吗？** 每路评分通过校验就单独保存，评分缓存与领卷租约分离。提交前先在本机记为待核。即使响应丢失，也能从平台已阅清单逐份查回。

**4 · 第二天从哪里开始看？** 在「成绩与复核」先按三级预警筛选，再按分数段或具体分值缩小范围。逐份盲看后展开「历次评分」，沿着分项、评语和原图核实争议，选择对应改分方式。

**5 · 换人或换电脑后能接着批吗？** 每位教师有独立的 `persist:` 登录分区。跨系统导入 `.autograde.zip` 后先核对身份和进度。例如已阅 75 份中有 45 份外部手批、30 份本机双评，原试评有效、配置匹配且查回一致时，从第 76 份接续。外部手批卷仍在平台处理。

### AI 阅卷大脑（原生 CLI · ACP v1 + 29 项内置 MCP 工具）· ⌘K / Ctrl+K

v4.0.0 将原单回合助手升级为直接驱动原生 CodeBuddy CLI / 豆包 CLI 持久多轮会话的 **AI 阅卷大脑**（三端同源）：

- **按题接续对话**　每题及未选作业的对话分别保留最近 60 条消息。切换模型、账号或重连后，自动带入最近 10 轮摘要、仍可用的附件路径与实时进度。
- **直接聊天交题与定标**　可粘贴截图、拍照或上传 PNG、JPG、WebP、PDF、DOCX、TXT、MD。点击答卷原图下方的「问助手」可带入原图和评语。
- **全功能自主调控**：支持自然语言调整模型、思考档位、并发、每批份数、双评合分与回评规则；可发起并发探测给出当前题目的推荐参数；可直接调取指定答卷原图核查字迹、对比同组均分、发起试评、正式批阅、分层抽查、重评与人工定分；
- **核对与交接**　支持平台对账、分项和分差统计、复核标记、查日志与系统导出。云端提交与改分默认需要确认。批量定分合并为一张确认卡，开启「全自动执行」可跳过确认。两种模式都逐份提交并查回。

### Android 手机端深度体验

- 单进程 Kotlin 壳内嵌 ARM64 Bionic Node 24（16 KB 页大小对齐）与纯 JS 版 CodeBuddy CLI，全量打包中文字体、KaTeX、PDFium WASM，装完单 APK 独立运行；
- 专为竖屏单手操作优化：双击局部放大 2.2x 与双指无级缩放看卷、一键折叠评语抽屉、触控快捷分值胶囊与步长微调器、宽表格转答卷卡片流、暗屏省电防误触遮罩及切后台批后安全暂停（`pauseAfterBatch`）。

## 界面全景

| ① 整理原题与参考答案 | ② 比较试评分差与用时 |
| --- | --- |
| [![试卷与答案，左右对照教师材料](docs/images/materials.png)](docs/images/materials.png) | [![试评结果与各次评分](docs/images/trial-results.png)](docs/images/trial-results.png) |
| **③ 确认批量、并发与停批目标** | **④ 先读原卷，再显示评分** |
| [![批阅工作台](docs/images/workbench.png)](docs/images/workbench.png) | [![逐份盲查原图](docs/images/blind-review.png)](docs/images/blind-review.png) |

<details>
<summary>展开查看选页读图、合分试算、抽查设置和助手权限</summary>

| 指定答卷与页码 | 试算给分规则 |
| --- | --- |
| ![助手选择原卷与评分](docs/images/assistant-reader.png) | ![按权重和步长试算](docs/images/rules.png) |
| **独立设置抽查规则** | **按环节查找助手操作** |
| ![抽查比例与规则](docs/images/audit-rules.png) | ![助手操作清单](docs/images/assistant-actions.png) |

</details>

## 一份答卷如何得到最终成绩

以下为默认 `balanced` 规则。记 A、B 两次总分之差的绝对值为 **d**。表中取高、取平均都以没有触发分项加评为前提。

| 判断 | 常规题 · 满分 < 40 | 高分大题 · 满分 ≥ 40 |
| --- | --- | --- |
| 取较高分 | d ≤ 1 | d ≤ 2 |
| 取平均，按允许步长向上取分 | 1 < d ≤ 2 | 2 < d ≤ 5 |
| 必须加评 C | d > 2 | d > 5 |
| 分项哨兵触发条件 | 任一项分差 ≥ 2 | 任一项分差 ≥ `max(2, ceil(该项满分 × 20%))` |
| 哨兵处理 | 默认加评，也可标为必查 | 同左，门槛逐项计算 |
| 三评合分 | 取最接近的一对，默认求平均 | 同左，三个不同分数等距时交教师 |

**以 60 分作文为例**，按整分给分。A 给 48 分，B 给 50 分，默认取 50 分。若 B 给 51 分，平均 49.5 分，向上取 50 分。若 B 给 54 分，就要加评。即便总分相同，只要满分 20 分的分项相差 4 分，默认也会加评。

三评按分数排序后若为 46、49、52，左右两对同样接近，暂停并请教师核实。教师也可在工作台试算取高、取低、平均或按高低分加权，按整分或半分向上、向下或四舍五入。

> [!NOTE]
> 正式批阅已停用单评。历史单评仍可在「历次评分」查看，仍有单评正式成绩时先选双评规则，再「按新标准重评」。已按旧门槛核对过正式成绩的题目保留旧规则，避免同一题半程改变尺度。

### 哪些卷进入抽查

1. **必查卷**取零分卷、三评卷、正评分项差达到门槛的卷的并集。命中多条只计一次。
2. **普通卷数 = 已阅卷数 − 必查卷数**。普通卷抽样目标为 `普通卷数 × 抽查比例`，默认 25%，可设 1%–100%。按 5 个分数段分层随机抽取，每个含普通卷的段至少抽 1 份。
3. **实查数 = 必查卷数 + 各段普通卷实抽数之和**。例如已阅 100 份，必查 20 份，普通卷抽样目标为 80 × 25% = 20 份。分层保底可能提高实抽数。

整题完成后自动抽查，也可在停批点或任意已有成绩的阶段抽查。**抽查不自动改分，也不替换正批确认记录。** 报告记录抽查所用的服务、模型、思考强度、CLI ID 和服务路由。

- 同一批已阅卷、设置不变时，从未完成的卷继续。只调高或调低比例时，旧报告存档，沿用已完成的抽查，仅补查新增卷。调低比例后，保留的份数可能高于新目标。
- 换服务、模型、强度、细则或抽查给分规则时，旧报告存档，新抽中的答卷重新盲评。老师已定分的卷留在抽查表中，不再送评。
- 即使已有半程抽查，也可以用新配置试评。试评通过、老师确认范围后续批剩余卷。原批次保留各自的模型、细则版本和评分记录。

### 晨间复核与改分

按 **必须核实 → 优先看图 → 模型提醒** 的顺序查看。原分和抽查分只有一边为零时，务必核对原图。左右键翻卷，空格显隐评分。「已看过」只记录本机复核进度。

| 教师要解决的问题 | 选择的路径 | 依据与限制 |
| --- | --- | --- |
| 只改合分或取整方法 | **重算成绩** | 跨批次复用完整的双评、三评原分，预览差异，不领新卷、不发图 |
| 分项标准改变 | **按新标准重评** | 已抽查也可重评。按新标准重新发送需要重评的原卷，对照差异后确认 |
| 一份卷存在争议 | **教师单卷核定** | 半程、换模型或微调细则后也可操作。核对本机正式记录、原图和平台成绩，输入确认短语，查回后更新 |

重评、重算自动跳过老师已定分的答卷，完成查回后归档旧抽查。存在待核提交、待查回改分或中断的重评、重算时，先查回或继续原操作。只读复查副本不能直接提交或改分。

## 系统架构与模块全景

### 端到端质量控制流程

```mermaid
flowchart TD
    Start["核对教师、题块与评分细则"] --> Pilot["真实试评 10–20 份 / 不提交"]
    Pilot --> Gate{"报告有效、配置匹配且通过门槛？"}
    Gate -->|"否"| Tune["看原卷、修订细则或配置"]
    Tune --> Pilot
    Gate -->|"是"| Confirm["教师确认正式提交范围"]
    Confirm --> Fetch["正式领卷 / 校验原图与身份"]
    Fetch --> A["A 路独立读图"]
    Fetch --> B["B 路隔离上下文 / 逆序读图"]
    A --> Delta{"总分差或分项规则要求加评？"}
    B --> Delta
    Delta -->|"是"| C["C 路独立仲裁"]
    Delta -->|"否"| Merge["按规则合分与取整"]
    C --> Pair{"最近分数对能否确定？"}
    Pair -->|"能"| Merge
    Pair -->|"三个不同分数等距"| Hold["暂停 / 交教师核实"]
    Merge --> Pending["本机记录待核批次"]
    Pending --> Submit["向平台提交"]
    Submit --> Verify{"查回已阅清单并逐份核对"}
    Verify -->|"不明或不符"| Stop["保留待核状态 / 停止推进"]
    Stop -->|"重新查回"| Verify
    Verify -->|"一致"| Progress["推进进度"]
    Progress -->|"范围内还有余卷"| Fetch
    Progress -->|"结卷或选定停批抽查"| Audit["必查卷并集 + 普通卷分层盲查"]
    Audit --> Review["教师看原图与历次评分 / 决定是否改分"]
```

### 系统分层架构

```mermaid
flowchart TB
    subgraph Desktop["桌面应用 / Electron"]
        UI["工作台与阅卷助手"] --> Main["主进程 / 作业与权限校验"]
        Control["可选本机业务控台 / --agent-bridge"] --> Main
        Main --> Embedded["内嵌智慧教育云 / 教师独立分区"]
        Main --> Worker["独立 Node.js 子进程"]
    end
    subgraph Terminal["命令行 / Node.js"]
        Cmd["commander.cjs / 调度入口"] --> Grade["grade.cjs / 阅卷入口"]
        Grade --> CDP["Chromium CDP 专窗"]
    end
    Embedded --> Platform["engine/platform.cjs / 平台访问"]
    CDP --> Platform
    Worker --> Core["engine / 试评、双评、查回、抽查"]
    Grade --> Core
    Core --> Platform
    Core --> Local["engine/local-source.cjs / 本地扫描图"]
    Core --> Records["作业记录 / 单路缓存 / 待核台账"]
    Core <--> Exchange["engine/bridge.cjs / 评分交换协议"]
    Exchange <--> Orchestrator["orchestrator / 调度、读图审计与回执校验"]
    Orchestrator --> Provider["单主引擎 / Doubao CLI 或 CodeBuddy CLI"]
```

桌面内嵌平台无需开放浏览器远程调试端口。命令行在线模式通过独立 Chromium 专窗接入。图中 `--agent-bridge` 接受本机业务请求，`engine/bridge.cjs` 交换评分任务和回执，两者承担不同职责。

| 位置 | 从这里读起 |
| --- | --- |
| [根目录](./) | `commander.cjs` 组织任务，`grade.cjs` 提供阅卷入口 |
| [engine/](engine/) | 15 个模块，负责领卷、评分决策、提交和复核 |
| [orchestrator/](orchestrator/) | 12 个模块，负责模型执行、调度和可观测性 |
| [desktop/](desktop/) | 19 个运行模块，另有界面、构建工具与桌面测试 |
| [test/](test/) · [desktop/test/](desktop/test/) | 核心测试、模拟平台、桌面业务与界面验证 |
| [docs/](docs/) · [examples/](examples/) | 操作手册、界面截图与评分细则模板 |

<details>
<summary>完整模块地图 · 46 个运行模块，另列 16 个前端脚本与构建工具</summary>

**engine/ · 15 个模块**

| 模块 | 职责 |
| --- | --- |
| `browser.cjs` · `platform.cjs` · `local-source.cjs` | 发现浏览器并启动专窗、平台读写、本地扫描图输入 |
| `policy.cjs` · `pilot.cjs` | 校验细则与教师确认，管理试评、推荐和开评门槛 |
| `grading.cjs` · `scoring.js` · `review.js` | 分片与独立评阅、合分和分差规则、复核预警 |
| `timing.cjs` · `eval-cache.cjs` | 计算租约预算，保存和匹配单路结果 |
| `runner.cjs` · `records.cjs` | 推进正式批次，维护本机台账与查回状态 |
| `bridge.cjs` | 交换请求、结果和结构化失败回执 |
| `audit.cjs` · `post-actions.cjs` | 分层抽查、报告、回评与教师裁定 |

**orchestrator/ · 12 个模块**

| 模块 | 职责 |
| --- | --- |
| `config.cjs` · `cli-context.cjs` | 参数、模型映射、CLI 发现与运行上下文 |
| `model-presets.js` · `model-catalog.cjs` | 双 CLI 内置目录、只读查询、档位过滤和分站点缓存 |
| `synthetic.cjs` · `diagnostics.cjs` | 生成合成图，预检识图能力和并发 |
| `session.cjs` · `cli-runner.cjs` | 派发任务、管理截止时间、并发、对冲和退避 |
| `prompt-and-validate.cjs` · `diagnostic-logs.cjs` | 生成提示词、验证结构化结果、保存诊断日志 |
| `usage.cjs` · `usage-ledger.cjs` | 解析服务用量，独立记账 |

**desktop/ · 19 个运行模块**

| 模块 | 职责 |
| --- | --- |
| `main.cjs` · `preload.cjs` · `worker.cjs` | 桌面生命周期、界面调用边界、独立阅卷进程 |
| `workspace.cjs` · `archive.cjs` · `demo.cjs` | 作业与台账、跨设备归档、离线样卷 |
| `cloud.cjs` · `cloud-navigation.cjs` · `task-progress.cjs` | 内嵌平台、页面导航、任务进度 |
| `cloud-profiles.cjs` · `cloud-account.cjs` · `cloud-fill.cjs` | 教师档案、平台凭据与登录填表 |
| `auth.cjs` · `codebuddy-login.cjs` · `codebuddy-accounts.cjs` | 服务授权、扫码登录、加密账号管理 |
| `reference.cjs` · `rubric-agent.cjs` | 读取教师材料，拟定和检查细则 |
| `assistant.cjs` · `agent-bridge.cjs` | 阅卷助手与受控本机业务控台 |

**desktop/ui/ · 16 个前端脚本**

- 工作台与导航由 `app.js`、`navigation.js`、`portal.js`、`accounts.js`、`peer-stats.js` 负责。
- 材料、给分与建议由 `materials.js`、`rules.js`、`advice.js` 负责。
- 助手入口、指令、操作清单和读图对应 `assistant.js`、`assistant-core.js`、`assistant-library.js`、`assistant-reader.js`。
- 引导、控件、提示与动效对应 `guide.js`、`controls.js`、`messages.js`、`motion.js`。

**desktop/build/** 由 `prepare.cjs` 准备锁定组件，`assets.cjs` 生成资源，`handbook.cjs` 生成手册，`pack.cjs` 组织打包。平台资源包括 `setup.nsi`、`doubao-mac.plist` 和 `tile.svg`。

</details>

## 核心工程设计

### 优先级调度与限时租约

在线领卷后，平台只在有限时间内保留这批答卷。程序按实际领到的份数计算预算。即使计划每批领多份，最后只剩一份也用单份时限。

| 正批场景 | 平台租约 | 评分预算上限 | 提交时间检查点 |
| --- | ---: | ---: | ---: |
| 单份，含尾批 | 360 s | 345 s | 350 s |
| 批量 2–30 份 | 180 s | 165 s | 170 s |

评分预算已预留 **15 秒**给提交，还要扣除取图等耗时。试评按同样的时间预算记录风险，即使超时后在本机完成样卷，也不会放宽正式时限。

| 调度顺序 | 何时执行 |
| --- | --- |
| 0 · 仲裁 C | 已出现分歧，优先完成缺少的第三评 |
| 1 · 主路 A / B | 分配隔离会话，默认并发 4、每批 2 份、每次读 1 份 |
| 2 · 慢路对冲 | 有空闲槽位才额外启动一次请求，多页最早 75 秒，限流退避期禁发 |

<details>
<summary>并发、试评复用和超时恢复的具体条件</summary>

- **并发按评分会话计。** 两份答卷各自双评会占 4 路。短答案可试每次看 2 份。只有相应配置实测通过后，才考虑并发 8、每次 3 份、每批 12 份。该配置下尾批 7 份可均分为 `2 + 2 + 2 + 1`。
- **比较同一组卷。** 同题、同账号且进度未变时，24 小时内优先复用原样卷。中断后可续用完整批次。配置变化要独立复试。比较先看分歧，再看吞吐量，推荐参数须经实测。
- **正式开评重新领卷。** 本轮正式提交已核对、进度已推进时，可按原配置或仅减少每批份数续批。超过试评批量，或改变服务、模型、思考强度、并发、分片、试评总数、细则或给分规则，须重新试评。
- **明确未提交才重试。** 桌面连续阅卷首次评分超时，等 3 秒、核对进度后再试。同一进度第二次超时，每批上限减半并向上取整，最低 1 份。第三次暂停。核对成功一批后清零。
- **抽查和细则回评另计时。** A、B 各 280 秒，C 为 180 秒，不发慢路对冲。中断保留成功分片，可继续评剩余卷。

</details>

### 评分缓存与提交一致性

> [!IMPORTANT]
> **评分可以重试，成绩提交必须先查回。** 收不到回执时，先查平台已阅清单。超时本身不能证明平台没有收到成绩。

正式评分 A、B、C 每路独立校验，成功即原子写入 `<scope>-eval-cache.json`。重新领卷时平台可能发来不同答卷，不能凭卷序复用。试评、正批和抽查各自独立。

<details>
<summary>展开查看缓存匹配条件与断点恢复</summary>

单路缓存通过 8 维指纹匹配。核对时要看全部页面、评分策略 `policy.id`、执行引擎与服务站点、模型、思考档位、提示词版本和评分角色。单路结果不依赖旧租约。若 A 已完成而 B 超时，条件匹配时只需补齐缺少的评分。

1. **先落盘待核**，保留待提交批次和拟交成绩。
2. **提交**，向平台发出已获授权的写入请求。
3. **查回**，读取平台已阅记录并逐份对照。断线时保留待核状态。
4. **推进**，仅在结果一致后更新进度。确认平台未收到且提交已满 3 分钟，才按提示处理未提交记录。

</details>

### 两个 CLI，一次只选一个主引擎

豆包通过 `Read` 读取原图，CodeBuddy 使用 `ViewImage`。调度层从流式事件核实路径归属和逐页读取，再检查结构化回执。两路独立评分使用同一套已确认配置。成功读图仍可能看错字迹。

- **选模型**　豆包内置 20 款，CodeBuddy 内置 17 款，另兼容旧作业的 GLM 5.4 和 GLM 5.3 FlashX。过滤自动路由和明确不支持图片的模型。按模型提供 `high`、`xhigh`、`max` 中支持的档位，优先选 `high`。
- **刷新模型**　在工作台「评分服务」或「账号与设置 → 查看可选模型与思考强度」刷新，或运行 `node commander.cjs --mode list-models --engine auto`。只读查询不发题目、不扣费。登录或切换账号后桌面端自动更新，失败时保留本站缓存或内置目录。刷新不改作业配置。
- **用量账本** `cli-usage.json` 分开统计实际启动、调用和已返回积分，含探测、重试和未获胜的对冲。积分缺失标为「未返回」。独立 CLI 的账本位于作业的 `records/`，桌面账本单独保存。
- **CodeBuddy 多 API Key** 由系统加密保存在 `codebuddy-accounts.bin`。HTTP 401 鉴权失败快速熔断，短时限流先退避。自定义 HTTPS 网关会收到发给模型的材料，使用前确认接收方。
- **同站点自动换号默认关闭。** 主动开启后，须先核对身份、题目、进度和已阅成绩，确认没有待查回提交，每轮每个账号最多用一次。换站点、网关或主引擎后须复试。

### 教师身份、同组监控与跨机迁移

登录分区隔离会话和填表凭据。切换档案前先结束批阅，同一档案内登录人变化也会拦截身份不符的提交。「阅卷助手 → 同组进度与均分」仅查看平台授权的汇总信息，不代领、代交或改分。对外只分享获准的脱敏汇总，导出后检查并移除姓名、账号等可识别个人的信息。

在「题目与进度」或「成绩与复核」导出备份包，在新机「我的阅卷」导入。详见[跨电脑备份与接续](desktop/README.md#跨电脑备份与接续)。

| `.autograde.zip` 边界 | 处理方式 |
| --- | --- |
| 容量和数量 | 总量上限 512 MiB，单项 64 MiB，最多 10,000 项，压缩比上限 300× |
| 完整性 | 用 SHA-256 校验内容。只导入可信来源的包 |
| 迁移内容 | 本题成绩、已保存原图、回评、抽查与校准资料。不含账号、日志或未提交评分缓存 |
| 重复与冲突 | 相同作业提示重复。冲突生成只读副本，确认切换唯一可写主本后，原主本转为只读，记录不合并 |
| 保密性 | 包未加密。自检只扫描文本和文件名，图片须人工检查 |

## 命令行、受控本机控台与 AI Agent

根包版本保留 `3.0.0`，核心使用纯 Node.js ≥ 20，零外部 npm 依赖。当前源码与三端 v4.2.0 共享持续演进的引擎。[旧版 Windows 便携包](https://github.com/yusheng266186-beep/grade-exams/releases/tag/v3.0.0) 保留当时的功能。

以下命令用于在线模式。先打开专窗并登录原题，再生成作业模板。按[示例](examples/job.example.json)编辑后执行第三行校验，三步均不提交成绩。

```sh
node commander.cjs --mode browser
node grade.cjs "../jobs/q18" --prepare --model "DeepSeek V4.1 Flash" --effort high
node grade.cjs "../jobs/q18" --validate
```

- **命令行**　按[试评与推荐](docs/cli.md#试评与推荐)运行 `trial` 和 `recommend`，获授权后选 `once` 或 `full`。`verify` 用于查回，`audit-all` 用于分层抽查。
- **本机控台**　默认关闭。启动桌面时显式传入 `--agent-bridge=<socketPath>`。使用私有目录下的 Unix 套接字或 Windows 本机命名管道，逐行收发 JSON。[控台协议与示例](desktop/README.md#本机控台)
- **Agent 接手**　先读 [SKILL.md](SKILL.md)，核实图片授权、模型、细则和范围。无 CLI 时可由具备识图能力的独立会话处理交换包。仍须执行试评、提交核对和教师终审。

> [!WARNING]
> 只允许可信的本机程序连接控台。它能读取原卷、修改作业并发起正式提交。业务调用仍受试评和确认校验约束。登录与凭据管理留在桌面端。

## 从 v3.0.0 到 v4.2.0

<details>
<summary>展开版本编年史 · 从命令行盲查到多教师跨机接续</summary>

| 版本 | 这一版解决的问题 |
| --- | --- |
| [v3.0.0](https://github.com/yusheng266186-beep/grade-exams/releases/tag/v3.0.0) | 纯 Node.js 命令行串联在线与本地卷源、独立双评、分层盲查和人工核定 |
| [v3.1.0](https://github.com/yusheng266186-beep/grade-exams/commit/408a1c35fd32519f40e018a8a4ffc83fcd793f3b) | 提供 Mac、Windows 桌面安装包，内嵌智慧教育云，保留 CLI 手册 |
| [v3.2.0](https://github.com/yusheng266186-beep/grade-exams/commit/8a338b111ce9a3818283deb3124648401e4f758a) | 接收教师材料，引导核对评分细则，整合平台工作区 |
| [v3.2.1](https://github.com/yusheng266186-beep/grade-exams/commit/4c80f286ef0242014d621604f04a5004f6980478) | 对齐工作台卡片，补充模型选择建议和并发实时估算 |
| [v3.2.2](https://github.com/yusheng266186-beep/grade-exams/commit/555fd49cf0765b9a5e021ec94395e047d3be76d1) | 恢复有效平台会话，可选择加密保存并填入登录信息 |
| [v3.2.3](https://github.com/yusheng266186-beep/grade-exams/commit/27eddedd8a32d52f44798e50c367fd47cf637460) | 支持 CodeBuddy 扫码登录，衔接平台页面，显示实时批阅进度 |
| [v3.2.4](https://github.com/yusheng266186-beep/grade-exams/commit/c2e3f30ad4cfd60d6031b1d1cda0af598894e84c) | 引入宋体排版和长文本专注编辑 |
| [v3.2.5](https://github.com/yusheng266186-beep/grade-exams/commit/facaa0deb45c290f071d7c21fea7cc114a36b645) | 窗口化批阅、超时恢复、停批点抽查，保留评语并改进原图手势 |
| [v3.2.6](https://github.com/yusheng266186-beep/grade-exams/commit/2c43a9b7f3cac51a7cafbc10a7a99edc7549d327) | 统一桌面导航，开放教师给分规则，简化限时批阅 |
| [v3.2.7](https://github.com/yusheng266186-beep/grade-exams/commit/687b53014453d0749ef644730dbe5f6a828fa5cc) | 分离抽查设置，简化批阅流程和界面交互 |
| [v3.2.8](https://github.com/yusheng266186-beep/grade-exams/commit/cc6866a6550648f4dca8fe2749d6f60e551ace4b) | 加入阅卷助手，首次开评须通过可续跑的实测试评 |
| [v3.2.9](https://github.com/yusheng266186-beep/grade-exams/commit/2103da77672ad2afcafcc4cd83201b1e3706b7db) | 在对话中选择原卷、核对细则草稿，扩展桌面操作入口 |
| v3.5.0 | 多教师分区、跨机迁移、高分题自适应双评、单路恢复、晨间复核、用量账本、同组监控与本机控台 |
| v3.5.1 | 支持老师定分后调高比例补查，新增双 CLI 模型目录、免扣费刷新与按模型校验思考强度 |
| v3.5.2 | 支持跨服务抽查、新配置试评后续批、异构批次重算和抽查后重评。老师定分自动保留 |
| [v4.0.0](https://github.com/yusheng266186-beep/grade-exams/releases/tag/v4.0.0) | 三端同源架构新增 Android ARM64 独立版（内嵌 Node 24 与纯 JS CodeBuddy CLI + 手机单手看卷/定分/暗屏防误触优化），推出原生 CLI ACP v1 + 18 项 MCP 工具驱动的 AI 阅卷大脑，并补齐 Windows 运行库 |
| [v4.1.0](https://github.com/yusheng266186-beep/grade-exams/releases/tag/v4.1.0) | Android 端修复智慧教育云桌面 UA 识别、双后端本地加密存储（KeyStore 自愈 + 沙盒密钥降级）、全套自适应应用图标与全面屏 Edge-to-Edge 沉浸式适配；AI 阅卷大脑解锁 29 项全工作流 MCP 工具、多模态双轨识图、持久化上下文续接、剪贴板粘贴截图与完整 Markdown 渲染 |
| **v4.2.0** | 根治 Android 端智慧教育云场次识别与后台评阅链路（双模式桌面视口缩放、中文 URL 归一化、SPA 加载解锁、多标签后台扫描、隐藏非零保活、单行全屏云壳与题块一键关联浮条）；全面重构手机端 5 个主页面与全部弹窗排版并补齐 360px/390px/412px 全场景几何回归守护 |

</details>

## 数据、隐私与使用边界

- **发送前**确认学校允许所选服务处理原图、题目和答案。使用本地扫描图可以免登录平台，调用在线模型仍会向服务方发送材料。
- **使用中**只在受控设备上保存答卷、台账、日志和导出文件。分区用于隔离平台会话，共用系统账号时仍要保护本机文件。请勿把真实材料、凭据或成绩提交到 Git、Issue 或公开对话。
- **阅卷后**核对平台成绩。双评一致、试评通过或同组均分接近都不能证明给分正确，最终判断由教师负责。

## 本地开发、测试矩阵与源码复现

| 验证入口 | v4.2.0 覆盖范围 |
| --- | --- |
| `npm test` | 根目录 26 组套件，覆盖阅卷、跨服务抽查、混合批次续批和定分保护、双 CLI 查询、合分与恢复逻辑 |
| `npm test --prefix desktop` | 11 个测试文件，覆盖共享控制器、原生 CLI 大脑与 MCP 工具、Android 宿主桥与云链路、全页面手机端 360px/390px/412px 几何排版回归、模型刷新、材料、试评、模拟提交、分区与归档 |
| [CI](.github/workflows/ci.yml) | Ubuntu、macOS、Windows × Node.js 20 / 24。两档运行语法检查和根测试，24 另跑桌面套件 |

在仓库根目录用 Node.js 24（与桌面端内置版本一致）执行。安装依赖需要网络，离线测试使用合成答卷和模拟平台，无需真实账号。

```sh
npm test
npm ci --prefix desktop --ignore-scripts
npm test --prefix desktop
```

构建安装包使用 Apple Silicon Mac、Xcode 命令行工具和 Node.js 24。在 `desktop/` 完整执行 `npm ci`、`npm test`、`npm run build`。首次构建需下载锁定组件。详见[从源码复现](desktop/README.md#从源码复现)。

## 专题文档索引

| 使用场景 | 文档 |
| --- | --- |
| 第一次阅卷、换机、核对提交 | [图解指南](docs/guide.md) · [桌面操作手册](desktop/README.md) · [自动化验证](desktop/README.md#自动化验证) |
| 让助手读图、拟细则 | [操作与权限清单](docs/assistant.md) · [评分细则示例](examples/job.example.json) |
| 接入命令行或 Agent | [CLI 手册](docs/cli.md) · [Agent 操作规程](SKILL.md) · [本机控台](desktop/README.md#本机控台) |

## 开源协议与致谢

源代码采用 [MIT 许可](LICENSE)。感谢 Electron、Node.js、思源宋体、Lucide 和 xterm 等开源项目。校徽、字体、图标与随附的第三方组件按各自授权使用。
