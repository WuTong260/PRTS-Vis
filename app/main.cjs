const { app, BrowserWindow, session, ipcMain, dialog, shell, safeStorage, nativeTheme } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

let autoUpdater = null;
let si = null;
let mammoth = null;
let mainWin = null;
let mainWinShown = false;
let configModulesPromise = null;
let coreModulesPromise = null;

// Cached hardware telemetry to avoid spawning WMI/nvidia-smi every 2s on Windows
let staticSpecsCache = null;
let slowHardwareCache = {
  updatedAt: 0,
  gpu: { name: 'N/A', utilization: 0, memory: 0, temperature: 0 },
  temperature: 0,
};
const SLOW_HW_TTL_MS = 6000;

// Pending interactive confirmations (Renderer tactical modal -> Main arbitration)
const pendingConfirms = new Map();
const pendingQuestions = new Map();

function getSystemInfo() {
  if (!si) si = require('systeminformation');
  return si;
}

function getMammoth() {
  if (!mammoth) {
    try {
      mammoth = require('mammoth');
    } catch {
      mammoth = null;
    }
  }
  return mammoth;
}

/**
 * Lightweight config-only loader (configStore + redactor) so startup never blocks
 * on importing all 19 audit tools from app.asar during the boot animation.
 */
async function loadConfigModules() {
  if (!configModulesPromise) {
    configModulesPromise = (async () => {
      const rootDir = path.join(__dirname, '..');
      const configMod = await import(pathToFileURL(path.join(rootDir, 'src', 'main', 'configStore.js')).href);
      const redactorMod = await import(pathToFileURL(path.join(rootDir, 'src', 'core', 'redactor.js')).href);
      configMod.setSafeStorage(safeStorage);
      return { configMod, redactorMod };
    })();
  }
  return configModulesPromise;
}

/**
 * Lazy-load heavy ESM core modules (AgentEngine + 19 tools + TodoWriteTool).
 */
