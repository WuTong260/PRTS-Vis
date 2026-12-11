/**
 * Renderer-safe Configuration Manager - Zero Node.js imports; syncs bidirectionally
 * with Electron Main Process via window.prtsAPI (with localStorage fallback for browser preview).
 * @module js/configManager
 */

const STORAGE_KEY = 'prts-config';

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

const DEFAULT_CONFIG = {
  provider: 'Custom',
  url: '',
  apiKey: '',
  hasApiKey: false,
  model: '',
  redactSecrets: true,
  skipBootAnimation: false,
  lowPowerMode: false,
  showMonitorPanel: false,
  maxSteps: 25,
  theme: 'rhodes-cyan',
  workspaceRoot: '',
};

let cachedConfig = { ...DEFAULT_CONFIG };

function readLocalFallback() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch {}
  return { ...DEFAULT_CONFIG };
}

/**
 * Hydrate configuration from Electron Main Process (or localStorage in browser mode).
 * @returns {Promise<Object>}
 */
export async function initConfig() {
  if (typeof window !== 'undefined' && window.prtsAPI?.loadConfig) {
    try {
      const res = await window.prtsAPI.loadConfig();
      if (res && res.success && res.config) {
        cachedConfig = { ...DEFAULT_CONFIG, ...res.config };
        return cachedConfig;
      }
    } catch {}
  }
  cachedConfig = readLocalFallback();
  return cachedConfig;
}

/**
 * Synchronous getter returning latest hydrated config.
 */
export function getConfig() {
  return { ...cachedConfig };
}

/**
 * Persist config via Electron IPC (encrypted via safeStorage) and update in-memory cache.
 * @param {Object} partial
 * @returns {Promise<Object>}
 */
export async function saveConfig(partial) {
  const next = { ...cachedConfig, ...partial };
  cachedConfig = next;

  if (typeof window !== 'undefined' && window.prtsAPI?.saveConfig) {
    const res = await window.prtsAPI.saveConfig(next);
    if (res && res.config) {
      cachedConfig = { ...DEFAULT_CONFIG, ...res.config };
    }
    return cachedConfig;
  }

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return cachedConfig;
}
