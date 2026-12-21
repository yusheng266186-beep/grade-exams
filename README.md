<p align="center">
  <img src="desktop/ui/assets/mark.svg" width="84" height="84" alt="雾蓝羽笔">
</p>

<h1 align="center">自动阅卷</h1>

<p align="center">在智慧教育云中选择考试和题块，按评分细则独立双评，提交后逐份查回。</p>

<p align="center">
  <a href="https://github.com/yusheng266186-beep/grade-exams/releases/tag/v3.1.0">v3.1.0 发布说明</a> ·
  <a href="desktop/README.md">桌面端操作说明</a> ·
  <a href="docs/cli.md">命令行手册</a> ·
  <a href="examples/job.example.json">评分细则示例</a>
</p>

## 下载安装

| 系统 | 安装包 | 安装方法 |
| --- | --- | --- |
| macOS 13 及以上 · Apple 芯片 | **[下载 Mac 版 · DMG · 333 MiB](https://github.com/yusheng266186-beep/grade-exams/releases/download/v3.1.0/grade-exams-v3.1.0-macos-arm64.dmg)** | 打开磁盘映像，把「自动阅卷」拖进「应用程序」 |
| Windows 10 / 11 · x64 | **[下载 Windows 版 · EXE · 523 MiB](https://github.com/yusheng266186-beep/grade-exams/releases/download/v3.1.0/grade-exams-v3.1.0-windows-x64-setup.exe)** | 运行安装向导，从桌面或开始菜单打开 |

两版均已内置浏览器、Node.js 24.22.3、豆包 CLI 2.40.2 和 CodeBuddy CLI 2.191.3。安装时可以离线，线上阅卷和模型评分需要联网并登录对应账号。

Mac 版使用本地签名，尚未经过 Apple 公证。Windows 版尚未做发布者签名。系统可能会提示核实开发者。[下载 SHA-256 校验值](https://github.com/yusheng266186-beep/grade-exams/releases/download/v3.1.0/SHA256SUMS.txt)

![“我的阅卷任务”界面，展示题块识别、已阅进度、考试筛选和评阅监控](docs/images/online-tasks.png)

*图中的考试、进度和成绩均为演示数据。*

## 第一次在线阅卷

1. **登录平台。** 在首页点击「登录智慧教育云」，用账号或扫码登录。程序同步平台当前页的阅卷任务。找不到考试时，可在专窗切换学期、月份或翻页。
2. **选择考试和题块。** 点击「定位考试」，在专窗进入目标题目的普通单份批阅页。工作台识别题块后，点「使用本题」，核对题号、满分、给分步长和已阅进度。
3. **确认评分细则。** 填写题干、参考答案和各步骤的给分依据，也可以导入已有的 JSON 细则。已有评分记录时可提取校准样卷。
4. **先试评一小批。** 在「账号与设置」登录一个评分服务，在批阅工作台选择模型、思考强度和每批份数。建议先做「识图预检」，再试评 1 至 2 份，对照原图检查分项得分和评语。
5. **正式提交并复核。** 确认后选择「提交一批」或「连续阅卷」。可以设置累计批至多少份，或保留几份未阅。每批提交后程序查回成绩。结卷后分层抽查，争议卷由教师裁定。

> [!IMPORTANT]
> 「拉卷试评」会从平台领取答卷，并向所选模型服务发送答卷图和评分要求，但不会提交成绩。请先确认学校允许该服务处理相关资料。正式提交需要另行确认。若提交回执中断，先用「查回核对」确认入账情况，避免重复提交。

## 工作台入口

| 想做的事 | 从这里进入 |
| --- | --- |
| 找到未完成的考试、继续上次批阅 | 我的阅卷任务 → 只看未完成 / 继续批阅 |
| 查看扫描进度、任务分配和疑难卷 | 评阅监控 → 选择监控考试 |
| 查看原图、双评与三评依据、导出成绩 | 成绩与复核 |
| 打开成绩分析、命题备课、智慧作业、资源中心或教师课表 | 平台功能 → 对应的官网页面，内容以账号权限为准 |
| 用 8 份内置样卷离线练习，或导入本地扫描件 | 作业夹 → 体验样卷 / 本地作业 |

**数据保管**　答卷副本、评分细则、日志和成绩记录存放在本机作业目录。清除平台登录状态不会删除作业。请勿将学生资料、登录凭据或原始日志提交到仓库或公开 Issue。

## 开发与验证

桌面客户端和命令行工具共用阅卷引擎。命令行仍可独立运行，详见[命令行手册](docs/cli.md)和 [Agent 操作说明](SKILL.md)。旧版 [Windows 命令行便携包 v3.0.0](https://github.com/yusheng266186-beep/grade-exams/releases/tag/v3.0.0) 继续保留。

| 目录 | 内容 |
| --- | --- |
| [desktop](desktop/) | Electron 应用、平台专窗、账号管理、作业与安装包构建 |
| [engine](engine/) | 题块与教师身份校验、拉卷、盲评合分、查回、抽查和裁定 |
| [orchestrator](orchestrator/) | 评分服务适配、并发调度、识图预检和回执校验 |

在仓库根目录运行以下测试。离线测试使用合成试卷和模拟平台，无需真实账号。

```sh
npm test
node --test desktop/test/desktop.test.cjs
```

[从源码构建桌面安装包](desktop/README.md#从源码复现) · [持续集成](https://github.com/yusheng266186-beep/grade-exams/actions/workflows/ci.yml)

v3.1.0 已在 Apple 芯片 Mac 上启动验证。Windows 包已完成内容校验，尚未在 Windows 实机安装。真实平台验证覆盖登录和任务同步，领取、提交及查回使用模拟平台测试。

## 许可

本项目源代码采用 [MIT 许可](LICENSE)。校徽、字体、图标库和随附的第三方组件按各自的授权使用。
