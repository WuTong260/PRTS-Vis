# PRTS-Vis Tactical Terminal

> 工业机能风格的安全审计终端 — 沙箱化 Electron 桌面应用 + ANSI 战术 CLI，集成多步 LLM 漏洞分析、SCA 依赖成分扫描、高熵秘钥本地脱敏与 SARIF 报告导出。

## v1.4.0 视觉重塑与安全架构升级

### 安全加固（Defense-in-Depth）
- **Electron 进程沙箱化**：全面切换为 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`，通过最小白名单 [app/preload.cjs](app/preload.cjs) 暴露 `window.prtsAPI`。
- **根治 Markdown XSS → RCE**：采用 `marked` + `DOMPurify` 白名单净化，禁止原始 HTML 透传，强制拦截 `javascript:` / `data:` / `file:` 等危险协议。
- **强制人工安全审批闸门**：GUI 与 CLI 全部经由统一 `ToolExecutor` 执行；高危/写操作自动弹出 **PRTS 内嵌战术授权浮层**（GUI）或 `[y/a/N]` 确认横幅（CLI），并记录本地 JSONL 审计日志（`~/.prts-vis/audit-logs/`）。
- **工具纵深防线**：
  - `pathSecurity.js`：符号链接 `realpath` 穿透检测 + Workspace Jail 工作区边界锁定 + `.env` / `.ssh` / `*.pem` / `~/.prts-vis` 拦截；
  - `WebFetchTool.js`：DNS 解析 + `ipaddr.js` CIDR 非公网 IP 拦截 + `redirect: 'manual'` 逐跳 SSRF 校验；
  - `BashTool.js`：Fail-closed 只读命令白名单 + 子进程敏感环境变量剥离 + Windows 进程树清理；
  - `redactor.js`：向云端 LLM 发送前自动对 OpenAI / GitHub / AWS / 阿里云 / JWT / DB URI 等凭证执行本地脱敏；
  - `cliServer.js`：256-bit 随机本地 Token 鉴权（`~/.prts-vis/cli.token`, `0600`）+ 按连接独立会话隔离。

### 专业安全能力与统一内核
- **统一多步 `AgentEngine`**：合并 GUI 与 CLI 内核，默认支持最多 **25 步**连续工具调用（可在设置中按需调整 `10–60` 步，触达上限时自动给出明确继续提示）、会话隔离、自动上下文压缩、实时中断（`停止` / `Ctrl+C`）。
- **19 个安全与工程工具**：新增 `scan_dependencies`（解析 `package-lock.json` / `package.json` / `requirements.txt` / `go.mod` / `Cargo.lock` 批量查 OSV.dev）与 `export_audit_report`（导出 Markdown / HTML / SARIF 2.1.0）；升级 `fetch_online_cve`（OSV.dev + GHSA + 24h 本地缓存）、`query_local_cve`（`semver` 精确版本比对）与 `analyze_config_leak`（行号定位 + Shannon 熵值检测 + 强制脱敏）。
- **本地离线模型支持**：原生内置 **Ollama** 与 **LM Studio** Provider，满足内网敏感代码不出网审计。
- **自动更新修复**：修复 `electron-updater` 单例解构与 GitHub Releases 更新源配置。

### 克制极简工业风 UI、图标与动效（v1.4.0）
- **「门缝 Seam」品牌图标体系**：纯平面几何双门块面 + 中轴冷青缝隙（含 16/24px 光学微调），贯穿桌面应用图标、顶栏 Brand Mark 与 2.45 秒精密光圈双层阶梯装甲门开机动画（自动进入，随时按 `Esc` / `Space` / 点击跳过）。
- **去霓虹化深炭视觉**：90/7/3 深炭灰阶 + 中性发丝线 + 降饱和主强调色，支持 `Rhodes Cyan`（罗德岛深炭）与 `Babel Amber`（巴别塔暖炭）一键切换及 `prefers-reduced-motion`。
- **中英文语境分离与矢量图标**：界面与中文正文采用现代无衬线排版、等宽仅用于代码/路径/数值遥测；全套 1.5px 内联 SVG 矢量图标替换 Emoji 与 ASCII 窗口控制按钮。
- **新手直觉引导与低功耗引擎**：两步首屏就绪清单、内置快速上手指南、单文件选择/拖拽本地脱敏审计、内联错误诊断与一键重试；支持 Chromium 后台节流、失焦停帧、右侧监控默认收起与低功耗静态模式。

---

## 快速开始

```bash
npm install
npm run dev        # 启动 Vite 开发服务器并拉起 Electron
npm test           # 运行安全红队 & 功能回归测试（Vitest）
npm run lint       # 运行 ESLint 静态检查
npm run build      # 构建前端生产包
npm run dist       # 打包 Windows NSIS 安装包与便携版
```

### CLI 模式

```bash
prts                           # 交互模式（自动连接或拉起本地鉴权守护进程）
prts "扫描当前工作区依赖漏洞"    # 单次命令模式
```

---

## 技术栈

| 层面 | 技术 |
|---|---|
| 桌面框架 | Electron 41（Sandboxed + ContextIsolation + safeStorage） |
| 前端构建 | Vite 8 + 原生 ES Modules + 模块化 CSS |
| 安全与分析 | DOMPurify、marked、ipaddr.js、semver、mammoth、OSV.dev / GHSA |
| 测试与质量 | Vitest、ESLint、GitHub Actions CI/CD |
| 打包与更新 | electron-builder + electron-updater (GitHub Releases) |
