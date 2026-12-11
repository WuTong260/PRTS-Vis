/**
 * Tool Executor - Unified security gateway: permission policy, human confirmation,
 * orchestration, retries, degradation, redaction, summarization, and audit logging.
 * @module tools/execution/ToolExecutor
 */

import { toolRegistry } from '../core/ToolRegistry.js';
import { resultSummarizer } from '../formatters/ResultSummarizer.js';
import { redactObject } from '../../../core/redactor.js';
import { logAuditEvent } from '../../../core/auditLogger.js';

export const TOOL_PERMISSIONS = {
  AUTO_ALLOW: 'auto_allow',
  REQUIRES_CONFIRM: 'confirm',
  DENIED: 'denied',
};

export class ToolExecutor {
  /**
   * @param {Object} orchestrator - ToolOrchestrator instance
   * @param {Object} [options]
   * @param {Function} [options.onProgress]
   * @param {Function} [options.confirmHandler] - async (payload, context) => { approved: boolean, scope?: 'once'|'session', reason?: string }
   * @param {Object} [options.degradationStrategies]
   * @param {Object} [options.summarizer]
   * @param {number} [options.maxRetries=2]
   */
  constructor(orchestrator, options = {}) {
    this.orchestrator = orchestrator;
    this.onProgress = options.onProgress || (() => {});
    this.confirmHandler = options.confirmHandler || null;
    this.degradationStrategies = options.degradationStrategies || {};
    this.summarizer = options.summarizer || resultSummarizer;
    this.maxRetries = options.maxRetries ?? 2;
  }

  /**
   * Update the confirmation handler (e.g., GUI tactical modal or CLI interactive prompt).
   * @param {Function|null} handler
   */
  setConfirmHandler(handler) {
    this.confirmHandler = handler;
  }

  /**
   * Execute a batch of tool calls through full permission, orchestration, retry,
   * redaction, summarization, and audit logging lifecycle.
   * @param {Array<{id: string, name: string, arguments: Object}>} calls
   * @param {Object} [context={}]
   * @param {Function} [onEvent]
   * @returns {Promise<Array<Object>>}
   */
  async executeBatch(calls, context = {}, onEvent = () => {}) {
    if (!calls || calls.length === 0) return [];

    const approvedCalls = [];
    const resultsById = new Map();

    // 1. Permission & human confirmation gate BEFORE entering orchestrator
    for (const call of calls) {
      const tool = toolRegistry.get(call.name);
      onEvent({
        type: 'tool_start',
        id: call.id,
        name: call.name,
        args: redactObject(call.arguments, { enabled: context.redactSecrets !== false }),
      });

      const permission = await this.checkPermission(tool, call, context);
      if (!permission.granted) {
        if (permission.requiresConfirm) {
          onEvent({
            type: 'tool_confirm_pending',
            id: call.id,
            name: call.name,
            reason: permission.reason,
          });
          const confirmed = await this.requestUserConfirmation(tool, call, context);
          if (!confirmed.approved) {
            const denied = this._deniedResult(call, confirmed.reason || 'User denied execution');
            resultsById.set(call.id, denied);
            await logAuditEvent({
              action: 'tool_denied',
              sessionId: context.sessionId || 'default',
              toolName: call.name,
              args: call.arguments,
              reason: denied.error,
            });
            onEvent({
              type: 'tool_result',
              id: call.id,
              name: call.name,
              success: false,
              denied: true,
              error: denied.error,
              durationMs: 0,
            });
            continue;
          }
          if (confirmed.scope === 'session' && context.approvedTools instanceof Set) {
            context.approvedTools.add(call.name);
          }
          if (confirmed.modifiedArgs) {
            approvedCalls.push({ ...call, arguments: confirmed.modifiedArgs });
            continue;
          }
        } else {
          const denied = this._deniedResult(call, permission.reason || 'Denied by policy');
          resultsById.set(call.id, denied);
          await logAuditEvent({
            action: 'tool_policy_denied',
            sessionId: context.sessionId || 'default',
            toolName: call.name,
            args: call.arguments,
            reason: denied.error,
          });
          onEvent({
            type: 'tool_result',
            id: call.id,
            name: call.name,
            success: false,
            denied: true,
            error: denied.error,
            durationMs: 0,
          });
          continue;
        }
      }

      approvedCalls.push(call);
    }

    // 2. Execute approved calls via ToolOrchestrator (read-parallel / write-serial + ReadWriteLock)
    if (approvedCalls.length > 0) {
      for await (let result of this.orchestrator.executeBatch(approvedCalls, context)) {
        const matchingCall = approvedCalls.find((c) => c.id === result.id) || { id: result.id, name: result.name, arguments: {} };

        // 3. Error handling: degradation or bounded exponential retry
        if (!result.success) {
          result = await this._handleFailure(result, matchingCall, context);
        }

        // 4. Redact sensitive credentials if enabled (default true)
        const redactEnabled = context.redactSecrets !== false;
        if (result.success && result.data !== undefined && redactEnabled) {
          result.data = redactObject(result.data, { enabled: true });
        }

        // 5. Summarize oversized results to protect LLM context window
        if (result.success && result.data !== undefined) {
          const summary = this.summarizer.summarize(result.data);
          result.data = summary.summarized ? summary.summary : result.data;
          result._context = {
            summarized: summary.summarized,
            originalSizeKB: Number(summary.sizeKB.toFixed(2)),
          };
        }

        // 6. Append-only audit log
        await logAuditEvent({
          action: 'tool_executed',
          sessionId: context.sessionId || 'default',
          toolName: result.name,
          args: matchingCall.arguments,
          success: result.success,
          error: result.error || null,
          durationMs: result.meta?.duration || 0,
        });

        onEvent({
          type: 'tool_result',
          id: result.id,
          name: result.name,
          success: result.success,
          data: result.success ? result.data : undefined,
          error: result.error,
          durationMs: result.meta?.duration || 0,
          summarized: Boolean(result._context?.summarized),
        });

        resultsById.set(result.id, result);
      }
    }

    // Preserve original call order
    return calls.map((call) => resultsById.get(call.id) || this._deniedResult(call, 'No result produced'));
  }

