/**
 * PRTS-Vis Renderer Entry Point (v1.4.0) - 100% sandboxed (zero Node.js require),
 * communicates exclusively through window.prtsAPI exposed by app/preload.cjs.
 * @module js/main
 */

import { start as startMainLoop, setTargetFps, setWindowActive } from './mainLoop.js';
import { initParticles, setHudMode, setLowPowerMode } from './particleEngine.js';
import { initBootSequence, startBootSequence, skipBootSequence } from './bootSequence.js';
import { STATES, transition, onEnter, is } from './stateMachine.js';
import {
  sendMessage,
  clearHistory,
  abortCurrent,
  getActiveSessionId,
  setActiveSessionId,
} from './llmService.js';
import { PROVIDER_PRESETS, initConfig, getConfig, saveConfig } from './configManager.js';
import { parse as markedParse } from './markedLocal.js';
import { initSysMonitor, appendSysLog, setMonitorVisible, setMonitorWindowActive } from './sysMonitor.js';
import { initApprovalModals } from './ui/approvalModal.js';
import { ToolCardGroup } from './ui/toolCardRenderer.js';
import { enhanceThreatCards, updateThreatCounters } from './ui/threatCard.js';
import { initSidebar } from './ui/sidebarPanel.js';

// ── DOM Refs ───────────────────────────────────────────────────
const bootStage = document.getElementById('boot-stage');
const btnSkipBoot = document.getElementById('btn-skip-boot');
const particleCanvas = document.getElementById('particleCanvas');
const hudContainer = document.getElementById('hud-container');
const chatHistory = document.getElementById('chat-history');
const chatInput = document.getElementById('chat-input');
const btnSend = document.getElementById('btn-send');
const btnAttachFile = document.getElementById('btn-attach-file');
const btnQuickNewSession = document.getElementById('btn-quick-new-session');
const btnStop = document.getElementById('btn-stop');
const btnClear = document.getElementById('btn-clear');
const btnConfig = document.getElementById('btn-config');
const btnUpdate = document.getElementById('btn-update');

// Titlebar telemetry refs
const tbTelemetry = document.getElementById('titlebar-telemetry');
const tbPanelToggles = document.getElementById('titlebar-panel-toggles');
const tbWorkspace = document.getElementById('tb-workspace');
const tbModel = document.getElementById('tb-model');
const tbRedact = document.getElementById('tb-redact');
const tbHelp = document.getElementById('tb-help');
const tbTheme = document.getElementById('tb-theme');
const tbToggleLeft = document.getElementById('tb-toggle-left');
const tbToggleRight = document.getElementById('tb-toggle-right');
const ctxGaugeText = document.getElementById('ctx-gauge-text');
const ctxGaugeFill = document.getElementById('ctx-gauge-fill');

// Config & Help modal refs
const configModal = document.getElementById('config-modal');
const configProvider = document.getElementById('config-provider');
const configUrl = document.getElementById('config-url');
const configKey = document.getElementById('config-key');
const configKeyStatus = document.getElementById('config-key-status');
const configModel = document.getElementById('config-model');
const configMaxSteps = document.getElementById('config-max-steps');
const configMaxStepsVal = document.getElementById('config-max-steps-val');
const configTheme = document.getElementById('config-theme');
const configRedact = document.getElementById('config-redact');
const configSkipBoot = document.getElementById('config-skip-boot');
const configLowPower = document.getElementById('config-low-power');
const btnCancel = document.getElementById('btn-cancel');
const btnApply = document.getElementById('btn-apply');

const helpModal = document.getElementById('help-modal');
const btnHelpClose = document.getElementById('btn-help-close');

let sidebarCtrl = null;
let isGenerating = false;
let updateState = 'idle'; // 'idle' | 'checking' | 'downloading' | 'ready'
let particlesInitialized = false;
const commandHistory = [];
let historyCursor = -1;
const sessionFindingsMap = new Map();

function setPillLabel(el, text) {
  if (!el) return;
  const label = el.querySelector('.tb-label');
  if (label) label.textContent = text;
  else el.textContent = text;
}

function isModelConfigured(cfg = getConfig()) {
  if (!cfg.url) return false;
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)/i.test(cfg.url);
  return Boolean(cfg.hasApiKey || isLocal);
}

function applyTheme(theme) {
  const next = theme === 'babel-amber' ? 'babel-amber' : 'rhodes-cyan';
  document.documentElement.setAttribute('data-theme', next);
  setPillLabel(tbTheme, next === 'babel-amber' ? '巴别塔' : '罗德岛');
}

