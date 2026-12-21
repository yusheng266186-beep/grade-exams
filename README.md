<p align="center">
  <img src="desktop/ui/assets/mark.svg" width="84" height="84" alt="雾蓝羽笔">
</p>

<h1 align="center">自动阅卷</h1>

<p align="center">选定智慧教育云考试，上传试卷与答案，核对评分细则后自动双评、提交和查回。</p>

<p align="center">
  <a href="https://github.com/yusheng266186-beep/grade-exams/releases/tag/v3.2.0">v3.2.0 发布说明</a> ·
  <a href="docs/guide.md">九步使用指南</a> ·
  <a href="desktop/README.md">桌面端操作说明</a> ·
  <a href="docs/cli.md">命令行手册</a> ·
  <a href="examples/job.example.json">评分细则示例</a>
</p>

## 下载安装

| 系统 | 安装包 | 安装方法 |
| --- | --- | --- |
| macOS 13 及以上 · Apple 芯片 | **[下载 Mac 版 · DMG · 340 MiB](https://github.com/yusheng266186-beep/grade-exams/releases/download/v3.2.0/grade-exams-v3.2.0-macos-arm64.dmg)** | 打开磁盘映像，把「自动阅卷」拖进「应用程序」 |
| Windows 10 / 11 · x64 | **[下载 Windows 版 · EXE · 529 MiB](https://github.com/yusheng266186-beep/grade-exams/releases/download/v3.2.0/grade-exams-v3.2.0-windows-x64-setup.exe)** | 运行安装向导，从桌面或开始菜单打开 |

两版均已内置浏览器、Node.js 24.22.3、豆包 CLI 2.40.2 和 CodeBuddy CLI 2.191.3。安装时可以离线，线上阅卷和模型评分需要联网并登录对应账号。

Mac 版使用本地签名，尚未经过 Apple 公证。Windows 版尚未做发布者签名。系统可能会提示核实开发者。[下载 SHA-256 校验值](https://github.com/yusheng266186-beep/grade-exams/releases/download/v3.2.0/SHA256SUMS.txt)

![“我的阅卷任务”界面，展示题块识别、已阅进度、考试筛选和评阅监控](docs/images/online-tasks.png)

*图中的考试、进度和成绩均为演示数据。*

## 第一次在线阅卷

首次启动会显示九步引导，之后可在「账号与设置 → 使用指南」重新查看。也可以打开[教师图文手册](docs/guide.md)。

1. **登录两个服务。** 在应用内登录智慧教育云，完成平台要求的验证码或微信扫码。在「账号与设置」选择豆包 CLI 或 CodeBuddy CLI 授权。豆包会复用有效登录，首次授权优先显示二维码。
2. **选考试，准备教师材料。** 点这一场考试的「试卷与答案」。两栏分别选择文件或粘贴文字。支持 PDF 选页、DOCX、图片、TXT 和 MD。点「前往选择题块」，进入平台普通单份批阅页，再点「使用本题」。学生答卷由平台提供。
3. **生成评分草稿。** 选择「沿用答案标准」提取已有分值与引用，或用「Agent 拟定」补充给分方案。核对题干、参考解答和各步骤分数，可对照原图、重新生成或编辑。总分、步长和题号须与平台一致。
4. **先试评。** 建议先做识图预检，在快速设置选「初次试评」，每批 2 份、每组 1 份、并发 2。核对判分后再根据并发探测结果调整。遇到限流先暂停，恢复后降低并发和每批份数。
5. **确认开评。** 在预览里点「采用并核对开评」，检查范围并勾选授权，最后点「确认并连续阅卷」。程序按停批设置拉卷、双评、提交、逐份查回，结卷后分层抽查。若只想提交一批，可在批阅工作台选择「提交一批」。

![核对题干、参考答案、分值原文与分项](docs/images/review-draft.png)

> [!IMPORTANT]
> 「拉卷试评」会从平台领取答卷，并向所选模型服务发送答卷图和评分要求，但不会提交成绩。请先确认学校允许该服务处理相关资料。正式提交需要另行确认。若提交回执中断，先用「查回核对」确认入账情况，避免重复提交。

## 工作台入口

| 想做的事 | 从这里进入 |
| --- | --- |
| 找到未完成的考试、继续上次批阅 | 我的阅卷任务 → 只看未完成 / 继续批阅 |
| 查看登录、验证码、并发和停批设置说明 | 账号与设置 → 使用指南 |
| 查看扫描进度、任务分配和疑难卷 | 评阅监控 → 选择监控考试 |
| 查看原图、双评与三评依据、导出成绩 | 成绩与复核 |
| 打开成绩分析、命题备课、智慧作业、资源中心或教师课表 | 平台功能 → 应用内业务标签，内容以账号权限为准 |
| 用 8 份内置样卷离线练习，或导入本地扫描件 | 作业夹 → 体验样卷 / 本地作业 |

**数据保管**　答卷副本、评分细则、日志和成绩记录存放在本机作业目录。清除平台登录状态不会删除作业。请勿将学生资料、登录凭据或原始日志提交到仓库或公开 Issue。

## 开发与验证

桌面客户端和命令行工具共用阅卷引擎。命令行仍可独立运行，详见[命令行手册](docs/cli.md)和 [Agent 操作说明](SKILL.md)。旧版 [Windows 命令行便携包 v3.0.0](https://github.com/yusheng266186-beep/grade-exams/releases/tag/v3.0.0) 继续保留。

| 目录 | 内容 |
| --- | --- |
| [desktop](desktop/) | Electron 应用、内嵌平台、账号管理、作业与安装包构建 |
| [engine](engine/) | 题块与教师身份校验、拉卷、盲评合分、查回、抽查和裁定 |
| [orchestrator](orchestrator/) | 评分服务适配、并发调度、识图预检和回执校验 |

在仓库根目录运行以下测试。离线测试使用合成试卷和模拟平台，无需真实账号。

```sh
npm test
# 桌面端文档解析测试使用 Node.js 22 或更新版本
npm ci --prefix desktop --ignore-scripts
npm test --prefix desktop
```

[从源码构建桌面安装包](desktop/README.md#从源码复现) · [持续集成](https://github.com/yusheng266186-beep/grade-exams/actions/workflows/ci.yml)

v3.2.0 在 Apple 芯片 Mac 上验证了首次引导、内嵌登录布局、材料解析和评阅流程。用真实豆包 CLI 和合成题目、答卷测试了拟定细则、沿用分值和双评。提交与查回使用模拟平台。Windows 安装包已解包逐文件核对，未在 Windows 实机安装。平台业务依赖官方站点和账号权限。

## 许可

本项目源代码采用 [MIT 许可](LICENSE)。校徽、字体、图标库和随附的第三方组件按各自的授权使用。
