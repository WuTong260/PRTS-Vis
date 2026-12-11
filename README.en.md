# PRTS-Vis Tactical Terminal (v1.4.0)

> A sandboxed industrial cyberpunk security auditing workstation — Electron desktop app + authenticated ANSI CLI powered by a unified multi-step Agent kernel.

[简体中文](./README.md) | **English**

---

## Overview

PRTS-Vis is an AI-assisted cybersecurity auditing terminal inspired by *Arknights* PRTS. Built on **Electron + Vite + Vanilla ES Modules**, it combines a strict defense-in-depth security model with an intuitive onboarding experience for vulnerability intelligence, Software Composition Analysis (SCA), hardcoded credential scanning, and SARIF/Markdown reporting.

---

## Key Features

### Security-by-Design Architecture
- **Sandboxed Electron Renderer**: Strict `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`, Content Security Policy, and a minimal `contextBridge` (`window.prtsAPI`) preload bridge.
- **XSS-Safe Markdown**: Rendered via `marked` + `DOMPurify` with raw HTML disabled and external links restricted to `http:` / `https:`.
- **Mandatory Tool Authorization Gate**: All mutating/command tools flow through `ToolExecutor` with human confirmation (in-HUD tactical approval modal or CLI `[y/a/N]` prompt) and append-only daily JSONL audit logs (`~/.prts-vis/audit-logs/`).
- **Defense-in-Depth Tool Guards**:
  - `fs.realpath` symlink-aware Workspace Jail (blocks `.env*`, `.ssh`, `~/.prts-vis`, `*.pem`, `*.key`, and blocks mounting PRTS-Vis's own install directory).
  - SSRF protection with `dns.lookup({ all: true })` + `ipaddr.js` private CIDR blocking + manual hop-by-hop redirect validation.
  - Fail-closed read-only command whitelist in `BashTool` with secret-stripped child `env`.
  - Local secret redaction (`redactor.js`) + OS-level `safeStorage` API key encryption.

### Professional Security Auditing (19 Tools)
- **SCA Dependency Scanning (`scan_dependencies`)**: Parses `package-lock.json`, `package.json`, `requirements.txt`, `go.mod`, and `Cargo.lock`, querying **OSV.dev** in batches.
- **Multi-Source Vulnerability Intelligence**: Offline SemVer CVE database + live **OSV.dev & GitHub Advisory** aggregation with 24h local caching.
- **Secret & Leak Auditing (`analyze_config_leak`)**: Pattern rules + Shannon entropy detection with mandatory local masking.
- **Audit Report Export (`export_audit_report`)**: One-click export to **Markdown**, standalone **HTML**, and **SARIF 2.1.0**.

### Restrained Industrial UI, Seam Brand Identity & Low-Power Engine (v1.4.0)
- **Unified Seam Icon & 2.45s Precision Aperture Boot**: Pure flat geometric split-door icon (with 16/24px optical tuning) carried consistently across the app icon, titlebar brand mark, and a refined 2.45s laser-traced aperture & two-tier stepped vault door reveal.
- **De-Neon Matte Visual System**: 3-tier dark charcoal surfaces (`Rhodes Cyan` / `Babel Amber`), neutral hairline borders, separated sans-serif UI prose & monospace code/telemetry typography, and 1.5px inline SVG icons throughout.
- **Configurable Multi-Step Agent (`maxSteps`)**: Default increased from 10 to **25 steps** (adjustable `10–60` in Settings) with explicit continuation prompt if a complex audit reaches the step cap.
- **2-Step Quick Onboarding & Inline Diagnostics**: Real-time readiness checklist for AI model setup (DeepSeek / OpenAI / SiliconFlow / local offline **Ollama** & **LM Studio**) and target project mounting, plus actionable network/HTTP error cards with one-click retry.
- **Low-Power Background Mode**: Chromium `backgroundThrottling`, automatic pause of particle animation & hardware telemetry on window blur/collapse, 24 FPS HUD throttling, and optional static low-power mode.

---

## Quick Start

### Download Prebuilt Release
Download the Windows installer (`PRTS-Vis Setup X.X.X.exe`) or portable build (`PRTS-Vis X.X.X.exe`) from [GitHub Releases](https://github.com/WuTong260/PRTS-Vis/releases/latest).

### Development & CLI Commands

```bash
npm install          # Install dependencies
npm run dev          # Start Vite dev server + launch Electron
npm run build        # Production Vite bundle to dist/
npm test             # Run Vitest unit & security red-team suite
npm run lint         # Run ESLint static analysis (0 errors, 0 warnings)
npm run dist         # Build and package Windows installer & portable exe

npm run cli:client   # Start authenticated ANSI CLI client (auto-spawns daemon)
```

---

## License

MIT