function refreshTitlebarTelemetry() {
  const cfg = getConfig();
  const wsName = cfg.workspaceRoot ? cfg.workspaceRoot.split(/[\\/]/).filter(Boolean).pop() : '';
  if (tbWorkspace) {
    setPillLabel(tbWorkspace, wsName || '选择项目');
    tbWorkspace.title = cfg.workspaceRoot
      ? `当前审计项目：${cfg.workspaceRoot}（点击切换）`
      : '点击选择要审计的项目目录';
    tbWorkspace.classList.toggle('active-ok', Boolean(wsName));
    tbWorkspace.classList.toggle('is-primary', !wsName);
  }
  if (tbModel) {
    const ready = isModelConfigured(cfg);
    setPillLabel(tbModel, ready ? (cfg.model || cfg.provider || '已配置') : '配置模型');
    tbModel.title = ready
      ? `当前模型：${cfg.provider} / ${cfg.model}（点击修改配置）`
      : '尚未配置 AI 模型，点击立即设置';
    tbModel.classList.toggle('active-warn', !ready);
    tbModel.classList.toggle('active-ok', ready);
  }
  if (tbRedact) {
    const on = cfg.redactSecrets !== false;
    setPillLabel(tbRedact, on ? '脱敏保护' : '脱敏已关');
    tbRedact.classList.toggle('active-ok', on);
    tbRedact.classList.toggle('active-warn', !on);
  }
  applyTheme(cfg.theme);
}

function updateContextGauge(tokenUsage) {
  if (!tokenUsage || !ctxGaugeText || !ctxGaugeFill) return;
  const pct = Math.min(100, Math.round((tokenUsage.ratio || 0) * 100));
  ctxGaugeText.textContent = `CTX ${pct}%`;
  ctxGaugeFill.style.width = `${pct}%`;
  ctxGaugeFill.className = 'ctx-gauge-fill' + (pct >= 85 ? ' danger' : pct >= 70 ? ' warn' : '');
}

function scrollChatToBottom() {
  chatHistory.scrollTop = chatHistory.scrollHeight;
}

function syncMaxStepsDisplay(val) {
  const clamped = Math.min(60, Math.max(10, Math.round(Number(val) || 25)));
  if (configMaxSteps) configMaxSteps.value = String(clamped);
  if (configMaxStepsVal) configMaxStepsVal.textContent = `${clamped} 步`;
}

function openConfigModal() {
  const c = getConfig();
  configProvider.value = c.provider || 'DeepSeek';
  configUrl.value = c.url || '';
  configKey.value = '';
  configKeyStatus.textContent = c.hasApiKey ? `已加密保存 ${c.apiKeyMasked || ''}` : '未配置';
  configModel.value = c.model || '';
  syncMaxStepsDisplay(c.maxSteps ?? 25);
  configTheme.value = c.theme || 'rhodes-cyan';
  configRedact.checked = c.redactSecrets !== false;
  configSkipBoot.checked = Boolean(c.skipBootAnimation);
  if (configLowPower) configLowPower.checked = Boolean(c.lowPowerMode);
  configModal.classList.remove('hidden');
}

function openHelpModal() {
  helpModal?.classList.remove('hidden');
}

function appendSystemMessage(text) {
  removeWelcomeDeck();
  const div = document.createElement('div');
  div.className = 'chat-msg sys';
  div.textContent = text;
  chatHistory.appendChild(div);
  scrollChatToBottom();
}

function appendUserMessage(text) {
  removeWelcomeDeck();
  const div = document.createElement('div');
  div.className = 'chat-msg user';
  div.textContent = text;
  chatHistory.appendChild(div);
  scrollChatToBottom();
}

function removeWelcomeDeck() {
  const deck = chatHistory.querySelector('.welcome-deck');
  if (deck) deck.remove();
}

function hasWelcomeDeck() {
  return Boolean(chatHistory.querySelector('.welcome-deck'));
}