  /**
   * Single-call convenience wrapper.
   */
  async execute(call, context = {}, onEvent = () => {}) {
    const [result] = await this.executeBatch([call], context, onEvent);
    return result;
  }

  /**
   * Check whether tool execution is auto-allowed, requires confirmation, or is denied.
   */
  async checkPermission(tool, call, context = {}) {
    if (!tool) {
      return { granted: false, reason: `Unknown tool: ${call.name}` };
    }

    if (tool.permissionPolicy === TOOL_PERMISSIONS.DENIED) {
      return { granted: false, reason: 'Tool permanently denied by policy' };
    }
    if (tool.permissionPolicy === TOOL_PERMISSIONS.AUTO_ALLOW) {
      return { granted: true };
    }

    // Session-scoped approval previously granted by user
    if (context.approvedTools instanceof Set && context.approvedTools.has(tool.name)) {
      return { granted: true };
    }

    // Explicit opt-in auto-approve (for automated tests only)
    if (context.autoApproveAll === true) {
      return { granted: true };
    }

    const isReadOnly = tool.isReadOnly?.(call.arguments) ?? true;
    const isDestructive = Boolean(tool.isDestructive?.(call.arguments));
    const isSystemModification = Boolean(tool.isSystemModification?.(call.arguments));
    const isPrivacyRisk = Boolean(tool.isPrivacyRisk?.(call.arguments));

    if (!isReadOnly || isDestructive || isSystemModification) {
      return {
        granted: false,
        requiresConfirm: true,
        reason: isDestructive ? 'Destructive operation' : 'System or workspace modification',
      };
    }

    if (isPrivacyRisk && tool.name !== 'ask_user_question') {
      return {
        granted: false,
        requiresConfirm: true,
        reason: 'Privacy-sensitive operation',
      };
    }

    return { granted: true };
  }

  /**
   * Request explicit human confirmation via injected confirmHandler (GUI modal or CLI prompt).
   */
  async requestUserConfirmation(tool, call, context = {}) {
    const handler = context.confirmHandler || this.confirmHandler;
    if (!handler) {
      return { approved: false, reason: 'Confirmation required but no interactive approval channel is connected' };
    }

    const payload = {
      toolName: tool.name,
      description: tool.description,
      args: redactObject(call.arguments, { enabled: true }),
      warnings: this.getWarnings(tool, call.arguments),
      sessionId: context.sessionId || 'default',
    };

    try {
      const response = await Promise.race([
        handler(payload, context),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Confirmation timeout (60s)')), 60000)),
      ]);
      return {
        approved: Boolean(response?.approved),
        scope: response?.scope || 'once',
        modifiedArgs: response?.modifiedArgs,
        reason: response?.reason || (response?.approved ? null : 'User denied execution'),
      };
    } catch (err) {
      return { approved: false, reason: err.message || 'Confirmation failed' };
    }
  }

  getWarnings(tool, args) {
    const warnings = [];
    if (tool.isDestructive?.(args)) warnings.push('此操作可能覆写或删除目标数据');
    if (tool.isSystemModification?.(args)) warnings.push('此操作会修改文件系统或执行系统命令');
    if (tool.isPrivacyRisk?.(args)) warnings.push('此操作可能访问敏感信息');
    if (tool.isLongRunning?.(args)) warnings.push('此操作可能耗时较长');
    return warnings;
  }

  async _handleFailure(result, call, context) {
    // Validation errors are not retryable — return correction context to LLM
    if (result.errorType === 'VALIDATION_ERROR' || result.errorType === 'PermissionError') {
      return result;
    }

    // Retry transient failures with exponential backoff
    let latest = result;
    const retryable = /timeout|abort|econn|enotfound|fetch|50[0-4]|429/i.test(result.error || '');
    if (retryable) {
      for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
        const backoff = Math.min(500 * Math.pow(2, attempt - 1), 4000);
        await new Promise((r) => setTimeout(r, backoff));
        latest = await this.orchestrator.executeSingleWithLock(call, context);
        if (latest.success) return latest;
      }
    }

    // Check degradation strategy after retries exhausted
    const strategy = this.degradationStrategies[call.name];
    if (strategy) {
      try {
        const degraded = strategy(new Error(latest.error || 'Tool error'), call);
        if (degraded && degraded.success) {
          return {
            id: call.id,
            name: call.name,
            success: true,
            data: degraded.data,
            meta: { ...latest.meta, degraded: true },
          };
        }
      } catch {
        // Ignore degradation error
      }
    }

    return latest;
  }

  _deniedResult(call, reason) {
    return {
      id: call.id,
      name: call.name,
      success: false,
      error: reason,
      errorType: 'PermissionDenied',
      meta: { toolName: call.name, reason: 'permission_denied', duration: 0 },
    };
  }
}
