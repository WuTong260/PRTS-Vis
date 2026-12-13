# PRTS-Vis Tactical Terminal

> 工业机能风格的安全审计终端 — 沙箱化 Electron 桌面工作台 + 本地鉴权 ANSI 命令行工具，集成多步 LLM 漏洞分析、SCA 依赖成分扫描、高熵密钥本地脱敏与 SARIF 报告导出。

**简体中文** | [English](./README.en.md)

---

## 简介

**PRTS-Vis** 的设计灵感源自《明日方舟》中的本舰人工智能系统 PRTS，是一个面向网络安全与软件工程审计场景的自动化 AI Agent。它以克制、精密的深炭工业终端美学呈现完整安全审计工作流，帮助开发者与安全人员快速完成漏洞情报检索、第三方依赖扫描、配置凭证排查、源码审查与标准化报告输出。

项目同时提供 **GUI 桌面工作台** 与 **CLI 命令行终端** 两种形态，共享同一套多步 Agent 内核、安全审批闸门与本地配置，可对接 **DeepSeek / OpenAI / SiliconFlow** 等云端接口，也原生支持 **Ollama / LM Studio** 本地离线大模型，满足内网敏感代码不出网审计。

---

## 核心功能

### 通用引擎与安全架构
- **统一多步 Agent 内核**：GUI 与 CLI 共享 `AgentEngine`，支持最多 **25 步**默认连续工具调用（可在设置中按 `10–60` 步调节，触顶自动提示续接）、会话隔离、上下文自动压缩与实时中断（`停止` / `Ctrl+C`）。
- **沙箱化纵深防御**：
  - 渲染进程严格运行于 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true` 沙箱内，通过最小白名单 `window.prtsAPI` 通信；
  - Markdown 经 `marked` + `DOMPurify` 白名单净化，禁止原始 HTML 透传与危险协议跳转；
  - 所有写文件、命令执行等敏感操作均强制通过 `ToolExecutor` 人工授权闸门（GUI 内嵌确认浮层 / CLI `[y/a/N]` 交互确认），并记录只追加 JSONL 审计日志（`~/.prts-vis/audit-logs/`）；
  - 内置 `realpath` 符号链接穿透检测与 Workspace Jail、DNS + `ipaddr.js` CIDR SSRF 防护、只读命令白名单与敏感环境变量剥离；
  - 发送至云端大模型前本地自动脱敏敏感凭证（`redactor.js`），API 密钥通过系统级 `safeStorage` 加密保存。
- **多模型与本地离线支持**：内置 OpenAI、DeepSeek、SiliconFlow、Ollama、LM Studio 预设及自定义 OpenAI 兼容端点；GUI 与 CLI 共享 `~/.prts-vis/config.json`。
- **自动更新**：对接 GitHub Releases，发布新版本后自动提示下载与安装。

### 桌面工作台 (GUI)
- **克制深炭工业视觉**：纯平面「门缝 Seam」品牌图标体系、三层哑光深炭灰阶与「罗德岛深炭 / 巴别塔暖炭」双主题一键切换、中英字体语境分离与全套 1.5px 线框 SVG 图标。
- **零白闪 GPU 开场动画**：原生深色 DWM 窗口 + 2.3s 门缝拉近展开动效，自动进入主界面，支持按 `Esc / Space / 点击` 随时跳过或在设置中关闭。
- **直觉引导与文件审计**：首屏两步就绪清单（模型连接 + 项目目录挂载）、内置快速上手指南、单文件选择与拖拽审计（支持源码、配置文件、日志与 `.docx` 文档，本地自动脱敏）。
- **威胁看板与报告导出**：流式展示可折叠 Tool Cards 与结构化 Threat Card v2，顶部实时汇总漏洞等级统计，支持一键导出 **Markdown**、独立 **HTML** 与 **SARIF 2.1.0**。
- **低功耗后台与系统监控**：右侧硬件遥测面板（CPU / RAM / GPU / 温度 + HiDPI 示波器）默认收起以聚焦主屏；支持 Chromium 后台节流、失焦自动停帧停轮询及低功耗静态背景模式。

### 命令行终端 (CLI)
- **全局命令**：安装后可在任意终端直接运行 `prts`，自动连接或拉起带 256-bit 本地 Token 鉴权（`~/.prts-vis/cli.token`）的守护进程。
- **交互与单次模式**：支持 `PRTS>` 多轮对话交互模式与单条指令直出模式。
- **ANSI 战术输出**：结构化工具进度、彩色风险等级徽章（支持 `NO_COLOR` 降级）、行缓冲流式输出与 `Ctrl+C` / `Esc` 实时中断。

---

## 内置工具矩阵（19 项）

| 分类 | 工具列表 | 核心能力 |
|------|----------|----------|
| **安全审计** | `ScanDependencies` / `AnalyzeConfigLeak` / `QueryLocalCVE` / `FetchOnlineCVE` / `ExportAuditReport` | SCA 依赖清单扫描（OSV.dev）、高熵密钥泄露排查、离线 SemVer CVE 检索、OSV/GHSA 在线情报聚合、Markdown/HTML/SARIF 报告导出 |
| **文件操作** | `ReadFile` / `WriteFile` / `FileEdit` / `Glob` / `Grep` / `NotebookEdit` | 工作区边界锁定的文件读写、精确局部编辑、模式匹配与正则检索 |
| **系统与联网** | `Bash` / `WebFetch` / `WebSearch` | 只读白名单命令执行、带 SSRF 防护的网页抓取与情报搜索 |
| **任务与协作** | `AskUserQuestion` / `TodoWrite` / `TaskCreate` / `Brief` / `ToolSearch` | 多步任务清单追踪、交互式人工澄清、阶段摘要与按需工具发现 |

---

## 下载安装

前往 [GitHub Releases](https://github.com/WuTong260/PRTS-Vis/releases/latest) 下载 Windows x64 预编译版本：

| 文件 | 说明 |
|------|------|
| `PRTS-Vis Setup X.X.X.exe` | NSIS 标准安装版（推荐，支持应用内自动检查更新） |
| `PRTS-Vis X.X.X.exe` | 免安装绿色便携版，下载即可运行 |

---

## 快速开始

### 环境要求
- Node.js 20+（推荐 Node.js 22 LTS）
- npm 9+

### 本地开发与测试

```bash
npm install          # 安装依赖
npm run dev          # 启动 Vite 开发服务器并自动拉起 Electron
npm test             # 运行 Vitest 安全红队与核心功能回归测试
npm run lint         # 运行 ESLint 静态代码检查
npm run build        # 构建前端生产包至 dist/
npm run dist         # 打包 Windows NSIS 安装包与便携版至 release/
```

### CLI 模式

```bash
npm run cli:server   # 手动启动本地鉴权 CLI 守护进程（可选）
npm run cli:client   # 启动 ANSI 战术 CLI 客户端（未运行守护进程时自动拉起）
```

或全局链接后在任意目录使用：

```bash
prts                           # 进入交互模式
prts "扫描当前工作区依赖漏洞"    # 执行单次审计指令
```

---

## 配置说明

配置持久化在 `~/.prts-vis/config.json`（权限 `0600`，桌面端 API Key 经 Electron `safeStorage` 加密存储）：

| 字段 | 说明 | 默认值 |
|------|------|--------|
| `provider` | 模型服务商（`DeepSeek` / `OpenAI` / `SiliconFlow` / `Ollama` / `LMStudio` / `Custom`） | `Custom` |
| `url` | OpenAI 兼容对话补全接口地址 | `""` |
| `apiKey` | API 密钥（本地模型可留空；桌面端自动加密） | `""` |
| `model` | 模型名称（如 `deepseek-chat`、`gpt-4o`、`qwen2.5-coder:14b`） | `""` |
| `maxSteps` | Agent 单轮最大连续工具调用步数（`10–60`） | `25` |
| `redactSecrets` | 发往云端大模型前是否本地自动脱敏敏感凭证 | `true` |
| `theme` | 界面主题（`rhodes-cyan` / `babel-amber`） | `rhodes-cyan` |
| `skipBootAnimation` | 启动时是否跳过开屏动画 | `false` |
| `lowPowerMode` | 是否启用低功耗静态背景模式 | `false` |
| `showMonitorPanel` | 启动时是否展开右侧系统监控面板 | `false` |
| `workspaceRoot` | 最近挂载的本地审计项目目录 | `""` |

CLI / CI 模式支持通过环境变量临时覆盖：

```bash
PRTS_API_KEY=xxx PRTS_MODEL=deepseek-chat prts
```

---

## 技术栈

| 层面 | 技术选型 |
|------|----------|
| 桌面框架 | Electron（Sandboxed + ContextIsolation + safeStorage） |
| 前端构建 | Vite + 原生 ES Modules + 模块化 CSS |
| 安全与解析 | DOMPurify、marked、ipaddr.js、semver、mammoth（`.docx`） |
| 漏洞情报源 | 本地离线 CVE 库 + OSV.dev / GitHub Advisory (GHSA) |
| 测试与质量 | Vitest、ESLint、GitHub Actions CI/CD |
| 打包与更新 | electron-builder + electron-updater (GitHub Releases) |

---

## 项目结构

```text
CLOSURE/
├── .github/workflows/
│   └── ci-release.yml           # CI 校验与 Tag 自动发版流水线
├── app/
│   ├── main.cjs                 # Electron 主进程：沙箱窗口、IPC 路由、更新器、硬件遥测、safeStorage
│   └── preload.cjs              # 最小白名单 contextBridge（window.prtsAPI）
├── bin/
│   └── prts-cli.js              # ANSI 战术 CLI 客户端（自动拉起守护进程与交互审批）
├── build/
│   ├── icon.svg                 # 「门缝 Seam」矢量源图标
│   ├── icon.png                 # 1024px 透明 PNG 图标
│   └── icon.ico                 # 7 档像素对齐 Windows 多尺寸图标
├── src/
│   ├── core/
│   │   ├── agentEngine.js       # 统一多步 Agent 引擎（GUI 与 CLI 共用）
│   │   ├── sessionManager.js    # 会话历史、工作区、授权缓存与上下文压缩隔离
│   │   ├── redactor.js          # 本地敏感凭证脱敏与 Shannon 熵值计算
│   │   └── auditLogger.js       # 按日只追加 JSONL 安全审计日志
│   ├── main/
│   │   ├── configStore.js       # 加密配置持久化（~/.prts-vis/config.json）
│   │   └── cliServer.js         # 256-bit Token 鉴权 Named Pipe / UDS 守护进程
│   ├── css/
│   │   ├── style.css            # 样式总入口
│   │   ├── tokens.css           # 设计令牌与双主题变量
│   │   ├── boot.css             # 2.3s 纯 GPU 门缝开机动画样式
│   │   ├── hud.css              # 顶栏与三栏工作台布局
│   │   ├── components.css       # Markdown 排版、Threat Card v2 与折叠 Tool Cards
│   │   └── modals.css           # 配置、快速帮助、安全审批与澄清弹窗
│   └── js/
│       ├── main.js              # 沙箱化渲染层主控（零 Node.js 导入）
│       ├── agentKernel.js       # 注册全部 19 项工具并导出 AgentEngine 单例
│       ├── bootSequence.js      # GPU 合成开机序列编排
│       ├── stateMachine.js      # 启动与工作台有限状态机
│       ├── mainLoop.js          # 中心化限帧 rAF 循环（失焦自动暂停）
│       ├── particleEngine.js    # 离屏精灵缓存 Canvas 2D 背景粒子
│       ├── sysMonitor.js        # 按需采样硬件遥测与 HiDPI 双通道示波器
│       ├── markedLocal.js       # marked + DOMPurify 安全 Markdown 渲染器
│       ├── configManager.js     # 渲染层配置桥接
│       ├── llmService.js        # 渲染层至主进程 AgentEngine 的 IPC 桥接
│       ├── ui/                  # approvalModal / sidebarPanel / threatCard / toolCardRenderer
│       ├── context/             # compactionManager / tokenCounter
│       ├── state/               # appState（pub/sub）
│       └── tools/               # ToolRegistry / ToolOrchestrator / ToolExecutor / pathSecurity / 19 项工具
├── tests/                       # Vitest 安全红队与核心功能回归测试集
├── index.html                   # 桌面端单页入口
└── package.json
```

---

## 启动状态机

```text
IDLE → BOOTING → LOADING → READY → TRANSITIONING → SYSTEM_ONLINE
```

| 状态 | 表现与职责 |
|------|------------|
| `IDLE` | 等待 Electron `ready-to-show` 确认深色首帧上屏 |
| `BOOTING` / `LOADING` | 精密定位框、双环光圈、门缝白门板就位并同步推进 GPU 进度条 |
| `READY` | 进度 100% 锁定蓄力，准备开启 |
| `TRANSITIONING` | 两块白色门板同步拉近展开，双层深炭暗门向两侧滑开，直接呈现已就位的静默工作台 |
| `SYSTEM_ONLINE` | 卸载开屏 DOM，延迟加载 19 工具内核、文件树、历史会话与低功耗背景粒子 |

---

## 示例指令

```text
PRTS> 请查询 Redis 5.0.5 和 Log4j 2.14.1 的高危 CVE 漏洞详情，并给出升级修复建议
PRTS> 请扫描当前项目工作区的依赖清单，识别存在已知漏洞的第三方库并列出升级版本
PRTS> 请排查当前项目中的配置文件与源码，检测是否存在硬编码密钥或敏感凭证泄露
PRTS> 请全面审查 src/ 目录下的源码安全问题，并导出 SARIF 2.1.0 审计报告
```

---

## License

MIT