function renderWelcomeDeck() {
  const cfg = getConfig();
  const modelOk = isModelConfigured(cfg);
  const wsOk = Boolean(cfg.workspaceRoot);
  const wsName = wsOk ? cfg.workspaceRoot.split(/[\\/]/).filter(Boolean).pop() : '';

  chatHistory.innerHTML = '';
  const deck = document.createElement('div');
  deck.className = 'welcome-deck';
  deck.innerHTML = `
    <div class="welcome-header">
      <div class="welcome-title-group">
        <svg class="welcome-brand-mark title-brand-mark" viewBox="0 0 1024 1024" aria-hidden="true">
          <path class="mark-slab" d="M260 120H460V880H100V280Z"/>
          <path class="mark-slab" d="M564 120H924V720L764 880H564Z"/>
          <rect class="mark-seam" x="488" y="320" width="48" height="360" rx="8"/>
        </svg>
        <span class="welcome-title">PRTS-Vis 安全审计工作台</span>
      </div>
      <span class="welcome-tag">SANDBOX · v1.4</span>
    </div>
    <p class="welcome-desc">
      连接 AI 模型并挂载项目目录即可启动自动化安全审计，或直接拖入单个源码/配置文件进行分析（敏感凭证会在本地自动脱敏）。
    </p>
    <div class="onboarding-steps">
      <div class="ob-step ${modelOk ? 'done' : ''}">
        <div class="ob-step-info">
          <span class="ob-step-title">第 1 步：连接 AI 模型</span>
          <span class="ob-step-status">${modelOk ? `已就绪 · ${cfg.model || cfg.provider}` : '未配置 API Key 或本地 Ollama'}</span>
        </div>
        <button type="button" class="tactical-btn ${modelOk ? 'ghost' : 'primary'}" data-ob-action="config">${modelOk ? '修改' : '立即配置'}</button>
      </div>
      <div class="ob-step ${wsOk ? 'done' : ''}">
        <div class="ob-step-info">
          <span class="ob-step-title">第 2 步：选择审计项目</span>
          <span class="ob-step-status">${wsOk ? `已挂载 · ${wsName}` : '尚未选择本地代码目录'}</span>
        </div>
        <button type="button" class="tactical-btn ${wsOk ? 'ghost' : 'primary'}" data-ob-action="workspace">${wsOk ? '切换' : '选择目录'}</button>
      </div>
    </div>
    <div class="quick-chips">
      <button type="button" class="quick-chip" data-needs-workspace="true" data-prompt="请使用 scan_dependencies 扫描当前工作区的依赖清单，识别已知 CVE 漏洞并给出升级建议。">
        <span class="quick-chip-head">
          <svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2l5.5 3v6L8 14l-5.5-3V5L8 2z"/><path d="M2.5 5L8 8l5.5-3M8 8v6"/></svg>
          <span>一键扫描项目依赖漏洞</span>
        </span>
        <small>自动解析 package-lock / requirements / go.mod 并联网核验 OSV 漏洞库</small>
      </button>
      <button type="button" class="quick-chip" data-needs-workspace="true" data-prompt="请搜索当前工作区中的配置文件并调用 analyze_config_leak 检查是否存在硬编码密钥或敏感凭证泄露。">
        <span class="quick-chip-head">
          <svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="5.5" cy="8.5" r="2.8"/><path d="M8 8.5h6M12 8.5v2M14 8.5v1.5"/></svg>
          <span>排查硬编码密钥泄露</span>
        </span>
        <small>规则 + 高熵检测，敏感凭证在本地自动脱敏后再交由 AI 分析</small>
      </button>
      <button type="button" class="quick-chip" data-action="attach-file">
        <span class="quick-chip-head">
          <svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2h5.5L13 5.5V14H4V2z"/><path d="M9.5 2v3.5H13"/></svg>
          <span>上传单个文件进行安全审计</span>
        </span>
        <small>支持源码、配置文件、日志与 .docx 文档（无需先选择整个项目）</small>
      </button>
      <button type="button" class="quick-chip" data-prompt="请分别通过本地库与在线情报查询 Redis 5.0.5 与 Log4j 2.14.1 的高危漏洞详情并输出标准威胁报告。">
        <span class="quick-chip-head">
          <svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2l5 2v4c0 3.2-2.2 5.4-5 6.2C5.2 13.4 3 11.2 3 8V4l5-2z"/></svg>
          <span>查询组件 CVE 漏洞情报</span>
        </span>
        <small>无需挂载目录，立即体验本地 SemVer 匹配 + OSV/GHSA 实时聚合</small>
      </button>
    </div>
  `;

  deck.querySelector('[data-ob-action="config"]')?.addEventListener('click', openConfigModal);
  deck.querySelector('[data-ob-action="workspace"]')?.addEventListener('click', handleSelectWorkspace);

  deck.querySelectorAll('.quick-chip').forEach((chip) => {
    chip.addEventListener('click', async () => {
      if (chip.dataset.action === 'attach-file') {
        await handleAttachFiles();
        return;
      }
      const needsWs = chip.dataset.needsWorkspace === 'true';
      if (needsWs && !getConfig().workspaceRoot) {
        const picked = await handleSelectWorkspace();
        if (!picked) return;
      }
      if (chip.dataset.prompt) {
        submitPrompt(chip.dataset.prompt);
      }
    });
  });

  chatHistory.appendChild(deck);
}

/**
 * Render an inline diagnostic error card inside an existing AI bubble.
 */
