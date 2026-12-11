/**
 * PRTS-Vis Preload Script - Minimal whitelisted IPC bridge for sandboxed renderer
 * @module app/preload
 */

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function makeListener(channel) {
  return (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('prtsAPI', {
  // Window controls & lifecycle
  minimize: () => ipcRenderer.send('window-min'),
  toggleMaximize: () => ipcRenderer.send('window-max'),
  close: () => ipcRenderer.send('window-close'),
  onWindowFocusChange: makeListener('window-focus-change'),
  onWindowShown: makeListener('window-shown'),
  isWindowShown: () => ipcRenderer.invoke('is-window-shown'),

  // Hardware telemetry
  getStaticSpecs: () => ipcRenderer.invoke('get-static-specs'),
  getDynamicStats: () => ipcRenderer.invoke('get-dynamic-stats'),
  getSysStats: () => ipcRenderer.invoke('get-sys-stats'),

  // Secure configuration
  loadConfig: () => ipcRenderer.invoke('load-config'),
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),

  // Workspace & files
  selectWorkspace: () => ipcRenderer.invoke('select-workspace'),
  selectFiles: () => ipcRenderer.invoke('select-files'),
  listWorkspaceFiles: (dirPath) => ipcRenderer.invoke('list-workspace-files', dirPath),
  parseDroppedFile: (filePath) => ipcRenderer.invoke('parse-file', filePath),
  getPathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        return webUtils.getPathForFile(file);
      }
      return file?.path || '';
    } catch {
      return '';
    }
  },

  // Unified Agent Engine & sessions
  listSessions: () => ipcRenderer.invoke('agent-list-sessions'),
  createSession: (options) => ipcRenderer.invoke('agent-create-session', options),
  deleteSession: (sessionId) => ipcRenderer.invoke('agent-delete-session', sessionId),
  getSessionMessages: (sessionId) => ipcRenderer.invoke('agent-get-messages', sessionId),
  getSessionTodos: (sessionId) => ipcRenderer.invoke('agent-get-todos', sessionId),
  setSessionWorkspace: (sessionId, workspacePath) =>
    ipcRenderer.invoke('agent-set-workspace', { sessionId, workspacePath }),
  sendMessage: (sessionId, text, options) =>
    ipcRenderer.invoke('agent-send-message', { sessionId, text, options }),
  abortMessage: (sessionId) => ipcRenderer.invoke('agent-abort', { sessionId }),
  clearSession: (sessionId) => ipcRenderer.invoke('agent-clear', { sessionId }),
  exportAuditReport: (sessionId, format) =>
    ipcRenderer.invoke('agent-export-report', { sessionId, format }),
  onAgentEvent: makeListener('agent-event'),

  // In-HUD Tactical Approval & AskUserQuestion
  onToolConfirmRequest: makeListener('tool-confirm-request'),
  respondToolConfirm: (requestId, decision) =>
    ipcRenderer.send('tool-confirm-response', { requestId, decision }),
  onAskQuestionRequest: makeListener('ask-question-request'),
  respondAskQuestion: (requestId, answers) =>
    ipcRenderer.send('ask-question-response', { requestId, answers }),

  // External links (protocol-whitelisted in main process)
  openExternal: (url) => ipcRenderer.invoke('open-external', url),

  // Auto-updater
  checkForUpdate: () => ipcRenderer.invoke('check-for-update'),
  startDownload: () => ipcRenderer.send('start-download'),
  quitAndInstall: () => ipcRenderer.send('quit-and-install'),
  onUpdateStatus: makeListener('update-status'),
});
