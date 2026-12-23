# grade-exams 命令行手册

[返回项目首页](../README.md) · [桌面端操作说明](../desktop/README.md)

根包版本保留 3.0.0，本文命令以当前源码为准。命令行与三端客户端共用持续更新的引擎。v4.1.0 支持 macOS、Windows 与 Android 独立运行、多教师隔离及 [.autograde.zip 跨端迁移](../desktop/README.md#跨电脑备份与接续)。导入后切回原教师、关联原题并核对提交。半程可逐卷核定本机正式成绩，外部手批卷在平台处理。

校准摘要和抽查记录中的图片路径以作业目录为基准，统一使用 `/`。CLI 目录请完整保留 `job.json`、`records/`、`calibration/` 和本地答卷目录 `papers/`。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](../package.json)
[![CI](https://github.com/yusheng266186-beep/grade-exams/actions/workflows/ci.yml/badge.svg)](https://github.com/yusheng266186-beep/grade-exams/actions/workflows/ci.yml)

> **零第三方依赖 · 纯 Node.js（无需 Python）· 严格单主引擎 · 真隔离双评 + 分项偏差哨兵 + 跨模型分层盲查**

`grade-exams` 是一套面向真实中高考主观大题批量阅卷场景的端到端自动化工作流与质控引擎。它既可以直接由教师/开发者通过命令行运行，也可以将整个目录（含 [`SKILL.md`](../SKILL.md)）直接交给 AI 编程/通用 Agent 接手执行，覆盖从 **静默浏览器登录 → 样卷尺度校准 → 一题多解细则定稿 → 并发压测试评 → 全速批量正批 → 必查卷全查与普通卷分层盲查 → 人工终审改分** 的完整闭环。

支持 **智慧教育云（`istudyway`）在线批阅** 与 **本地扫描图批阅** 双模式，内置 **Doubao CLI (`doubao`)** 与 **CodeBuddy CLI (`codebuddy`)** 适配器，同时支持无 CLI 环境下由任意具备识图能力的 AI Agent 派发独立子代理接手。

---

## 核心特性一览

- **纯 Node.js 零外部依赖**　`engine/` 的 15 个模块与 `orchestrator/` 的 12 个模块合计 27 个核心模块，使用 Node.js ≥ 20 标准库。旧版 Windows 便携包见 v3.0.0 发布页。
- **跨浏览器静默专窗（绝不抢占焦点）**：自动发现本机 Chromium 系浏览器（macOS: Edge / Chrome / Brave / Arc / Chromium；Windows: Edge / Chrome / Brave），以隔离配置启动 CDP 调试专窗；登录后全程后台静默交互，彻底消除反复弹窗打断桌面工作。
- **严格单主引擎 + 按题型模型/档位选型**：单次任务严守单一主力执行端，绝不混跑双 CLI 或擅自换模型/`Auto`；细则确认哈希与分片缓存同时绑定 `policy.id + model + effort`，杜绝跨模型串用；预置多款原生多模态模型映射，并按题型复杂度在 `high / xhigh / max` 间精准匹配。
- **高吞吐防风控并发调度**：
  - 默认并发 4，每批 2 份，每次读 1 份。正式运行以同组样卷的实测表现为准。
  - 无锁优先级并发池严格执行 **`三评 C (0) > 主路 A/B (1) > 慢路对冲 (2)`**，对冲仅使用空闲槽位且在 `710022004 / 429 / 6004` 限流退避期内禁发；
  - **尾数自动均分并发**：例如试评已通过的 8 路、每组 3 份配置，尾批剩 7 份时可分为 `[2+2+2+1]`，全并发同时收尾。
- **评分超时后如何恢复**　正批 A、B、C 每路通过校验后立即写入评分缓存。重领时先核对进度，只有全部页面、细则、引擎、模型、思考档位、提示词版本和评分角色匹配，才会复用单路结果。试评、正批和抽查相互独立。
- **抽查与细则回评**　抽查按并发数的一半向下取整（至少 1 组）乘以每组份数，最多 30 份。抽查和细则回评直接使用独立时限，A、B 主路各 280 秒，C 主路 180 秒。评分慢时不重复派发。遇到限流、断网或停止，已完成的分片保留，未完成的卷可续评。
- **诊断日志**　`records/commander_logs` 记录耗时、读图数、错误类型和对冲的尝试、实际启动、空闲槽不足、获胜次数。失败路另存脱敏截断片段。写入时清理超过 7 天的日志，每个作业最多保留 100 MB。
- **强质控与人工终审底线**：
  - 每次盲评均通过 `stream-json` 审计全部原图（含多页）经 `Read` / `ViewImage` 真实读取，并校验 `realpath` 归属当前交换包；
  - 提示词强制**逐符号防脑补核验** + 教师确认**跨问连带错给分口径**；
  - 满分低于 40 分时，除总分差 `> 2` 触发三评外，**分项偏差哨兵**拦截任意小分项差 `≥ 2`（即使总分相同）；`balanced` 模式对 `1 < |A-B| ≤ 2`（覆盖半分制 `1.5` 与整分制 `2`）取均值进位；三评等距（如 `2/3/4`）一律转人工；
  - 满分达到 40 分时（如 60 分大题），默认相差不超过 2 分取高分，超过 2 分且不超过 5 分取平均，超过 5 分加评。每个分项的分差门槛为该项满分的 20% 向上取整，最低 2 分。已按旧规则核对过正式成绩的题目沿用旧门槛。
  - 批后全查零分、三评和分项哨兵卷，另对普通卷分层随机抽查。原分和抽查分只要一边为零、另一边有分，就交老师核实。抽查只生成报告和待审原图，**绝不自动改分**。

---

## 系统架构与工作流

```mermaid
flowchart LR
    User["阅卷教师 / AI Agent"] --> Cmd["commander.cjs<br/>单主引擎总指挥"]
    Cmd --> Orch["orchestrator/*.cjs<br/>优先级并发池 · 限流退避 · 读图硬审计"]
    Orch <-->|"exchange 文件包<br/>request.json / result.json"| Grade["grade.cjs<br/>核心阅卷引擎"]
    Orch --> CLI["单主 CLI（二选一）<br/>doubao / codebuddy"]
    Grade --> Eng["engine/*.cjs + *.js<br/>双评三评 · 分项哨兵 · 缓存 · 回评"]
    Eng --> CDP["本机 Chromium CDP 专窗<br/>智慧教育云静默交互"]
    Eng --> Local["本地扫描图目录<br/>../papers/*.png|jpg"]
    Eng --> Report["台账 · 异常原图 · Markdown 报告"]
```

### 模块化目录结构

```text
grade-exams/
├── commander.cjs                     # 纯 Node 总指挥入口（10 种运行模式）
├── grade.cjs                         # 核心阅卷引擎入口（交互菜单与样卷校准）
├── SKILL.md                          # 面向 AI Agent 的端到端操作总控手册
├── README.md                         # 桌面版下载、使用与开发指南
├── desktop/                          # 桌面应用与构建脚本
├── docs/cli.md                       # 命令行操作手册
├── LICENSE                           # MIT 开源许可证
├── package.json                      # 项目元信息与测试脚本（0 dependencies）
├── examples/
│   └── job.example.json              # 脱敏评分细则模板（含一题多解与连带错口径）
├── engine/                           # 阅卷核心引擎（15 个独立模块）
│   ├── browser.cjs                   # 跨平台 Chromium 发现与 CDP 专窗启动
│   ├── platform.cjs                  # 智慧教育云协议（静默交互、1-30 批量、批量拉图、多页核验）
│   ├── local-source.cjs              # 本地扫描图输入适配器
│   ├── policy.cjs                    # job.json 校验、细则哈希（绑定模型/档位）与教师确认回执
│   ├── records.cjs                   # 台账读写、查回状态、步进与未入账核销
│   ├── bridge.cjs                    # exchange 双通道协议、结构化失败回执与 O(N) 会话去重
│   ├── grading.cjs                   # 尾数均分分片、A/B/C 盲评与分项偏差检测
│   ├── scoring.js                    # 合分规则、分差门槛与分值步长
│   ├── review.js                     # 复核预警与分数段
│   ├── timing.cjs                    # 单份与批量的限时预算
│   ├── eval-cache.cjs                # 单路评分持久化与重领核验
│   ├── audit.cjs                     # 必查卷与普通卷分层抽样、断点续评、跨模型回评与报告生成
│   ├── pilot.cjs                     # 试评、比较配置、正式开评前核对
│   ├── runner.cjs                    # 正式阅卷、限时、已完成评分缓存与提交核对
│   └── post-actions.cjs              # 细则变更回评（M）与教师人工裁定改分（T）
├── orchestrator/                     # 调度编排层（12 个独立模块）
│   ├── config.cjs                    # 默认参数、原生多模态模型 ID 映射与跨平台 CLI 发现
│   ├── model-presets.js              # CLI 与桌面共用的内置目录与高档位白名单
│   ├── model-catalog.cjs             # 模型查询、过滤与分站点缓存
│   ├── synthetic.cjs                 # 零依赖纯 Node 合成 PNG 生成器（零学生数据探测）
│   ├── prompt-and-validate.cjs       # 逐符号防脑补提示词、JSON 提取与强类型校验
│   ├── cli-runner.cjs                # 无锁优先级并发池、710022004/429 退避、读图 realpath 审计
│   ├── cli-context.cjs               # CLI 运行上下文
│   ├── diagnostic-logs.cjs           # 诊断日志脱敏与清理
│   ├── usage.cjs                     # 解析 CLI 用量与积分
│   ├── usage-ledger.cjs              # 独立用量账本
│   ├── diagnostics.cjs               # check-env 高清看图预检与 probe-concurrency 温和并发探测
│   └── session.cjs                   # exchange 分发、deadlineMs 动态裁剪、空闲槽对冲与进程托管
└── test/
    └── run-tests.cjs                 # 零依赖 26 组全模块自动化单元测试套件
```

---

`commander.cjs` 的 10 种模式按流程分为环境准备（`browser`、`check-env`、`probe-concurrency`）、校准与试评（`calibrate`、`trial`、`recommend`）、正批（`once`、`full`）和核查（`verify`、`audit-all`）。

## 快速安装与上手

### 方式 A　Windows 旧版便携包（v3.0.0）

此包保留当时的命令和默认值。使用下文的新版试评与恢复流程请选方式 B。

1. 下载并解压 [v3.0.0 Windows x64 命令行便携包](https://github.com/yusheng266186-beep/grade-exams/releases/download/v3.0.0/grade-exams-v3.0.0-windows-portable.zip)。
2. 包内已自带 `runtime/node.exe`，可在 PowerShell 中运行包内的命令，例如
   ```powershell
   .\runtime\node.exe commander.cjs --mode browser
   ```

### 方式 B：macOS / Windows / Linux 源码使用（Node.js >= 20）
```bash
git clone https://github.com/yusheng266186-beep/grade-exams.git
cd grade-exams

# 运行全量 26 组单元测试（零第三方依赖，无需 npm install）
npm test
```

### 方式 C：直接交给 AI Agent 接手执行
将本仓库目录（或解压后的便携交接包）交给支持终端工具的 AI Agent，让它先阅读 [`SKILL.md`](../SKILL.md) 并按 6 阶段规程引导你完成登录、细则确认、试评与全量批阅即可。

> **主 CLI 准备**：如需全自动并发批阅，请先在本机安装并登录以下任意 **1 个** CLI（二选一即可）：
> - **Doubao CLI (`doubao`)**：安装后运行 `doubao login` 完成登录；
> - **WorkBuddy / CodeBuddy CLI (`codebuddy`)**：安装并完成客户端登录。
> - 若两款 CLI 均未安装，仍可按文末「无 CLI 降级规程」由宿主 Agent 派发子代理直接接手 `grade.cjs`。

---

## 查询当前可用模型

```sh
node commander.cjs --mode list-models --engine auto
node commander.cjs --mode list-models --engine doubao
node commander.cjs --mode list-models --engine codebuddy
```

查询输出显示名、真实 CLI ID、支持的思考档位和积分倍率。未提供倍率时显示「—」。在此模式下 `auto` 会分别查询两种服务，一方失败仍显示另一方的结果。阅卷时仍只用一个主引擎。

豆包执行 `doubao model list --json`。CodeBuddy 通过 ACP 依次发送 `initialize` 和 `session/new`，读到模型清单就结束进程。单个服务超时为 15 秒。查询不发送提示词或答卷，不扣费，不计入用量账本。未登录或鉴权失败时请检查账号和站点。

独立命令行可把环境变量 `JW_MODEL_CATALOG` 设为本机可写的目录缓存文件路径。查询成功后更新该文件，后续命令可用新模型显示名或 CLI ID。未设置时仅打印。CodeBuddy 按服务站点隔离，失败不清空缓存。桌面端在登录或切换账号后自动刷新，也可点「刷新模型」。

## 端到端 6 阶段工作流与命令速查

> 建议为**每道试题**在仓库目录外部新建独立的作业目录（如 `../jobs/q18`），避免把学生答卷缓存与台账混入代码目录。

### 1. 启动静默浏览专窗并登录
```bash
node commander.cjs --mode browser
```
在弹出的独立浏览器专窗中登录智慧教育云并打开目标题普通单份批阅页（登录后请保持窗口不最小化，后续全程后台静默运行、不再抢窗）。

### 2. 生成作业目录模板 & 样卷尺度校准
```bash
# 只读预检目标题并生成 job.json 模板
node grade.cjs "../jobs/q18" --prepare --model "DeepSeek V4.1 Flash" --effort "max"

# （推荐）若平台已有已阅答卷，只读导出 6 份跨分段样卷原图与分布，用于统一尺度与跨问连带错口径
node commander.cjs --mode calibrate --job-dir "../jobs/q18" --calibrate-count 6
```
参考 [`examples/job.example.json`](../examples/job.example.json) 完善 `job.json`（务必补全**一题多解等价解法**及教师确认的**跨问连带错给分口径**），随后校验：
```bash
node grade.cjs "../jobs/q18" --validate
```

### 3. 单主引擎预检 & 温和并发探测（纯合成图，零学生数据）
```bash
# 检查 Node、CLI 登录态，并用合成数字图验证高清看图与流式协议解析
node commander.cjs --mode check-env --engine auto --model "DeepSeek V4.1 Flash" --effort "max"

# 温和并发探测（示例测 4 → 8 路，档间 20s 冷却防风控）
node commander.cjs --mode probe-concurrency --job-dir "../jobs/q18" --engine auto \
  --chunk-size 1 --levels 4,8 --probe-cooldown 20
```

## 试评与推荐

### 4. 用真实答卷验证配置

老师先确认服务、模型、思考强度和评分标准。下面以每批两份、每次看一份、并发四次评分为例。把作业路径和模型换成老师实际选定的值。只有确认了标准才使用 `--confirm-policy`。

```bash
node commander.cjs --mode trial --job-dir "../jobs/q18" --engine doubao \
  --model "DeepSeek V4.1 Flash" --effort high --trial-count 10 \
  --batch-size 2 --chunk-size 1 --max-concurrency 4 --confirm-policy

node commander.cjs --mode recommend --job-dir "../jobs/q18"
```

- `--trial-count` 是本轮试评总数，默认 10，可选 10 到 20 的整数，替代过去的 `--trial-rounds`。剩余不足时只试评剩余卷。一次读取整组，用实际批量分批独立评分。试评不提交、不占正式目标，不把试评分带入正式评分。
- 试评原图留在本机。24 小时内同题、同账号、进度未变时优先复用同组样卷。遇到程序中断，已完整保存的批次可以接着用，未完成的批次重新评分。改变配置会从头独立评分。原卷标识、图片或进度有冲突时暂停核对。
- `recommend` 在本机读取试评报告，输出 JSON，不打开网站、不调用评分模型。`measured` 是实测配置，`metrics.timing` 是每批耗时、三评数和超时情况，`comparison` 列出同组试评记录，`recommendation` 是推荐的配置。`verified` 表示有可供参考的实测配置。是否能开评还要检查本轮状态、配置和实时进度。

| 依据 | 处理方式 |
| --- | --- |
| 未评完、出现待定分、请求失败或平台进度变化 | 不能开评。检查原卷、服务和进度。遇到限流时降低并发再试 |
| 任何一批超时，或按用时从小到大排到 95% 的那一批耗时超过预算的 80% | 先减半每批份数，每次看一份，收紧并发。仍然过慢且分歧较少时，试较低的思考强度 |
| 两次评分总分差超过本题门槛的超过 30%，或三评超过 50% | 核对原图和分项细则。保留质量优先，必要时建议更强的思考档或同服务的其他模型 |
| 同组多种设置通过 | 只比较同一题、进度、细则、给分规则和相同答卷。按总分差超过本题门槛的份数、平均分差、三评数、需核对提示数从少到多排序，接着比较每分钟完成份数。每种设置只取最近一次 |

以上是程序采用的经验门槛。双评一致不能证明打分准确。建议查看原卷，尤其是高低分和分歧大的答卷。只有一个配置通过时，结论限于这个配置。未经验证的建议只能用于复试，不会自动切换模型。试评未通过时 `trial` 返回非零状态，仍可读取已生成的报告。

### 5. 正式阅卷

通过后核对给分和范围，选择 `once`（提交一批）或 `full`（连续批阅）。报告有效期为 24 小时。首次开评使用试评时的设置和进度。本轮正式提交已核对，且进度超过试评起点时，可用原配置续批，也可只调小 `--batch-size`。超过试评时的批量，或更换服务、模型、思考强度等评分设置，都需要复试。即使已有正式成绩或半程抽查，也可调整细则并用新配置运行 `trial`。通过后确认续批范围，旧批次保留各自的策略和评分记录。

```bash
node commander.cjs --mode full --job-dir "../jobs/q18" --engine doubao \
  --model "DeepSeek V4.1 Flash" --effort high --trial-count 10 \
  --batch-size 2 --chunk-size 1 --max-concurrency 4
```

可选 `--until 100` 批至累计 100 份，或 `--leave 10` 保留最后 10 份。续批时带上原目标。

### 6. 分层盲查与核账
```bash
# 从全部已阅卷中选取必查卷，另按普通卷份数的 25% 分层抽取，抽查不自动改分
node commander.cjs --mode audit-all --job-dir "../jobs/q18" --engine auto \
  --batch-size 2 --chunk-size 1 --max-concurrency 4 \
  --merge balanced --sentinel third --audit-rate 0.25 --confirm-policy

# 只读核对任何未入账提交批次（无需启动 CLI）
node commander.cjs --mode verify --job-dir "../jobs/q18"
```

同一教师、同一题目即可使用另一套服务、模型、思考强度或细则运行 `audit-all`。用 `--confirm-policy` 确认本次抽查，不覆盖 `<scope>-approval.json`。抽查状态和 Markdown 报告记录 `engine`、`model`、`effort`、`cliId` 与 `serviceRoute`。

- 相同已阅清单、相同设置下只继续未完成的卷。单独调高或调低 `--audit-rate` 会归档旧报告、复用已完成行并补查新增卷。调低比例后实际份数可能高于目标。
- 更换服务、模型、强度、细则、合分或加评规则后，程序先归档旧 JSON 和 Markdown，再独立盲评新样本。已定分卷留在抽查表，不再调用模型。抽查不领新卷、不自动改分。
- 有待核提交或老师改分时先用 `verify` 查回。用 `grade.cjs` 菜单 `M` 可在抽查后重评，桌面端还可按原双评或三评记录重算。两者都跳过老师已定分卷，完成后归档旧抽查。中断后须继续原操作。桌面端单卷核定不受模型和细则变动影响。

---

## 按题型推荐模型与思考程度

- [内置目录](../orchestrator/model-presets.js) 收录豆包 20 款、CodeBuddy 17 款，并兼容 CodeBuddy 的 `glm-5.4` 与 `glm-5.3-flashx`。Hy4 对应 `hy4std`，Hy4 (免费) 对应 `hy4free`。可用 `--model "<名称>"` 指定。内置和缓存都未收录的模型须显式给出 `--model-cli-id`。
- 默认推荐 DeepSeek V4.1 Flash。只允许 `high`、`xhigh`、`max`，按此顺序优先选首个支持的档位。列表过滤 Auto、明确不支持图片的模型和明确无可用高档的模型。未返回档位时按 `high` 处理。新模型请先用 10 份样卷检查识图与步骤分。

| 题型 / 科目特征 | 推荐原生多模态模型 | 豆包 CLI 推荐档位 | CodeBuddy CLI 推荐档位 | 选型依据 |
|---|---|---|---|---|
| **高难理科压轴题**（数学解析几何/导数/证明、物理多过程、一题多解） | **`DeepSeek V4.1 Flash`**（默认首选） | **`max`**（防超时可选 **`xhigh`**） | **`max`** | 核对逐步验算与分类讨论，用试评检查长卷耗时 |
| **常规解答题 / 中档计算 / 简答题 / 文科论述** | **`DeepSeek V4.1 Flash`** | **`high`**（甜点档） | **`high`**（甜点档） | 在本题上比较用时和分歧后决定，不预设固定的速度提升。 |
| **重视觉辨识题**（字迹潦草、大面积涂改、读图题、化学结构式） | **`DeepSeek V4.1 Flash`** 或 **`GLM 5.3 Flash`** / **`GLM 5.3 FlashX`**（CodeBuddy 历史配置） | **`high`** / **`max`** | **`high`** / **`max`** | `GLM 5.3 Flash` 侧重原生视觉细节，建议在 `--mode trial` 中与默认模型对比择优 |
| **复杂证明或争议复核** | DeepSeek V4 Pro | `high` / `xhigh` / `max` | `high` / `xhigh` | 用同一组样卷比较步骤分、耗时和积分。豆包的 Qwen 4 Max 支持 `high` / `xhigh`，GLM 5.4 支持 `high` / `max`。 |

---

## 用量记录和换号

独立运行 `commander.cjs` 时，账本保存在作业目录下的 `records/cli-usage.json`，与桌面应用的账本分开。外部环境提供的 CodeBuddy 密钥统一标为 `env`。评分与测试的启动次数和模型调用次数分开统计。积分优先使用每轮最终快照，缺失时保留完整性标记，不会把美元或 Token 折算成余额。仅切换同站点的认证方式，不会改变评分标准。更换网关后正式评分前须重新试评。

## 并发、重试与限时

| 起步设置 | 并发上限 | 每次看 | 每批评 |
| --- | ---: | ---: | ---: |
| 逐份批阅 | 2 | 1 | 1 |
| 长解答和多页题 | 4 | 1 | 2 |
| 短答案 | 4 | 2 | 4 |

每份先独立评两次，出现分歧需要第三评时优先处理。重试只使用空闲位置。正式阅卷单份限时 360 秒，批量限时 180 秒，尾批只剩一份时按单份计时。扣除取图等耗时后，再留 15 秒给提交。试评按同一时间预算记录风险，超时后可在本机继续看完样卷。限时内能完成几份，取决于试评实测和网络状态。

## 本地目录模式与无 CLI 降级协议

### 本地扫描图阅卷（无需浏览器，模型服务仍可能联网）
1. 在作业目录内创建 `papers/`，放入匿名编号的单页 PNG 或 JPG。文件名仅用英文字母、数字、连字符或下划线，首字符用字母或数字。每张最多 5.9 MB，图片不可重复。
2. 将 `<job-dir>/job.json` 中的 `"source"` 设为 `"local"`，参考[示例](../examples/job.example.json)。
3. 依次用 `trial` 和 `recommend`。通过后，在相同配置下运行 `once` 或 `full`。正式分数保存到本地的 `<scope>-scores.csv`。

### 无 CLI 环境降级接手（任意 AI Agent 子代理）
若宿主机未安装 `doubao` 或 `codebuddy` CLI，可直接启动底层引擎（独立启动须显式传入 `--model` 与 `--effort`）：
```bash
node grade.cjs "../jobs/q18" --model "DeepSeek V4.1 Flash" --effort "max" --trial-count 10 --batch 2 --chunk-size 1 --max-concurrency 4
```
监听标准输出中的 `独立任务就绪 "<path/to/request.json>"`，为每个任务包派发**全新独立会话**读取同目录图片，并原子写入 `result.tmp → result.json`（失败时可写 `{"ticket":"...","ok":false,"error":"...","retryable":true}`）。

---

## 隐私与安全红线

- **绝不提交学生数据**：`.gitignore` 已默认屏蔽 `papers/`、`records/`、`calibration/`、`exchange/`、`job.json`、`*.autograde.zip` 与常见分数、日志产物；请勿将任何真实学生答卷原图或成绩记录纳入 Git 版本控制。
- **教师人工终审权**：回评与分项偏差哨兵仅负责暴露风险、导出原图与逐项依据，**绝不擅自自动修改平台成绩**；如需改分须由教师核对原图后通过 `grade.cjs` 菜单 `T` 人工核定确认。

---

## 开发测试与排障

```bash
# 静态语法检查 + 根目录 26 组测试
npm run check && npm test
```

常见实战踩坑（如豆包 `710022004` 风控应对、`CodeBuddy` 必须用 `ViewImage` 且不混传 `--json-schema`、跨问连带错尺度校准、强停后单份 360 秒或批量 180 秒租约释放等）详见 [`SKILL.md` 第 7 节](../SKILL.md#7-实战踩坑与排障速查表务必遵循避免重蹈覆辙)。

---

## License

项目源代码使用 [MIT License](../LICENSE)。