function renderInlineErrorCard(aiDiv, mdBody, message, retryPayload) {
  aiDiv.classList.add('has-error');
  mdBody.innerHTML = '';

  const card = document.createElement('div');
  card.className = 'chat-error-card';

  const title = document.createElement('div');
  title.className = 'chat-error-title';
  title.innerHTML = `<svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2L14 13H2L8 2.2z"/><path d="M8 6.2v3.2"/><circle cx="8" cy="11.2" r="0.6" fill="currentColor" stroke="none"/></svg><span>请求未能完成</span>`;

  const msgEl = document.createElement('div');
  msgEl.className = 'chat-error-msg';
  msgEl.textContent = message || '发生未知错误，请检查网络连接或模型配置。';

  const actions = document.createElement('div');
  actions.className = 'chat-error-actions';

  if (retryPayload) {
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'tactical-btn primary';
    retryBtn.textContent = '重试本次请求';
    retryBtn.addEventListener('click', () => {
      aiDiv.remove();
      submitPrompt(retryPayload.cleanText, {
        displayText: retryPayload.displayText,
        skipUserBubble: true,
      });
    });
    actions.appendChild(retryBtn);
  }

  const cfgBtn = document.createElement('button');
  cfgBtn.type = 'button';
  cfgBtn.className = 'tactical-btn ghost';
  cfgBtn.textContent = '检查模型配置';
  cfgBtn.addEventListener('click', openConfigModal);
  actions.appendChild(cfgBtn);

  card.appendChild(title);
  card.appendChild(msgEl);
  card.appendChild(actions);
  mdBody.appendChild(card);
  scrollChatToBottom();
}

/**
 * Unified prompt submission with 60ms throttled Markdown rendering, collapsible Tool Cards,
 * Threat Card v2 enhancement, inline error recovery, and AbortController/[STOP] support.
 */
async function submitPrompt(text, { displayText, skipUserBubble = false } = {}) {
  const cleanText = (text || '').trim();
  if (!cleanText) return;

  if (isGenerating) {
    await abortCurrent();
  }

  if (!skipUserBubble) {
    commandHistory.push(displayText || cleanText);
    if (commandHistory.length > 50) commandHistory.shift();
    historyCursor = commandHistory.length;
    appendUserMessage(displayText || cleanText);
  } else {
    removeWelcomeDeck();
  }

  isGenerating = true;
  btnStop?.classList.remove('hidden');

  const aiDiv = document.createElement('div');
  aiDiv.className = 'chat-msg ai';
  chatHistory.appendChild(aiDiv);

  const toolCards = new ToolCardGroup(aiDiv);
  const mdBody = document.createElement('div');
  mdBody.className = 'markdown-body';
  aiDiv.appendChild(mdBody);

  const thinkingDots = document.createElement('span');
  thinkingDots.className = 'thinking-indicator';
  thinkingDots.innerHTML = '<span></span><span></span><span></span>';
  aiDiv.appendChild(thinkingDots);
  scrollChatToBottom();

  let currentAiText = '';
  let renderTimer = null;
  let errorRendered = false;

  const flushRender = () => {
    renderTimer = null;
    if (errorRendered) return;
    mdBody.innerHTML = markedParse(currentAiText);
    scrollChatToBottom();
  };

  const scheduleRender = () => {
    if (!renderTimer) {
      renderTimer = setTimeout(flushRender, 60);
    }
  };

  const retryPayload = { cleanText, displayText };

  try {
    const sessionId = getActiveSessionId();
    const res = await sendMessage(cleanText, (evt) => {
      if (evt.type === 'text') {
        if (thinkingDots.parentNode) thinkingDots.remove();
        currentAiText += evt.data || '';
        scheduleRender();
      } else if (evt.type === 'tool_start') {
        if (thinkingDots.parentNode) thinkingDots.remove();
        toolCards.onToolStart(evt);
        appendSysLog(`TOOL ▶ ${evt.name}`);
        scrollChatToBottom();
      } else if (evt.type === 'tool_confirm_pending') {
        toolCards.onToolConfirmPending(evt);
        appendSysLog(`等待确认: ${evt.name}`, 'warn');
      } else if (evt.type === 'tool_result') {
        toolCards.onToolResult(evt);
        const statusTagText = evt.denied
          ? 'DENIED'
          : (evt.success ? `OK ${evt.durationMs || 0}ms` : `FAIL ${evt.durationMs || 0}ms`);
        appendSysLog(`TOOL ■ ${evt.name} (${statusTagText})`, evt.success ? 'info' : 'warn');
        sidebarCtrl?.refreshTasks(sessionId);
      } else if (evt.type === 'status' || evt.type === 'compaction') {
        appendSysLog(evt.message, evt.status === 'warning' ? 'warn' : 'info');
      } else if (evt.type === 'token_usage') {
        updateContextGauge(evt.tokenUsage);
      } else if (evt.type === 'interrupted') {
        if (thinkingDots.parentNode) thinkingDots.remove();
        currentAiText += `\n\n${evt.message || '[SYS] 请求已中断。'}`;
        flushRender();
      } else if (evt.type === 'error') {
        if (thinkingDots.parentNode) thinkingDots.remove();
        if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
        errorRendered = true;
        renderInlineErrorCard(aiDiv, mdBody, evt.message, retryPayload);
        appendSysLog(`ERR: ${evt.message}`, 'err');
      } else if (evt.type === 'done') {
        if (thinkingDots.parentNode) thinkingDots.remove();
        if (renderTimer) { clearTimeout(renderTimer); flushRender(); }
        enhanceThreatCards(mdBody);
        if (Array.isArray(evt.findings) && evt.findings.length > 0) {
          const existing = sessionFindingsMap.get(sessionId) || [];
          const merged = [...existing, ...evt.findings];
          sessionFindingsMap.set(sessionId, merged);
          updateThreatCounters(merged);
        }
        if (evt.tokenUsage) updateContextGauge(evt.tokenUsage);
        sidebarCtrl?.refreshSessions(sessionId);
        sidebarCtrl?.refreshTasks(sessionId);
        scrollChatToBottom();
      }
    }, { sessionId });

    if (res && res.success === false && !errorRendered) {
      if (thinkingDots.parentNode) thinkingDots.remove();
      errorRendered = true;
      renderInlineErrorCard(aiDiv, mdBody, res.error || '请求失败', retryPayload);
    }
  } catch (err) {
    if (thinkingDots.parentNode) thinkingDots.remove();
    if (!errorRendered) {
      errorRendered = true;
      renderInlineErrorCard(aiDiv, mdBody, err.message, retryPayload);
    }
  } finally {
    if (renderTimer) { clearTimeout(renderTimer); flushRender(); }
    isGenerating = false;
    btnStop?.classList.add('hidden');
    chatInput.focus();
  }
}