async function loadCoreModules() {
  if (!coreModulesPromise) {
    coreModulesPromise = (async () => {
      const rootDir = path.join(__dirname, '..');
      const [{ configMod, redactorMod }, kernelMod, todoMod] = await Promise.all([
        loadConfigModules(),
        import(pathToFileURL(path.join(rootDir, 'src', 'js', 'agentKernel.js')).href),
        import(pathToFileURL(path.join(rootDir, 'src', 'js', 'tools', 'tools', 'TodoWriteTool.js')).href),
      ]);

      // Connect ToolExecutor to in-HUD Tactical Approval Modal (fallback to native dialog only if window unavailable)
      kernelMod.toolExecutor.setConfirmHandler(async (payload) => {
        if (!mainWin || mainWin.isDestroyed()) {
          return { approved: false, reason: 'No active window for confirmation' };
        }
        const requestId = `confirm_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            pendingConfirms.delete(requestId);
            resolve({ approved: false, reason: 'Confirmation timed out (60s)' });
          }, 60000);

          pendingConfirms.set(requestId, (decision) => {
            clearTimeout(timer);
            pendingConfirms.delete(requestId);
            resolve(decision || { approved: false, reason: 'User cancelled' });
          });

          mainWin.webContents.send('tool-confirm-request', {
            requestId,
            ...payload,
          });
        });
      });

      return { kernelMod, configMod, redactorMod, todoMod };
    })();
  }
  return coreModulesPromise;
}

function setupPermissions() {
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, permission, callback) => {
      const allowed = ['clipboard-sanitized-write'];
      callback(allowed.includes(permission));
    }
  );
}

function createWindow() {
  // Force dark native Win32 DWM surface so Windows 11 never paints #F3F3F3 Light Mode backdrop before Frame 0
  nativeTheme.themeSource = 'dark';
  mainWinShown = false;

  mainWin = new BrowserWindow({
    width: 1360,
    height: 840,
    minWidth: 720,
    minHeight: 540,
    frame: false,
    autoHideMenuBar: true,
    resizable: true,
    backgroundColor: '#0B0E14',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: true,
    },
  });

  // Prevent renderer from spawning arbitrary new windows or navigating away
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        shell.openExternal(parsed.toString());
      }
    } catch {}
    return { action: 'deny' };
  });

  mainWin.webContents.on('will-navigate', (event, targetUrl) => {
    if (isDev && (targetUrl.startsWith('http://localhost:5173') || targetUrl.startsWith('http://127.0.0.1:5173'))) return;
    event.preventDefault();
  });

  const revealWindow = () => {
    if (mainWinShown || !mainWin || mainWin.isDestroyed()) return;
    mainWinShown = true;
    mainWin.show();
    mainWin.focus();
    setTimeout(() => {
      if (mainWin && !mainWin.isDestroyed()) {
        mainWin.webContents.send('window-shown');
      }
    }, 40);
  };

  // Strictly wait for ready-to-show (first painted dark frame) instead of did-finish-load
  mainWin.once('ready-to-show', revealWindow);
  setTimeout(revealWindow, 3500);

  mainWin.webContents.on('did-fail-load', (_event, errorCode, errorDesc, validatedURL) => {
    console.error(`[MAIN] Failed to load ${validatedURL}: (${errorCode}) ${errorDesc}`);
    if (isDev && (validatedURL.startsWith('http://localhost:5173') || validatedURL.startsWith('http://127.0.0.1:5173'))) {
      const distHtml = path.join(__dirname, '..', 'dist', 'index.html');
      if (fs.existsSync(distHtml)) {
        mainWin.loadFile(distHtml);
      }
    }
  });

  mainWin.webContents.on('preload-error', (_event, preloadPath, err) => {
    console.error(`[MAIN] Preload error in ${preloadPath}:`, err);
  });

  const emitFocusState = (active) => {
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send('window-focus-change', { active });
    }
  };
  mainWin.on('focus', () => emitFocusState(true));
  mainWin.on('restore', () => emitFocusState(true));
  mainWin.on('blur', () => emitFocusState(false));
  mainWin.on('minimize', () => emitFocusState(false));

  mainWin.on('closed', () => {
    mainWin = null;
  });

  if (isDev && process.env.PRTS_USE_DIST !== '1') {
    mainWin.loadURL('http://127.0.0.1:5173');
  } else {
    mainWin.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  return mainWin;
}

// ── Window Controls ────────────────────────────────────────────
ipcMain.handle('is-window-shown', () => mainWinShown);
ipcMain.on('window-min', () => { BrowserWindow.getFocusedWindow()?.minimize(); });
ipcMain.on('window-max', () => {
  const w = BrowserWindow.getFocusedWindow();
  if (w) (w.isMaximized() ? w.unmaximize() : w.maximize());
});
ipcMain.on('window-close', () => { BrowserWindow.getFocusedWindow()?.close(); });

// ── External Links (Strict Protocol Whitelist) ─────────────────
ipcMain.handle('open-external', async (_event, rawUrl) => {
  try {
    const parsed = new URL(String(rawUrl || ''));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Blocked non-HTTP(S) protocol' };
    }
    await shell.openExternal(parsed.toString());
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ── In-HUD Approval & AskUserQuestion Responses ────────────────
ipcMain.on('tool-confirm-response', (_event, { requestId, decision }) => {
  const resolver = pendingConfirms.get(requestId);
  if (resolver) resolver(decision);
});

ipcMain.on('ask-question-response', (_event, { requestId, answers }) => {
  const resolver = pendingQuestions.get(requestId);
  if (resolver) resolver({ answers });
});

// ── Hardware Telemetry (Static + Cached Dynamic Split) ─────────
async function collectStaticSpecs() {
  if (staticSpecsCache) return staticSpecsCache;

  let ipAddress = 'OFFLINE';
  const nets = os.networkInterfaces();
  for (const key of Object.keys(nets)) {
    const ifaces = nets[key] || [];
    for (const iface of ifaces) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ipAddress = iface.address;
        break;
      }
    }
    if (ipAddress !== 'OFFLINE') break;
  }

  let gpuName = 'N/A';
  try {
    const graphics = await getSystemInfo().graphics();
    if (graphics.controllers && graphics.controllers.length > 0) {
      const realGpu = graphics.controllers.find(
        (g) => g.vendor && !/oray|virtual|placeholder/i.test(g.vendor) && g.model !== 'Unknown GPU'
      ) || graphics.controllers[0];
      gpuName = realGpu.model || 'Unknown GPU';
    }
  } catch {}

  const cpus = os.cpus();
  staticSpecsCache = {
    platform: os.platform(),
    hostname: os.hostname(),
    uptime: os.uptime(),
    cpuModel: cpus[0]?.model || 'Unknown CPU',
    cores: cpus.length,
    arch: os.arch(),
    release: os.release(),
    electronVer: process.versions.electron,
    nodeVer: process.versions.node,
    ipAddress,
    gpuName,
    totalMem: os.totalmem(),
  };
  return staticSpecsCache;
}

async function collectDynamicStats() {
  const sysInfo = getSystemInfo();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  let cpuUsage = 0;
  try {
    const load = await sysInfo.currentLoad();
    cpuUsage = Math.round(load.currentLoad || 0);
  } catch {}

  const now = Date.now();
  if (now - slowHardwareCache.updatedAt > SLOW_HW_TTL_MS) {
    let gpuInfo = { ...slowHardwareCache.gpu };
    let temperature = slowHardwareCache.temperature;
    try {
      const graphics = await sysInfo.graphics();
      if (graphics.controllers && graphics.controllers.length > 0) {
        const realGpu = graphics.controllers.find(
          (g) => g.vendor && !/oray|virtual|placeholder/i.test(g.vendor) && g.model !== 'Unknown GPU'
        ) || graphics.controllers[0];
        gpuInfo = {
          name: realGpu.model || 'Unknown GPU',
          utilization: realGpu.utilizationGpu || 0,
          memory: realGpu.memoryTotal || 0,
          temperature: realGpu.temperatureGpu || 0,
        };
        temperature = realGpu.temperatureGpu || temperature;
      }
    } catch {}

    try {
      const cpuTemp = await sysInfo.cpuTemperature();
      if (cpuTemp && cpuTemp.main != null && cpuTemp.main > 0) {
        temperature = cpuTemp.main;
      }
    } catch {}

    slowHardwareCache = { updatedAt: now, gpu: gpuInfo, temperature };
  }

  return {
    cpu: cpuUsage,
    totalMem,
    freeMem,
    usedMem,
    ramPercent: totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0,
    gpu: slowHardwareCache.gpu,
    temperature: slowHardwareCache.temperature,
    uptime: os.uptime(),
  };
}

ipcMain.handle('get-static-specs', collectStaticSpecs);
ipcMain.handle('get-dynamic-stats', collectDynamicStats);
ipcMain.handle('get-sys-stats', async () => {
  const [specs, dyn] = await Promise.all([collectStaticSpecs(), collectDynamicStats()]);
  return { ...specs, ...dyn };
});

// ── Secure Config Sync ─────────────────────────────────────────
function isAppInstallDir(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  if (!app.isPackaged) return false;

  const normalize = (p) => {
    const resolved = path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };

  const target = normalize(dirPath);
  const blockedRoots = [
    path.dirname(process.execPath),
    app.getAppPath(),
    process.resourcesPath,
  ].filter(Boolean).map(normalize);

  return blockedRoots.some((root) => target === root || target.startsWith(root + path.sep));
}

function resolveSafeWorkspace(candidate) {
  if (!candidate || typeof candidate !== 'string') return '';
  const trimmed = candidate.trim();
  if (!trimmed) return '';
  if (isAppInstallDir(trimmed)) return '';
  try {
    const stat = fs.statSync(trimmed);
    if (!stat.isDirectory()) return '';
    return path.resolve(trimmed);
  } catch {
    return '';
  }
}

ipcMain.handle('load-config', async () => {
  try {
    const { configMod, redactorMod } = await loadConfigModules();
    const cfg = configMod.loadStoredConfig();
    const safeWorkspace = resolveSafeWorkspace(cfg.workspaceRoot);
    return {
      success: true,
      config: {
        ...cfg,
        workspaceRoot: safeWorkspace,
        hasApiKey: Boolean(cfg.apiKey),
        apiKeyMasked: cfg.apiKey ? redactorMod.maskSecret(cfg.apiKey) : '',
        // Never leak raw secret into renderer storage; renderer sends new apiKey only when modified
        apiKey: '',
      },
    };
  } catch (e) {
    return { success: false, error: e.message, config: null };
  }
});

ipcMain.handle('save-config', async (_event, incoming) => {
  try {
    const { configMod, redactorMod } = await loadConfigModules();
    const existing = configMod.loadStoredConfig();
    const toSave = { ...incoming };
    // Preserve existing apiKey if renderer submitted empty string (unchanged)
    if (!toSave.apiKey && existing.apiKey && !toSave.clearApiKey) {
      toSave.apiKey = existing.apiKey;
    }
    delete toSave.clearApiKey;
    delete toSave.hasApiKey;
    delete toSave.apiKeyMasked;

    const saved = configMod.saveStoredConfig(toSave);
    return {
      success: true,
      config: {
        ...saved,
        hasApiKey: Boolean(saved.apiKey),
        apiKeyMasked: saved.apiKey ? redactorMod.maskSecret(saved.apiKey) : '',
        apiKey: '',
      },
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// ── Workspace & Safe File Parsing ──────────────────────────────
const IGNORED_TREE_DIRS = new Set(['node_modules', '.git', 'dist', 'release', '.venv', '__pycache__']);
const BINARY_EXT_RE = /\.(exe|dll|so|dylib|pak|bin|dat|asar|pdb|ico|png|jpg|jpeg|gif|webp|woff2?|ttf|zip|tar|gz|7z|pdf)$/i;

ipcMain.handle('select-workspace', async () => {
  if (!mainWin) return { canceled: true };
  const result = await dialog.showOpenDialog(mainWin, {
    title: '选择要审计的项目文件夹',
    properties: ['openDirectory'],
  });
  if (result.canceled || !result.filePaths.length) return { canceled: true };
  const selected = result.filePaths[0];
  if (isAppInstallDir(selected)) {
    return {
      canceled: false,
      blocked: true,
      error: '不能将 PRTS-Vis 程序自身的安装目录设为审计工作区，请选择您的目标项目文件夹。',
    };
  }
  try {
    const { configMod } = await loadCoreModules();
    configMod.saveStoredConfig({ workspaceRoot: selected });
  } catch {}
  return { canceled: false, blocked: false, path: selected };
});

ipcMain.handle('select-files', async () => {
  if (!mainWin) return { canceled: true, paths: [] };
  const result = await dialog.showOpenDialog(mainWin, {
    title: '选择待审计的文件（支持代码、配置、日志、Word 文档）',
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled || !result.filePaths.length) return { canceled: true, paths: [] };
  return { canceled: false, paths: result.filePaths };
});

ipcMain.handle('list-workspace-files', async (_event, dirPath) => {
  try {
    const { configMod } = await loadCoreModules();
    const cfg = configMod.loadStoredConfig();
    const rootDir = resolveSafeWorkspace(dirPath || cfg.workspaceRoot);
    if (!rootDir) {
      return { success: true, unmounted: true, rootDir: '', items: [] };
    }
    const entries = await fsp.readdir(rootDir, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (IGNORED_TREE_DIRS.has(entry.name)) continue;
      const fullPath = path.join(rootDir, entry.name);
      let size = 0;
      if (entry.isFile()) {
        try { size = (await fsp.stat(fullPath)).size; } catch {}
      }
      items.push({
        name: entry.name,
        path: fullPath,
        isDir: entry.isDirectory(),
        isBinary: !entry.isDirectory() && BINARY_EXT_RE.test(entry.name),
        size,
      });
    }
    items.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
    return { success: true, unmounted: false, rootDir, items: items.slice(0, 120) };
  } catch (e) {
    return { success: false, unmounted: false, error: e.message, items: [] };
  }
});

ipcMain.handle('parse-file', async (_event, filePath) => {
  try {
    if (!filePath || typeof filePath !== 'string') {
      return { success: false, error: '无效的文件路径' };
    }
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) return { success: false, error: '目标不是普通文件' };
    if (stat.size === 0) return { success: false, error: '文件为空' };
    if (stat.size > 2 * 1024 * 1024) return { success: false, error: '文件过大 (>2MB)' };

    const fileName = path.basename(filePath);
    const isDocx = /\.docx$/i.test(fileName);
    const isLegacyDoc = /\.doc$/i.test(fileName) && !isDocx;
    if (isLegacyDoc) {
      return { success: false, error: '暂不支持旧版 .doc，请转换为 .docx 后重试' };
    }

    let rawText = '';
    if (isDocx) {
      const m = getMammoth();
      if (!m) return { success: false, error: 'Word 解析引擎 (mammoth) 未就绪' };
      const buf = await fsp.readFile(filePath);
      const extracted = await m.extractRawText({ buffer: buf });
      rawText = extracted.value || '';
    } else {
      const buf = await fsp.readFile(filePath);
      // Reject binary files (null byte check)
      const checkLen = Math.min(buf.length, 4096);
      for (let i = 0; i < checkLen; i++) {
        if (buf[i] === 0) {
          return { success: false, error: '检测到二进制文件，暂不支持直接文本解析' };
        }
      }
      rawText = buf.toString('utf8');
    }

    const { configMod, redactorMod } = await loadCoreModules();
    const cfg = configMod.loadStoredConfig();
    const redacted = cfg.redactSecrets !== false
      ? redactorMod.redactText(rawText, { enabled: true })
      : { text: rawText, redactedCount: 0, types: [] };

    return {
      success: true,
      name: fileName,
      path: filePath,
      size: stat.size,
      content: redacted.text.slice(0, 12000),
      truncated: redacted.text.length > 12000,
      redactedCount: redacted.redactedCount,
      redactedTypes: redacted.types,
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// ── Unified Agent Engine IPC ───────────────────────────────────
ipcMain.handle('agent-list-sessions', async () => {
  const { kernelMod, configMod } = await loadCoreModules();
  const cfg = configMod.loadStoredConfig();
  const ws = resolveSafeWorkspace(cfg.workspaceRoot);
  if (kernelMod.sessionManager.list().length === 0) {
    kernelMod.sessionManager.getOrCreate('default', {
      title: '主审计会话',
      cwd: ws,
      workspaceRoot: ws,
    });
  }
  return kernelMod.sessionManager.list();
});

ipcMain.handle('agent-create-session', async (_event, options = {}) => {
  const { kernelMod, configMod } = await loadCoreModules();
  const cfg = configMod.loadStoredConfig();
  const ws = resolveSafeWorkspace(options.cwd || cfg.workspaceRoot);
  const sess = kernelMod.sessionManager.create({ ...options, cwd: ws, workspaceRoot: ws });
  return sess.toSummary();
});

ipcMain.handle('agent-delete-session', async (_event, sessionId) => {
  const { kernelMod } = await loadCoreModules();
  kernelMod.sessionManager.delete(sessionId);
  return { ok: true };
});

ipcMain.handle('agent-get-messages', async (_event, sessionId) => {
  const { kernelMod } = await loadCoreModules();
  const sess = kernelMod.sessionManager.get(sessionId);
  if (!sess) return { messages: [], findings: [], cwd: '' };
  return {
    messages: sess.messages.filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content)),
    findings: sess.findings,
    cwd: sess.cwd || '',
  };
});

ipcMain.handle('agent-get-todos', async (_event, sessionId) => {
  const { todoMod } = await loadCoreModules();
  return todoMod.getCurrentTodos(sessionId || 'default');
});

ipcMain.handle('agent-set-workspace', async (_event, { sessionId, workspacePath }) => {
  const { kernelMod } = await loadCoreModules();
  const safePath = resolveSafeWorkspace(workspacePath);
  const sess = kernelMod.sessionManager.getOrCreate(sessionId || 'default');
  if (safePath) sess.setWorkspace(safePath);
  return sess.toSummary();
});

ipcMain.handle('agent-send-message', async (_event, { sessionId, text, options = {} }) => {
  const { kernelMod, configMod } = await loadCoreModules();
  const cfg = configMod.loadStoredConfig();
  const ws = resolveSafeWorkspace(options.cwd || cfg.workspaceRoot);

  const askQuestionHandler = async (payload) => {
    if (!mainWin || mainWin.isDestroyed()) return { answers: {} };
    const requestId = `ask_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingQuestions.delete(requestId);
        resolve({ answers: {} });
      }, 120000);
      pendingQuestions.set(requestId, (ans) => {
        clearTimeout(timer);
        pendingQuestions.delete(requestId);
        resolve(ans);
      });
      mainWin.webContents.send('ask-question-request', { requestId, ...payload });
    });
  };

  try {
    const result = await kernelMod.agentEngine.run({
      sessionId: sessionId || 'default',
      text,
      context: { cwd: ws, workspaceRoot: ws, askQuestionHandler },
      onEvent: (evt) => {
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.webContents.send('agent-event', evt);
        }
      },
    });
    return { success: true, ...result };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('agent-abort', async (_event, { sessionId }) => {
  const { kernelMod } = await loadCoreModules();
  kernelMod.agentEngine.abort(sessionId || 'default');
  return { ok: true };
});

ipcMain.handle('agent-clear', async (_event, { sessionId }) => {
  const { kernelMod } = await loadCoreModules();
  kernelMod.agentEngine.clear(sessionId || 'default');
  return { ok: true };
});

ipcMain.handle('agent-export-report', async (_event, { sessionId, format = 'markdown' }) => {
  if (!mainWin) return { success: false, error: 'No active window' };
  const extMap = { markdown: 'md', html: 'html', sarif: 'sarif.json' };
  const ext = extMap[format] || 'md';
  const saveRes = await dialog.showSaveDialog(mainWin, {
    title: '导出 PRTS-Vis 安全审计报告',
    defaultPath: `prts-audit-report-${new Date().toISOString().slice(0, 10)}.${ext}`,
    filters: [
      { name: 'Markdown Report', extensions: ['md'] },
      { name: 'HTML Tactical Report', extensions: ['html'] },
      { name: 'SARIF 2.1.0', extensions: ['json', 'sarif'] },
    ],
  });
  if (saveRes.canceled || !saveRes.filePath) return { canceled: true };

  const { kernelMod } = await loadCoreModules();
  const sess = kernelMod.sessionManager.get(sessionId || 'default');
  const exportTool = kernelMod.toolRegistry.get('export_audit_report');
  return exportTool.call(
    { output_path: saveRes.filePath, format },
    {
      context: {
        sessionId: sessionId || 'default',
        cwd: path.dirname(saveRes.filePath),
        workspaceRoot: path.dirname(saveRes.filePath),
        allowOutsideWorkspace: true, // Explicit user SaveDialog destination
        sessionFindings: sess?.findings || [],
      },
    }
  );
});

// ── Auto-Updater (Fixed electron-updater Singleton & GitHub Releases) ──
function setupAutoUpdater(win) {
  if (isDev || !win) return;

  try {
    const updaterPkg = require('electron-updater');
    autoUpdater = updaterPkg.autoUpdater;
  } catch (e) {
    console.error('[MAIN] Failed to load electron-updater:', e.message);
    return;
  }

  autoUpdater.autoDownload = false;
  autoUpdater.setFeedURL({
    provider: 'github',
    owner: 'WuTong260',
    repo: 'PRTS-Vis',
  });

  autoUpdater.on('update-available', (info) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', { status: 'available', version: info.version });
    }
  });

  autoUpdater.on('download-progress', (progress) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', { status: 'downloading', percent: Math.round(progress.percent || 0) });
    }
  });

  autoUpdater.on('update-downloaded', (info) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', { status: 'downloaded', version: info.version });
    }
  });

  autoUpdater.on('error', (err) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', { status: 'error', message: err.message });
    }
  });

  autoUpdater.on('update-not-available', () => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', { status: 'up-to-date' });
    }
  });

  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 5000);
}

ipcMain.handle('check-for-update', async () => {
  if (isDev) return { status: 'dev-mode' };
  if (!autoUpdater) return { status: 'error', message: 'Auto-updater unavailable' };
  try {
    const result = await Promise.race([
      autoUpdater.checkForUpdates(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('检查更新超时，请稍后重试')), 15000)),
    ]);
    return { status: 'checked', version: result?.updateInfo?.version || null };
  } catch (e) {
    return { status: 'error', message: e.message };
  }
});

ipcMain.on('start-download', () => {
  if (!isDev && autoUpdater) {
    autoUpdater.downloadUpdate().catch(() => {});
  }
});

ipcMain.on('quit-and-install', () => {
  if (autoUpdater) autoUpdater.quitAndInstall();
});

app.whenReady().then(() => {
  setupPermissions();
  const win = createWindow();
  setupAutoUpdater(win);
});

app.on('window-all-closed', () => {
  app.quit();
});
