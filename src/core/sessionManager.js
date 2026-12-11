/**
 * Session Manager - Per-session isolated conversation history, workspace, approvals, and compaction
 * @module core/sessionManager
 */

import { CompactionManager } from '../js/context/compactionManager.js';
import { estimateMessagesTokens, detectModelPrefix } from '../js/context/tokenCounter.js';

export class Session {
  /**
   * @param {string} id
   * @param {Object} [options]
   */
  constructor(id, options = {}) {
    this.id = id;
    this.title = options.title || `SESSION // ${id.slice(-6).toUpperCase()}`;
    this.createdAt = Date.now();
    this.updatedAt = Date.now();
    this.cwd = options.cwd !== undefined ? options.cwd : '';
    this.workspaceRoot = options.workspaceRoot !== undefined ? options.workspaceRoot : this.cwd;
    this.messages = [];
    this.approvedTools = new Set(); // Session-scoped tool approvals
    this.findings = []; // Structured threat findings collected during session
    this.currentController = null;
    this.pendingCompaction = false;

    this.compactionManager = new CompactionManager({
      maxContextTokens: options.maxContextTokens || 80000,
      warningThreshold: 0.70,
      autoCompactThreshold: 0.85,
      preserveLatest: 12,
    });
  }

  /**
   * Abort any active request in this session.
   */
  abort() {
    if (this.currentController) {
      this.currentController.abort();
      this.currentController = null;
    }
  }

  /**
   * Clear conversation history and compaction state.
   */
  clear() {
    this.abort();
    this.messages = [];
    this.findings = [];
    this.compactionManager.reset();
    this.updatedAt = Date.now();
  }

  /**
   * Update workspace root & cwd for this session.
   * @param {string} dirPath
   */
  setWorkspace(dirPath) {
    if (dirPath && typeof dirPath === 'string') {
      this.cwd = dirPath;
      this.workspaceRoot = dirPath;
      this.updatedAt = Date.now();
    }
  }

  /**
   * Estimate token usage for this session.
   * @param {string} [modelName]
   */
  getTokenUsage(modelName) {
    const prefix = detectModelPrefix(modelName);
    const used = estimateMessagesTokens(this.messages, prefix);
    const max = this.compactionManager.maxContextTokens;
    return {
      used,
      max,
      ratio: Math.min(1, used / max),
      status: this.compactionManager.checkCompactionNeeded(this.messages, prefix),
    };
  }

  /**
   * Serialize lightweight session metadata for UI lists.
   */
  toSummary() {
    return {
      id: this.id,
      title: this.title,
      cwd: this.cwd,
      workspaceRoot: this.workspaceRoot,
      messageCount: this.messages.length,
      findingCount: this.findings.length,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }
}

export class SessionManager {
  constructor() {
    /** @type {Map<string, Session>} */
    this._sessions = new Map();
  }

  /**
   * Get existing session or create a new one.
   * @param {string} [sessionId='default']
   * @param {Object} [options]
   * @returns {Session}
   */
  getOrCreate(sessionId = 'default', options = {}) {
    if (!this._sessions.has(sessionId)) {
      this._sessions.set(sessionId, new Session(sessionId, options));
    } else if (options.cwd && !options.preserveCwd) {
      const existing = this._sessions.get(sessionId);
      if (!existing.cwd) existing.setWorkspace(options.cwd);
    }
    return this._sessions.get(sessionId);
  }

  /**
   * Create a brand new uniquely-identified session.
   * @param {Object} [options]
   * @returns {Session}
   */
  create(options = {}) {
    const id = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const session = new Session(id, options);
    this._sessions.set(id, session);
    return session;
  }

  /**
   * Get session by ID.
   * @param {string} sessionId
   * @returns {Session|undefined}
   */
  get(sessionId) {
    return this._sessions.get(sessionId);
  }

  /**
   * Delete a session and abort active work.
   * @param {string} sessionId
   */
  delete(sessionId) {
    const sess = this._sessions.get(sessionId);
    if (sess) {
      sess.abort();
      this._sessions.delete(sessionId);
    }
  }

  /**
   * List all sessions ordered by most recently updated.
   */
  list() {
    return Array.from(this._sessions.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => s.toSummary());
  }
}

export const sessionManager = new SessionManager();