async function handleSelectWorkspace() {
  if (!window.prtsAPI?.selectWorkspace) return false;
  const res = await window.prtsAPI.selectWorkspace();
  if (res?.blocked) {
    appendSystemMessage(`[SYS] ${res.error}`);
    appendSysLog(res.error, 'warn');
    return false;
  }
  if (res && !res.canceled && res.path) {
    await window.prtsAPI.setSessionWorkspace(getActiveSessionId(), res.path);
    await initConfig();
    refreshTitlebarTelemetry();
    sidebarCtrl?.refreshFiles(res.path);
    if (hasWelcomeDeck()) {
      renderWelcomeDeck();
    } else {
      appendSystemMessage(`[SYS] 审计项目目录已切换至：${res.path}`);
    }
    appendSysLog(`WORKSPACE: ${res.path}`);
    return true;
  }
  return false;
}

async function analyzeLocalFilePaths(filePaths) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) return;
  for (const filePath of filePaths) {
    if (!filePath || !window.prtsAPI?.parseDroppedFile) continue;
    const baseName = filePath.split(/[\\/]/).pop() || filePath;
    appendSystemMessage(`[SYS] 正在本地安全解析并脱敏文件：${baseName}...`);
    const parsed = await window.prtsAPI.parseDroppedFile(filePath);
    if (!parsed.success) {
      appendSystemMessage(`[SYS] 解析失败 (${baseName})：${parsed.error}`);
      continue;
    }

    sidebarCtrl?.addUploadedFile({ name: parsed.name, path: parsed.path });
    const redactNote = parsed.redactedCount > 0
      ? `（本地已自动脱敏 ${parsed.redactedCount} 处敏感凭证）`
      : '';
    const prompt = `[SYSTEM_ACTION: FILE_UPLOAD]\n文件名: ${parsed.name}\n文件内容如下:\n---\n${parsed.content}\n---\n请对该文件进行安全审计与核心内容分析，如发现漏洞或配置风险请按 [THREAT] 格式报告。`;
    await submitPrompt(prompt, { displayText: `[文件] ${parsed.name} (${(parsed.size / 1024).toFixed(1)} KB) ${redactNote}` });
  }
}

async function handleAttachFiles() {
  if (!window.prtsAPI?.selectFiles) return;
  const res = await window.prtsAPI.selectFiles();
  if (!res || res.canceled || !res.paths?.length) return;
  await analyzeLocalFilePaths(res.paths);
}

async function handleCreateNewSession() {
  if (!window.prtsAPI?.createSession) return;
  const created = await window.prtsAPI.createSession();
  if (created?.id) await loadSessionView(created.id);
}

async function loadSessionView(sessionId) {
  setActiveSessionId(sessionId);
  if (!window.prtsAPI?.getSessionMessages) return;
  const data = await window.prtsAPI.getSessionMessages(sessionId);
  const msgs = data?.messages || [];
  const findings = data?.findings || [];
  sessionFindingsMap.set(sessionId, findings);
  updateThreatCounters(findings);

  if (msgs.length === 0) {
    renderWelcomeDeck();
  } else {
    chatHistory.innerHTML = '';
    for (const m of msgs) {
      if (m.role === 'user') {
        appendUserMessage(m.content);
      } else if (m.role === 'assistant') {
        const aiDiv = document.createElement('div');
        aiDiv.className = 'chat-msg ai';
        const mdBody = document.createElement('div');
        mdBody.className = 'markdown-body';
        mdBody.innerHTML = markedParse(m.content);
        enhanceThreatCards(mdBody);
        aiDiv.appendChild(mdBody);
        chatHistory.appendChild(aiDiv);
      }
    }
    scrollChatToBottom();
  }
  sidebarCtrl?.refreshSessions(sessionId);
  sidebarCtrl?.refreshTasks(sessionId);
}

