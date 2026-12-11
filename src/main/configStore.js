/**
 * Node / Electron Main Config Store - Secure config persistence with optional Electron safeStorage
 * @module main/configStore
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const PROVIDER_PRESETS = {
  OpenAI: {
    url: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o',
    requiresKey: true,
  },
  DeepSeek: {
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-chat',
    requiresKey: true,
  },
  SiliconFlow: {
    url: 'https://api.siliconflow.cn/v1/chat/completions',
    model: 'deepseek-ai/DeepSeek-V3',
    requiresKey: true,
  },
  Ollama: {
    url: 'http://127.0.0.1:11434/v1/chat/completions',
    model: 'qwen2.5-coder:14b',
    requiresKey: false,
  },
  LMStudio: {
    url: 'http://127.0.0.1:1234/v1/chat/completions',
    model: 'local-model',
    requiresKey: false,
  },
  Custom: {
    url: '',
    model: '',
    requiresKey: true,
  },
};

export const DEFAULT_CONFIG = {
  provider: 'Custom',
  url: '',
  apiKey: '',
  model: '',
  redactSecrets: true,
  skipBootAnimation: false,
  lowPowerMode: false,
  showMonitorPanel: false,
  maxSteps: 25,
  theme: 'rhodes-cyan',
  workspaceRoot: '',
};

export function normalizeMaxSteps(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_CONFIG.maxSteps;
  return Math.min(60, Math.max(10, Math.round(n)));
}

const CONFIG_DIR = path.join(os.homedir(), '.prts-vis');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

let _safeStorage = null;

/**
 * Optional Electron safeStorage injection from main process.
 * @param {Object|null} safeStorage
 */
export function setSafeStorage(safeStorage) {
  _safeStorage = safeStorage;
}

function canEncrypt() {
  try {
    return Boolean(_safeStorage && typeof _safeStorage.isEncryptionAvailable === 'function' && _safeStorage.isEncryptionAvailable());
  } catch {
    return false;
  }
}

/**
 * Load config from env overrides or ~/.prts-vis/config.json.
 * @returns {Object}
 */
export function loadStoredConfig() {
  let fileConfig = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        fileConfig = { ...parsed };
      }
    }
  } catch {
    fileConfig = {};
  }

  // Decrypt apiKeyEncrypted if present and Electron safeStorage is active
  if (fileConfig.apiKeyEncrypted && !fileConfig.apiKey && canEncrypt()) {
    try {
      const buf = Buffer.from(fileConfig.apiKeyEncrypted, 'base64');
      fileConfig.apiKey = _safeStorage.decryptString(buf);
    } catch {
      fileConfig.apiKey = '';
    }
  }
  delete fileConfig.apiKeyEncrypted;

  const merged = { ...DEFAULT_CONFIG, ...fileConfig };
  merged.maxSteps = normalizeMaxSteps(merged.maxSteps);

  // Environment variable overrides (CLI / CI)
  if (process.env.PRTS_API_KEY) merged.apiKey = process.env.PRTS_API_KEY;
  if (process.env.PRTS_API_URL) merged.url = process.env.PRTS_API_URL;
  if (process.env.PRTS_MODEL) merged.model = process.env.PRTS_MODEL;
  if (process.env.PRTS_PROVIDER) merged.provider = process.env.PRTS_PROVIDER;

  return merged;
}

/**
 * Save config to ~/.prts-vis/config.json with restrictive permissions (0700 dir / 0600 file).
 * When Electron safeStorage is available and keepCliPlaintext is false, encrypts apiKey.
 * @param {Object} incoming
 * @returns {Object} saved normalized config
 */
export function saveStoredConfig(incoming) {
  const current = loadStoredConfig();
  const next = { ...current, ...incoming };
  next.maxSteps = normalizeMaxSteps(next.maxSteps);

  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  }

  const diskPayload = { ...next };
  if (canEncrypt() && diskPayload.apiKey) {
    try {
      diskPayload.apiKeyEncrypted = _safeStorage.encryptString(diskPayload.apiKey).toString('base64');
      // Keep encrypted copy for Electron; remove plaintext only when user opts in or always in Electron
      // Note: To keep CLI working seamlessly when PRTS_API_KEY isn't set, store a separate 0600 file or encrypted key
      delete diskPayload.apiKey;
    } catch {
      // Fallback to 0600 file storage
    }
  }

  fs.writeFileSync(CONFIG_FILE, JSON.stringify(diskPayload, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(CONFIG_FILE, 0o600);
  } catch {
    // Windows chmod is best-effort
  }
  return next;
}

export { CONFIG_DIR, CONFIG_FILE };
