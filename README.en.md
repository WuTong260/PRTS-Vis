# PRTS-Vis Tactical Terminal

> An industrial security auditing workstation — sandboxed Electron desktop app + authenticated ANSI CLI powered by a unified multi-step LLM Agent engine, SCA dependency scanning, local secret redaction, and SARIF reporting.

[简体中文](./README.md) | **English**

---

## Overview

Inspired by **PRTS**, the onboard AI system from *Arknights*, **PRTS-Vis** is an AI-assisted cybersecurity and code auditing agent built with **Electron + Vite + Vanilla ES Modules**. Designed around a restrained, precision matte-industrial terminal aesthetic, it helps security engineers and developers perform vulnerability intelligence lookups, Software Composition Analysis (SCA), hardcoded credential detection, source code review, and standardized audit reporting.

PRTS-Vis works both as a **Desktop GUI Workbench** and an **ANSI CLI Terminal**, sharing a single multi-step Agent kernel, human-in-the-loop authorization gate, and configuration store. It supports cloud providers (**DeepSeek / OpenAI / SiliconFlow** and custom OpenAI-compatible endpoints) as well as offline local engines (**Ollama / LM Studio**) for air-gapped or sensitive codebases.

---

## Features

### Unified Engine & Security Architecture
- **Unified Multi-Step Agent Kernel**: Shared `AgentEngine` across GUI and CLI supporting up to **25** default consecutive tool steps (configurable `10–60` in Settings with explicit continuation prompts), isolated multi-session state, automatic context compaction, and live cancellation (`Stop` / `Ctrl+C`).
- **Defense-in-Depth Security**:
  - Strictly sandboxed Electron renderer (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, CSP) communicating exclusively via a minimal `window.prtsAPI` preload bridge;
  - XSS-safe Markdown via `marked` + `DOMPurify` with raw HTML disabled and external links whitelisted to `http:` / `https:`;
  - Mandatory human approval gate (`ToolExecutor`) for mutating/command tools via an in-HUD authorization modal (GUI) or `[y/a/N]` prompt (CLI), backed by append-only daily JSONL audit logs (`~/.prts-vis/audit-logs/`);
  - `fs.realpath` symlink-aware Workspace Jail (blocking `.env*`, `.ssh`, `*.pem`/`*.key`, and the app's own install directory), DNS + `ipaddr.js` CIDR SSRF protection, fail-closed read-only `BashTool` whitelist with secret-stripped child `env`;
  - Automatic local secret redaction (`redactor.js`) before cloud LLM calls, plus OS-level `safeStorage` API key encryption.
- **Multi-Provider & Offline Models**: Built-in presets for OpenAI, DeepSeek, SiliconFlow, Ollama, LM Studio, and custom OpenAI-compatible APIs, shared via `~/.prts-vis/config.json`.
- **Auto-Update**: Integrated with GitHub Releases via `electron-updater`.

### Desktop Workbench (GUI)
- **Restrained Matte Industrial UI**: Flat geometric **Seam** brand icon family (with 16/24px optical tuning), 3-tier dark charcoal surfaces with one-click **Rhodes Cyan / Babel Amber** themes, separated sans-serif prose & monospace code/telemetry typography, and 1.5px inline SVG icons.
- **Zero-Flash GPU Boot Sequence**: Native dark Win32 DWM surface + strict `ready-to-show` reveal eliminates cold-start white flashes; 2.3s compositor-driven split-door animation auto-enters the workspace and can be skipped anytime (`Esc / Space / Click`) or disabled in Settings.
- **Intuitive Onboarding & File Auditing**: Live 2-step readiness deck (AI model + target workspace), built-in Quick Start guide, single-file picker & drag-and-drop analysis (`.txt`, `.md`, `.json`, source code, logs, `.docx`) with local secret masking.
- **Threat Dashboard & Export**: Collapsible tool cards, structured Threat Card v2 findings, live severity counters, and one-click export to **Markdown**, standalone **HTML**, and **SARIF 2.1.0**.
- **Low-Power Engine & Hardware Telemetry**: Collapsible right telemetry panel (CPU / RAM / GPU / Temp + HiDPI oscilloscope, collapsed by default), Chromium `backgroundThrottling`, automatic pause on blur/minimize, and optional static low-power mode.

### Command-Line Interface (CLI)
- **Global Command**: Run `prts` from any terminal — automatically connects to or spawns the locally authenticated daemon (`~/.prts-vis/cli.token`, mode `0600`).
- **Interactive & One-Shot Modes**: Multi-turn `PRTS>` REPL or single-command execution (`prts "scan workspace dependencies"`).
- **ANSI Tactical Output**: Structured tool progress, color-coded severity badges (`NO_COLOR` aware), line-buffered streaming, and instant `Ctrl+C` / `Esc` interruption.

---

## Built-in Tool Suite (19 Tools)

| Category | Tools | Capabilities |
|----------|-------|--------------|
| **Security Auditing** | `ScanDependencies` / `AnalyzeConfigLeak` / `QueryLocalCVE` / `FetchOnlineCVE` / `ExportAuditReport` | SCA manifest scanning (OSV.dev), high-entropy secret detection, offline SemVer CVE lookup, live OSV/GHSA intelligence, Markdown/HTML/SARIF 2.1.0 export |
| **File Operations** | `ReadFile` / `WriteFile` / `FileEdit` / `Glob` / `Grep` / `NotebookEdit` | Workspace-jailed file reading, surgical edits, glob discovery, and regex search |
| **System & Web** | `Bash` / `WebFetch` / `WebSearch` | Fail-closed read-only shell commands, SSRF-guarded HTTP fetch, and web search |
| **Tasks & Collaboration** | `AskUserQuestion` / `TodoWrite` / `TaskCreate` / `Brief` / `ToolSearch` | Multi-step task checklists, interactive operator clarification, summaries, and tool lookup |

---

## Download & Install

Download prebuilt Windows x64 binaries from [GitHub Releases](https://github.com/WuTong260/PRTS-Vis/releases/latest):

| File | Description |
|------|-------------|
| `PRTS-Vis Setup X.X.X.exe` | NSIS Installer (recommended, supports automatic in-app updates) |
| `PRTS-Vis X.X.X.exe` | Portable executable, no installation required |

---

## Quick Start

### Prerequisites
- Node.js 20+ (Node.js 22 LTS recommended)
- npm 9+

### Development & Testing

```bash
npm install          # Install dependencies
npm run dev          # Start Vite dev server + auto-launch Electron
npm test             # Run Vitest security red-team & regression suite
npm run lint         # Run ESLint static analysis
npm run build        # Build production frontend bundle to dist/
npm run dist         # Package Windows NSIS installer & portable build to release/
```

### CLI Mode

```bash
npm run cli:server   # Manually start the authenticated CLI daemon (optional)
npm run cli:client   # Start ANSI CLI client (auto-spawns daemon if needed)
```

Or globally after `npm link`:

```bash
prts                                  # Interactive REPL mode
prts "Scan workspace dependencies"    # One-shot audit command
```

---

## Configuration

Settings persist in `~/.prts-vis/config.json` (mode `0600`; desktop API keys are encrypted via Electron `safeStorage`):

| Field | Description | Default |
|-------|-------------|---------|
| `provider` | LLM Provider (`DeepSeek` / `OpenAI` / `SiliconFlow` / `Ollama` / `LMStudio` / `Custom`) | `Custom` |
| `url` | OpenAI-compatible chat completions endpoint | `""` |
| `apiKey` | API key (optional for local Ollama/LM Studio; encrypted at rest in GUI) | `""` |
| `model` | Model identifier (e.g., `deepseek-chat`, `gpt-4o`, `qwen2.5-coder:14b`) | `""` |
| `maxSteps` | Maximum consecutive tool steps per turn (`10–60`) | `25` |
| `redactSecrets` | Automatically redact sensitive credentials locally before cloud LLM calls | `true` |
| `theme` | Visual theme (`rhodes-cyan` / `babel-amber`) | `rhodes-cyan` |
| `skipBootAnimation` | Skip boot animation on startup | `false` |
| `lowPowerMode` | Disable ambient background particles for minimal power usage | `false` |
| `showMonitorPanel` | Expand the right hardware telemetry panel on startup | `false` |
| `workspaceRoot` | Last mounted target audit directory | `""` |

CLI / CI environment overrides:

```bash
PRTS_API_KEY=xxx PRTS_MODEL=deepseek-chat prts
```

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| Desktop Runtime | Electron (Sandboxed + ContextIsolation + safeStorage) |
| Frontend & Build | Vite + Vanilla ES Modules + Modular CSS |
| Security & Parsing | DOMPurify, marked, ipaddr.js, semver, mammoth (`.docx`) |
| Threat Intelligence | Offline SemVer CVE DB + OSV.dev / GitHub Advisory (GHSA) |
| Testing & CI | Vitest, ESLint, GitHub Actions CI/CD |
| Packaging & Updates | electron-builder + electron-updater (GitHub Releases) |

---

## Project Structure

```text
CLOSURE/
├── .github/workflows/
│   └── ci-release.yml           # CI verification & automated tag release workflow
├── app/
│   ├── main.cjs                 # Electron main process: sandboxed window, IPC router, updater, telemetry, safeStorage
│   └── preload.cjs              # Minimal whitelisted contextBridge (window.prtsAPI)
├── bin/
│   └── prts-cli.js              # ANSI CLI client with auto-daemon start & interactive approval
├── build/
│   ├── icon.svg                 # Seam geometric vector master icon
│   ├── icon.png                 # 1024px transparent PNG
│   └── icon.ico                 # Multi-resolution Windows ICO (16–256px)
├── src/
│   ├── core/
│   │   ├── agentEngine.js       # Unified multi-step Agent engine (GUI & CLI shared)
│   │   ├── sessionManager.js    # Isolated session history, workspace, approvals & compaction
│   │   ├── redactor.js          # Local secret masking & Shannon entropy helper
│   │   └── auditLogger.js       # Append-only daily JSONL audit trail
│   ├── main/
│   │   ├── configStore.js       # Encrypted config persistence (~/.prts-vis/config.json)
│   │   └── cliServer.js         # 256-bit token-authenticated Named Pipe / UDS daemon
│   ├── css/
│   │   ├── style.css            # Entry stylesheet
│   │   ├── tokens.css           # Design tokens & dual themes
│   │   ├── boot.css             # 2.3s GPU-composited Seam boot animation
│   │   ├── hud.css              # Custom titlebar & 3-column workbench layout
│   │   ├── components.css       # Editorial Markdown, Threat Card v2 & Tool Cards
│   │   └── modals.css           # Config, Quick Help, Approval & Clarification modals
│   └── js/
│       ├── main.js              # Sandboxed renderer orchestrator (zero Node imports)
│       ├── agentKernel.js       # Registers all 19 tools & exports singleton agentEngine
│       ├── bootSequence.js      # GPU-composited boot sequence controller
│       ├── stateMachine.js      # Boot & workspace finite state machine
│       ├── mainLoop.js          # Centralized throttled rAF loop (pauses on blur/hidden)
│       ├── particleEngine.js    # Offscreen-sprite cached Canvas 2D ambient particles
│       ├── sysMonitor.js        # Demand-polled telemetry & HiDPI dual-channel oscilloscope
│       ├── markedLocal.js       # marked + DOMPurify XSS-safe Markdown renderer
│       ├── configManager.js     # Renderer-safe config bridge
│       ├── llmService.js        # Renderer-to-Main AgentEngine IPC bridge
│       ├── ui/                  # approvalModal / sidebarPanel / threatCard / toolCardRenderer
│       ├── context/             # compactionManager / tokenCounter
│       ├── state/               # appState (pub/sub)
│       └── tools/               # ToolRegistry / ToolOrchestrator / ToolExecutor / pathSecurity / 19 tools
├── tests/                       # Vitest security red-team & functional regression suite
├── index.html                   # Desktop SPA entry
└── package.json
```

---

## State Machine

```text
IDLE → BOOTING → LOADING → READY → TRANSITIONING → SYSTEM_ONLINE
```

| State | Behavior |
|-------|----------|
| `IDLE` | Waits for Electron `ready-to-show` confirming first dark frame is on screen |
| `BOOTING` / `LOADING` | Registration corners, aperture rings, and Seam door leaves animate with GPU progress sweep |
| `READY` | 100% anticipation lock before opening |
| `TRANSITIONING` | Twin white door leaves zoom & split outward while stepped dark doors unveil the pre-painted workspace |
| `SYSTEM_ONLINE` | Boot DOM removed; deferred hydration of 19-tool kernel, workspace tree, sessions, and low-power particles |

---

## Example Prompts

```text
PRTS> Check Redis 5.0.5 and Log4j 2.14.1 for critical CVEs and recommend safe upgrade versions
PRTS> Scan the current workspace dependency manifests for known third-party vulnerabilities (SCA)
PRTS> Audit project config files and source code for hardcoded API keys or credential leaks
PRTS> Perform a full source security review of src/ and export a SARIF 2.1.0 audit report
```

---

## License

MIT