// ── Initialization ─────────────────────────────────────────────
async function init() {
  const cfg = await initConfig();
  applyTheme(cfg.theme);
  setLowPowerMode(Boolean(cfg.lowPowerMode));

  if (window.prtsAPI?.onWindowFocusChange) {
    window.prtsAPI.onWindowFocusChange(({ active }) => {
      setWindowActive(active);
      setMonitorWindowActive(active);
    });
  }

  initBootSequence({ bootStage });
  initApprovalModals();

  // Synchronously paint the static HUD shell behind the opaque boot doors (ZERO IPC, ZERO layout during boot!)
  hudContainer.classList.remove('hidden');
  refreshTitlebarTelemetry();
  renderWelcomeDeck();

  let hudHydrated = false;
  const hydrateHudAfterBoot = async () => {
    if (hudHydrated) return;
    hudHydrated = true;

    const latestCfg = getConfig();
    const showMonitor = Boolean(latestCfg.showMonitorPanel);
    initSysMonitor({ initiallyVisible: showMonitor });
    if (tbToggleRight) tbToggleRight.classList.toggle('is-toggle-on', showMonitor);

    sidebarCtrl = initSidebar({
      onSelectFile: (filePath) => {
        const prefix = chatInput.value ? `${chatInput.value} ` : '';
        chatInput.value = `${prefix}请审计文件：${filePath}`;
        chatInput.style.height = 'auto';
        chatInput.style.height = `${Math.min(180, chatInput.scrollHeight)}px`;
        chatInput.focus();
      },
      onSelectWorkspace: handleSelectWorkspace,
      onSwitchSession: (id) => loadSessionView(id),
      onCreateSession: handleCreateNewSession,
      onDeleteSession: async (id) => {
        if (!window.prtsAPI?.deleteSession) return;
        await window.prtsAPI.deleteSession(id);
        await loadSessionView('default');
      },
    });

    await sidebarCtrl.refreshFiles();
    await loadSessionView('default');

    if (!particlesInitialized) {
      particlesInitialized = true;
      setTargetFps(24);
      setHudMode(true);
      initParticles(particleCanvas);
      startMainLoop();
      if (getConfig().lowPowerMode) setLowPowerMode(true);
    }
  };

  // Run all main-process IPC & reveal titlebar telemetry strictly AFTER doors have finished opening
  onEnter(STATES.SYSTEM_ONLINE, async () => {
    tbTelemetry?.classList.remove('hidden');
    tbPanelToggles?.classList.remove('hidden');
    await hydrateHudAfterBoot();
    chatInput.focus();
  });

  // Boot skip via button, stage click, or keyboard (Space/Enter/Escape while not yet SYSTEM_ONLINE)
  btnSkipBoot?.addEventListener('click', (e) => {
    e.stopPropagation();
    skipBootSequence();
  });
  bootStage?.addEventListener('click', () => {
    if (!is(STATES.SYSTEM_ONLINE)) skipBootSequence();
  });
  document.addEventListener('keydown', (e) => {
    if (!is(STATES.SYSTEM_ONLINE) && (e.code === 'Space' || e.key === 'Enter' || e.key === 'Escape')) {
      e.preventDefault();
      skipBootSequence();
      return;
    }
    if (e.key === 'Escape') {
      configModal?.classList.add('hidden');
      helpModal?.classList.add('hidden');
    }
  });

  // ── Chat History Event Delegation (Safe External Links + Copy Code Button) ──
  chatHistory.addEventListener('click', (e) => {
    const link = e.target.closest('a[href]');
    if (link) {
      e.preventDefault();
      window.prtsAPI?.openExternal(link.getAttribute('href'));
      return;
    }
    const copyBtn = e.target.closest('.btn-copy-code');
    if (copyBtn) {
      const codeEl = copyBtn.closest('.code-block-wrap')?.querySelector('pre code');
      if (codeEl && navigator.clipboard) {
        navigator.clipboard.writeText(codeEl.textContent || '').then(() => {
          copyBtn.textContent = '已复制';
          setTimeout(() => { copyBtn.textContent = '复制'; }, 1400);
        }).catch(() => {});
      }
    }
  });

  // ── Chat Input (IME-safe + Shift+Enter newline + Up/Down history + Send button) ──
  const triggerSendFromInput = () => {
    const text = chatInput.value.trim();
    if (!text) return;
    chatInput.value = '';
    chatInput.style.height = 'auto';
    submitPrompt(text);
  };

  chatInput.addEventListener('input', () => {
    chatInput.style.height = 'auto';
    chatInput.style.height = `${Math.min(180, chatInput.scrollHeight)}px`;
  });

  chatInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      triggerSendFromInput();
      return;
    }

    if (e.key === 'ArrowUp' && !chatInput.value.includes('\n') && commandHistory.length > 0) {
      if (historyCursor > 0) {
        e.preventDefault();
        historyCursor--;
        chatInput.value = commandHistory[historyCursor];
      }
    } else if (e.key === 'ArrowDown' && !chatInput.value.includes('\n') && commandHistory.length > 0) {
      if (historyCursor < commandHistory.length - 1) {
        e.preventDefault();
        historyCursor++;
        chatInput.value = commandHistory[historyCursor];
      } else if (historyCursor === commandHistory.length - 1) {
        historyCursor = commandHistory.length;
        chatInput.value = '';
      }
    }
  });

  btnSend?.addEventListener('click', triggerSendFromInput);
  btnAttachFile?.addEventListener('click', handleAttachFiles);
  btnQuickNewSession?.addEventListener('click', handleCreateNewSession);
  btnStop?.addEventListener('click', () => abortCurrent());

  btnClear?.addEventListener('click', async () => {
    const sid = getActiveSessionId();
    await clearHistory(sid);
    sessionFindingsMap.set(sid, []);
    updateThreatCounters([]);
    renderWelcomeDeck();
    appendSysLog('已清空当前对话记录。');
  });

  // ── Export Audit Report Buttons ────────────────────────────
  document.getElementById('btn-export-md')?.addEventListener('click', async () => {
    const res = await window.prtsAPI?.exportAuditReport(getActiveSessionId(), 'markdown');
    if (res?.success) appendSystemMessage(`[SYS] Markdown 审计报告已导出：${res.path}`);
  });
  document.getElementById('btn-export-sarif')?.addEventListener('click', async () => {
    const res = await window.prtsAPI?.exportAuditReport(getActiveSessionId(), 'sarif');
    if (res?.success) appendSystemMessage(`[SYS] SARIF 2.1.0 审计报告已导出：${res.path}`);
  });

  // ── Titlebar Controls ──────────────────────────────────────
  tbWorkspace?.addEventListener('click', handleSelectWorkspace);
  tbModel?.addEventListener('click', openConfigModal);
  tbRedact?.addEventListener('click', openConfigModal);
  tbHelp?.addEventListener('click', openHelpModal);

  tbTheme?.addEventListener('click', async () => {
    const next = getConfig().theme === 'babel-amber' ? 'rhodes-cyan' : 'babel-amber';
    await saveConfig({ theme: next });
    applyTheme(next);
  });

  const leftSidebar = document.getElementById('left-sidebar');
  const rightPanel = document.getElementById('sys-monitor-panel');
  tbToggleLeft?.addEventListener('click', () => {
    const isNowVisible = !leftSidebar?.classList.toggle('collapsed');
    tbToggleLeft.classList.toggle('is-toggle-on', isNowVisible);
  });
  tbToggleRight?.addEventListener('click', async () => {
    if (!rightPanel) return;
    const isNowVisible = !rightPanel.classList.toggle('collapsed');
    tbToggleRight.classList.toggle('is-toggle-on', isNowVisible);
    setMonitorVisible(isNowVisible);
    await saveConfig({ showMonitorPanel: isNowVisible });
  });

  // ── Help Modal ─────────────────────────────────────────────
  btnHelpClose?.addEventListener('click', () => helpModal?.classList.add('hidden'));
  document.querySelector('[data-close-modal="help-modal"]')?.addEventListener('click', () => {
    helpModal?.classList.add('hidden');
  });
  helpModal?.querySelectorAll('[data-help-prompt]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      helpModal.classList.add('hidden');
      if (btn.dataset.needsWorkspace === 'true' && !getConfig().workspaceRoot) {
        const picked = await handleSelectWorkspace();
        if (!picked) return;
      }
      submitPrompt(btn.dataset.helpPrompt);
    });
  });

  // ── Config Modal ───────────────────────────────────────────
  btnConfig?.addEventListener('click', openConfigModal);
  btnCancel?.addEventListener('click', () => configModal.classList.add('hidden'));
  document.querySelector('[data-close-modal="config-modal"]')?.addEventListener('click', () => {
    configModal.classList.add('hidden');
  });

  configMaxSteps?.addEventListener('input', () => {
    syncMaxStepsDisplay(configMaxSteps.value);
  });

  configProvider.addEventListener('change', () => {
    const preset = PROVIDER_PRESETS[configProvider.value];
    if (preset && configProvider.value !== 'Custom') {
      configUrl.value = preset.url;
      configModel.value = preset.model;
    }
  });

  btnApply.addEventListener('click', async () => {
    const lowPower = Boolean(configLowPower?.checked);
    const maxSteps = Math.min(60, Math.max(10, Math.round(Number(configMaxSteps?.value) || 25)));
    await saveConfig({
      provider: configProvider.value,
      url: configUrl.value.trim(),
      apiKey: configKey.value.trim(),
      model: configModel.value.trim(),
      maxSteps,
      theme: configTheme.value,
      redactSecrets: configRedact.checked,
      skipBootAnimation: configSkipBoot.checked,
      lowPowerMode: lowPower,
    });
    setLowPowerMode(lowPower);
    configModal.classList.add('hidden');
    refreshTitlebarTelemetry();
    if (hasWelcomeDeck()) {
      renderWelcomeDeck();
    } else {
      appendSystemMessage(`[SYS] 模型与系统配置已加密保存（单轮最大步数：${maxSteps} 步）。`);
    }
  });

  // ── Drag & Drop Files (Main Process Safe Parsing + Redaction + Full UI Stream) ──
  const dragOverlay = document.getElementById('drag-overlay');
  document.addEventListener('dragover', (e) => {
    e.preventDefault();
    dragOverlay.classList.remove('hidden');
  });
  dragOverlay.addEventListener('dragleave', () => dragOverlay.classList.add('hidden'));
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragOverlay.classList.add('hidden');

    const files = Array.from(e.dataTransfer?.files || []);
    const paths = [];
    for (const file of files) {
      const filePath = window.prtsAPI?.getPathForFile?.(file) || '';
      if (!filePath) {
        appendSystemMessage(`[SYS] 无法获取文件本地路径：${file.name}`);
      } else {
        paths.push(filePath);
      }
    }
    await analyzeLocalFilePaths(paths);
  });

  // ── Horizontal Sidebar Resizer ─────────────────────────────
  const hResizer = document.querySelector('.resizer-horizontal');
  hResizer?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftSidebar.offsetWidth;
    hResizer.classList.add('active');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (me) => {
      const newW = startW + me.clientX - startX;
      if (newW > 180 && newW < window.innerWidth * 0.38) {
        leftSidebar.style.width = `${newW}px`;
      }
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      hResizer.classList.remove('active');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  // ── Window Controls & Stateful Auto-Updater ────────────────
  if (window.prtsAPI) {
    document.getElementById('btn-min')?.addEventListener('click', () => window.prtsAPI.minimize());
    document.getElementById('btn-max')?.addEventListener('click', () => window.prtsAPI.toggleMaximize());
    document.getElementById('btn-close')?.addEventListener('click', () => window.prtsAPI.close());

    btnUpdate?.addEventListener('click', async () => {
      if (updateState === 'ready') {
        window.prtsAPI.quitAndInstall();
        return;
      }
      if (updateState === 'checking' || updateState === 'downloading') return;
      updateState = 'checking';
      appendSystemMessage('[SYS] 正在检查 GitHub Releases 更新...');
      const result = await window.prtsAPI.checkForUpdate();
      if (result?.status === 'dev-mode') {
        updateState = 'idle';
        appendSystemMessage('[SYS] 开发模式，跳过更新检查。');
      } else if (result?.status === 'error') {
        updateState = 'idle';
        appendSystemMessage(`[SYS] 更新检查失败：${result.message}`);
      }
    });

    window.prtsAPI.onUpdateStatus((data) => {
      if (data.status === 'available') {
        updateState = 'downloading';
        appendSystemMessage(`[SYS] 发现新版本 v${data.version}，正在下载...`);
        window.prtsAPI.startDownload();
      } else if (data.status === 'downloading') {
        if (btnUpdate) btnUpdate.textContent = `下载中 ${data.percent || 0}%`;
      } else if (data.status === 'downloaded') {
        updateState = 'ready';
        appendSystemMessage(`[SYS] 更新已下载完成 (v${data.version})，点击「重启安装更新」立即生效。`);
        if (btnUpdate) btnUpdate.textContent = '重启安装更新';
      } else if (data.status === 'up-to-date') {
        updateState = 'idle';
        appendSystemMessage('[SYS] 当前已是最新版本。');
      } else if (data.status === 'error') {
        updateState = 'idle';
        appendSystemMessage(`[SYS] 更新异常：${data.message}`);
      }
    });
  }

  // Kick off 2.3s GPU-composited Seam boot ONLY after Electron confirms window is physically shown on screen
  const beginBoot = () => {
    if (!is(STATES.IDLE)) return;
    if (cfg.skipBootAnimation) {
      skipBootSequence();
    } else {
      transition(STATES.BOOTING);
      startBootSequence();
    }
  };

  if (window.prtsAPI?.isWindowShown && window.prtsAPI?.onWindowShown) {
    const alreadyShown = await window.prtsAPI.isWindowShown().catch(() => true);
    if (alreadyShown) {
      requestAnimationFrame(() => beginBoot());
    } else {
      let unsub = () => {};
      const fallbackTimer = setTimeout(() => {
        unsub();
        beginBoot();
      }, 1500);
      unsub = window.prtsAPI.onWindowShown(() => {
        clearTimeout(fallbackTimer);
        unsub();
        requestAnimationFrame(() => beginBoot());
      });
    }
  } else {
    beginBoot();
  }
}

init();
