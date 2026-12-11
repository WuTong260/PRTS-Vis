/**
 * Renderer LLM Service Bridge - Routes all chat & tool flows through the sandboxed
 * Electron Main Process AgentEngine via window.prtsAPI.
 * @module js/llmService
 */

let activeSessionId = 'default';
let eventUnsubscribe = null;
const eventListeners = new Set();

export function getActiveSessionId() {
  return activeSessionId;
}

export function setActiveSessionId(sessionId) {
  activeSessionId = sessionId || 'default';
}

export function subscribeAgentEvents(listener) {
  eventListeners.add(listener);
  if (!eventUnsubscribe && typeof window !== 'undefined' && window.prtsAPI?.onAgentEvent) {
    eventUnsubscribe = window.prtsAPI.onAgentEvent((evt) => {
      for (const fn of eventListeners) {
        try { fn(evt); } catch {}
      }
    });
  }
  return () => eventListeners.delete(listener);
}

export async function clearHistory(sessionId = activeSessionId) {
  if (typeof window !== 'undefined' && window.prtsAPI?.clearSession) {
    await window.prtsAPI.clearSession(sessionId);
  }
}

export async function abortCurrent(sessionId = activeSessionId) {
  if (typeof window !== 'undefined' && window.prtsAPI?.abortMessage) {
    await window.prtsAPI.abortMessage(sessionId);
  }
}

/**
 * Send message to the unified AgentEngine running in Electron Main Process.
 * @param {string} text
 * @param {Function} onEvent - receives structured events ({ type: 'text'|'tool_start'|'tool_result'|... })
 * @param {Object} [options]
 */
export async function sendMessage(text, onEvent, options = {}) {
  const sessionId = options.sessionId || activeSessionId;

  if (typeof window === 'undefined' || !window.prtsAPI?.sendMessage) {
    if (onEvent) {
      onEvent({
        type: 'text',
        sessionId,
        data: '[ERR] PRTS-Vis Agent 内核需在 Electron 桌面环境中运行（未检测到 prtsAPI 桥接）。',
      });
      onEvent({ type: 'done', sessionId });
    }
    return;
  }

  const unsub = subscribeAgentEvents((evt) => {
    if (evt.sessionId !== sessionId) return;
    if (onEvent) onEvent(evt);
  });

  try {
    return await window.prtsAPI.sendMessage(sessionId, text, options);
  } finally {
    unsub();
  }
}
