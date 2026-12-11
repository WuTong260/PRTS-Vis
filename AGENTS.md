# AGENTS.md

This file provides up-to-date architectural guidance for coding agents working in the **PRTS-Vis Tactical Terminal (`CLOSURE`)** repository (`v1.4.0`).

## Commands

```bash
npm run dev        # Start Vite dev server (5173) and auto-launch Electron
npm run build      # Production Vite bundle to dist/
npm run electron   # Launch Electron directly
npm run cli:server # Start authenticated CLI Named Pipe / Unix Socket daemon
npm run cli:client # Start ANSI tactical CLI client (auto-spawns daemon if needed)
npm test           # Run Vitest unit & security red-team regression suite
npm run lint       # Run ESLint static analysis across src/, app/, bin/, tests/
npm run dist       # Build dist/ and package Windows installer/portable via electron-builder
```

## Architecture (v1.4.0 Sandboxed + Unified Multi-Step Agent)

PRTS-Vis is an industrial cyberpunk security auditing workstation running on **Electron + Vite + plain ES Modules** with both **Desktop GUI** and **CLI** interfaces.

### Security Model (Strict Boundaries — Do NOT weaken)

1. **Sandboxed Renderer**: [app/main.cjs](app/main.cjs) creates `BrowserWindow` with `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`. The renderer NEVER imports Node built-ins; all privileged operations pass through the minimal `window.prtsAPI` bridge in [app/preload.cjs](app/preload.cjs).
2. **XSS-Safe Markdown**: [src/js/markedLocal.js](src/js/markedLocal.js) renders Markdown via `marked` + `DOMPurify`, disables raw HTML passthrough, and restricts links strictly to `http:` / `https:` opened via main-process `shell.openExternal`.
3. **Mandatory Tool Authorization Gate**: Every tool call from both GUI and CLI flows through `ToolExecutor.executeBatch()` ([src/js/tools/execution/ToolExecutor.js](src/js/tools/execution/ToolExecutor.js)), enforcing human confirmation (in-HUD Tactical Approval Modal or CLI `[y/a/N]` prompt), bounded retries, degradation, local secret redaction, and append-only JSONL audit logging (`~/.prts-vis/audit-logs/`).
4. **Defense-in-Depth Tool Guards**:
   - [src/js/tools/utils/pathSecurity.js](src/js/tools/utils/pathSecurity.js): `fs.realpath` symlink resolution + Workspace Jail + sensitive dotfile/key blocking.
   - [src/js/tools/tools/WebFetchTool.js](src/js/tools/tools/WebFetchTool.js): DNS lookup + `ipaddr.js` CIDR blocking + manual hop-by-hop redirect validation.
   - [src/js/tools/tools/BashTool.js](src/js/tools/tools/BashTool.js): Fail-closed read-only command whitelist (no shell metacharacters) + secret-stripped child `env` + Windows process tree kill.
   - [src/core/redactor.js](src/core/redactor.js): Local credential masking before external LLM API calls.
   - [src/main/cliServer.js](src/main/cliServer.js): Per-launch 256-bit auth token (`~/.prts-vis/cli.token`, mode `0600`).

### Module Layout

```
CLOSURE/
├── app/
│   ├── main.cjs                 # Electron main process: sandboxed window, IPC router, updater, telemetry, safeStorage
│   └── preload.cjs              # Minimal contextBridge whitelist (window.prtsAPI)
├── bin/
│   └── prts-cli.js              # ANSI tactical CLI client with auto-daemon start & interactive approval
├── src/
│   ├── core/
│   │   ├── agentEngine.js       # Unified multi-step Agent loop (GUI & CLI shared)
│   │   ├── sessionManager.js    # Per-session isolated history, workspace, approvals & compaction
│   │   ├── redactor.js          # Local secret masking & Shannon entropy helper
│   │   └── auditLogger.js       # Append-only daily JSONL audit trail
│   ├── main/
│   │   ├── configStore.js       # safeStorage / 0600 config persistence (~/.prts-vis/config.json)
│   │   └── cliServer.js         # Authenticated NDJSON Named Pipe / Unix Socket server
│   ├── css/
│   │   ├── style.css            # Entry importing modular sheets
│   │   ├── tokens.css           # Design tokens + dual themes (rhodes-cyan / babel-amber)
│   │   ├── boot.css             # Wireframe sphere, blast doors, overlays, skip hint
│   │   ├── hud.css              # Tactical titlebar, 3-column HUD, HiDPI oscilloscope wrapper
│   │   ├── components.css       # Markdown hierarchy, Threat Card v2, collapsible Tool Cards
│   │   └── modals.css           # Config, in-HUD Approval, and AskUserQuestion modals
│   └── js/
│       ├── main.js              # Sandboxed UI orchestrator (DOM + window.prtsAPI)
│       ├── agentKernel.js       # Registers all 19 tools & exports singleton agentEngine
│       ├── llmService.js        # Thin IPC bridge from renderer to main-process AgentEngine
│       ├── configManager.js     # Renderer-safe config bridge (zero Node imports)
│       ├── markedLocal.js       # marked + DOMPurify sanitizer with copy-code wrapper
│       ├── sysMonitor.js        # Static/dynamic telemetry & HiDPI dual-channel oscilloscope
│       ├── particleEngine.js    # Offscreen sprite cached Canvas 2D particles
│       ├── mainLoop.js          # rAF loop with automatic visibilitychange pause
│       ├── ui/                  # approvalModal.js, toolCardRenderer.js, threatCard.js, sidebarPanel.js
│       ├── context/             # compactionManager.js, tokenCounter.js
│       ├── state/               # appState.js (pub/sub)
│       └── tools/               # ToolRegistry (auto OpenAI schema), ToolOrchestrator, ToolExecutor, 19 tools
└── tests/                       # Vitest security red-team & functional regression suite
```
