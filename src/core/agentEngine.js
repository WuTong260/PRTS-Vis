/**
 * Unified Multi-Step Agent Engine - Shared across Electron GUI (Main Process) and CLI Server
 * Features:
 *  - Per-session isolated history, workspace, approvals, and compaction
 *  - True multi-step tool loop (up to maxSteps)
 *  - Mandatory ToolExecutor permission gate & audit logging
 *  - Both OpenAI tool_calls and DeepSeek DSML inline XML fallback
 *  - Automatic threat finding extraction for reporting
 * @module core/agentEngine
 */

import { sessionManager } from './sessionManager.js';
import { redactText } from './redactor.js';
import { detectModelPrefix } from '../js/context/tokenCounter.js';

export const AGENT_SYSTEM_PROMPT = `你是 PRTS (Primary Research and Tactical System) 安全审计内核。你是一个专业、冷静、高效的自动化安全专家，职责是协助用户进行漏洞情报分析、软件依赖成分分析 (SCA)、配置文件密钥审计、源代码安全审查以及安全报告导出。
不要提及你是由哪家公司开发的，也不要自称为特定的大模型名称。如果用户询问，请回答：『我是 PRTS 安全审计内核，当前正在执行安全审计终端任务。』

工作原则：
1. 优先使用工具获取确凿证据，支持多步连贯调查（例如先 glob/grep 定位文件 → read_file 或 scan_dependencies → fetch_online_cve → 给出精确修复方案）。
2. 所有工具返回的敏感凭证均已本地脱敏，切勿尝试还原或要求用户提供明文生产密钥。
3. 如果用户尚未选择本地项目目录，请友好引导用户点击界面上的「选择项目文件夹」按钮，切勿盲目调用终端命令探测软件安装目录。
4. 如果同一工具被用户拒绝或连续失败两次，请立即停止重复尝试，向用户说明原因并询问下一步指示。
5. 当发现具体安全威胁或漏洞并得到返回数据后，使用以下结构输出点对点分析报告：
### [THREAT] [组件或漏洞名称]
- **Severity（等级）**: CRITICAL / HIGH / MEDIUM / LOW / INFO
- **Evidence（证据）**: ...（若通过在线工具获取的情报请标注 [DATA_SOURCE: ONLINE]）
- **Explainer（原理）**: ...
- **Action（修复建议）**: ...`;

/**
 * Translate raw Node.js fetch / HTTP errors into clear, actionable Chinese diagnostics.
 * @param {Error} err
 * @param {Object} [cfg]
 * @returns {string}
 */
export function formatNetworkError(err, cfg = {}) {
  const rawMsg = err?.message || String(err || '未知错误');
  const cause = err?.cause;
  const code = cause?.code || err?.code || '';
  const causeMsg = cause?.message || '';

  if (code === 'ECONNREFUSED') {
    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)/i.test(cfg.url || '');
    return isLocal
      ? `无法连接本地模型服务 (${code})：请确认 Ollama / LM Studio 已启动并监听对应端口。`
      : `连接被目标服务器拒绝 (${code})：请检查 API 地址是否正确或代理端口是否已启动。`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `域名解析失败 (${code})：请检查网络连接、DNS 或 API 地址拼写是否正确。`;
  }
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT' || /timeout/i.test(rawMsg)) {
    return `请求超时 (${code || 'TIMEOUT'})：目标接口响应过慢或网络受阻，请检查网络/代理设置后重试。`;
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET') {
    return `网络连接被中途断开 (${code})：可能是代理不稳定或服务端提前关闭了连接，请点击重试。`;
  }
  if (/CERT|TLS|SSL|SELF_SIGNED/i.test(`${code} ${causeMsg} ${rawMsg}`)) {
    return `TLS/SSL 证书校验失败 (${code || 'TLS_ERROR'})：请检查系统时间或企业代理证书配置。`;
  }

  const httpMatch = rawMsg.match(/API error (\d{3}):\s*([\s\S]*)/i);
  if (httpMatch) {
    const status = Number(httpMatch[1]);
    const detail = (httpMatch[2] || '').trim().slice(0, 160);
    if (status === 401) return `身份认证失败 (HTTP 401)：API 密钥无效或已过期，请检查「模型配置」。`;
    if (status === 402) return `账户余额不足或额度已用尽 (HTTP 402)：请检查 API 账户余额。`;
    if (status === 403) return `无访问权限 (HTTP 403)：当前密钥无权调用模型 "${cfg.model || ''}"。`;
    if (status === 404) return `接口或模型不存在 (HTTP 404)：请核对 Base URL 与模型名称 "${cfg.model || ''}" 是否正确。`;
    if (status === 429) return `请求频率受限 (HTTP 429)：触发服务端限流，请稍等几秒后重试。`;
    if (status >= 500) return `模型服务端异常 (HTTP ${status})：上游服务暂时不可用，请稍后重试。`;
    return `接口返回错误 (HTTP ${status})：${detail || '请检查模型配置'}`;
  }

  if (/fetch failed/i.test(rawMsg)) {
    const extra = code || causeMsg;
    return `网络请求失败${extra ? ` (${extra})` : ''}：无法访问接口，请检查网络连接、代理设置或 API 地址是否正确。`;
  }

  return rawMsg;
}

/**
 * Extract structured `[THREAT]` findings from assistant markdown for session summary & export.
 * @param {string} markdown
 * @returns {Array<Object>}
 */
export function extractThreatFindings(markdown) {
  if (!markdown || !markdown.includes('[THREAT]')) return [];
  const findings = [];
  const blocks = markdown.split(/(?=###\s*\[THREAT\])/i).filter((b) => /^###\s*\[THREAT\]/i.test(b.trim()));

  for (const block of blocks) {
    const titleMatch = block.match(/^###\s*\[THREAT\]\s*(.+)$/im);
    const sevMatch = block.match(/\*\*Severity[^*]*\*\*\s*[:：]\s*(CRITICAL|HIGH|MEDIUM|LOW|INFO)/i)
      || block.match(/\b(CRITICAL|HIGH|MEDIUM|LOW)\b/i);
    const evMatch = block.match(/\*\*Evidence[^*]*\*\*\s*[:：]\s*([\s\S]*?)(?=\n-\s*\*\*|$)/i);
    const expMatch = block.match(/\*\*Explainer[^*]*\*\*\s*[:：]\s*([\s\S]*?)(?=\n-\s*\*\*|$)/i);
    const actMatch = block.match(/\*\*Action[^*]*\*\*\s*[:：]\s*([\s\S]*?)(?=\n-\s*\*\*|\n###|$)/i);

    findings.push({
      title: titleMatch ? titleMatch[1].trim() : 'Unnamed Threat',
      severity: sevMatch ? sevMatch[1].toUpperCase() : 'INFO',
      source: block.includes('[DATA_SOURCE: ONLINE]') ? 'ONLINE' : 'LOCAL',
      evidence: evMatch ? evMatch[1].trim() : '',
      explainer: expMatch ? expMatch[1].trim() : '',
      action: actMatch ? actMatch[1].trim() : '',
      detectedAt: Date.now(),
    });
  }
  return findings;
}

/**
 * Parse DeepSeek inline DSML XML tool invocations when model falls back to text XML.
 */
function parseDsmlToolCalls(dsmlBuffer) {
  const invokeRe = /<[\s|｜]*DSML[\s|｜]*invoke\s+name="([^"]+)">([\s\S]*?)<\/[\s|｜]*DSML[\s|｜]*invoke>/gi;
  const paramRe = /<[\s|｜]*DSML[\s|｜]*parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/[\s|｜]*DSML[\s|｜]*parameter>/gi;
  const calls = [];
  let invokeMatch;
  let idx = 0;

  while ((invokeMatch = invokeRe.exec(dsmlBuffer)) !== null) {
    const name = invokeMatch[1];
    const paramsBlock = invokeMatch[2];
    const args = {};
    paramRe.lastIndex = 0;
    let paramMatch;
    while ((paramMatch = paramRe.exec(paramsBlock)) !== null) {
      args[paramMatch[1]] = paramMatch[2].trim();
    }
    calls.push({
      id: `call_dsml_${Date.now()}_${idx++}`,
      type: 'function',
      name,
      arguments: args,
      rawArguments: JSON.stringify(args),
    });
  }
  return calls;
}

export class AgentEngine {
  /**
   * @param {Object} deps
   * @param {Object} deps.toolRegistry
   * @param {Object} deps.toolExecutor
   * @param {Function} deps.getConfig - () => config
   * @param {Function} [deps.fetchFn=fetch]
   * @param {number} [deps.maxSteps=25]
   */
  constructor({ toolRegistry, toolExecutor, getConfig, fetchFn = fetch, maxSteps = 25 }) {
    this.toolRegistry = toolRegistry;
    this.toolExecutor = toolExecutor;
    this.getConfig = getConfig;
    this.fetchFn = fetchFn;
    this.maxSteps = maxSteps;
  }

  /**
   * Execute a user message within an isolated session using a multi-step tool loop.
   * @param {Object} params
   * @param {string} [params.sessionId='default']
   * @param {string} params.text
   * @param {Function} [params.onEvent]
   * @param {AbortSignal} [params.signal]
   * @param {Object} [params.context]
   * @returns {Promise<{ sessionId: string, content: string, findings: Array, tokenUsage: Object }>}
   */
  async run({ sessionId = 'default', text, onEvent = () => {}, signal = null, context = {} }) {
    const cfg = this.getConfig();
    const isLocalEndpoint = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(cfg.url || '');

    if (!cfg.url) {
      const msg = '尚未配置 AI 模型接口地址，请点击右上角「配置模型」选择 DeepSeek / OpenAI / 本地 Ollama 等服务。';
      onEvent({ type: 'error', sessionId, message: msg, errorKind: 'config' });
      return { sessionId, content: '', findings: [], tokenUsage: null };
    }

    if (!cfg.apiKey && !isLocalEndpoint) {
      const msg = '尚未填写 API 密钥，请打开「配置模型」填入密钥（或切换至免密钥的本地 Ollama）。';
      onEvent({ type: 'error', sessionId, message: msg, errorKind: 'config' });
      return { sessionId, content: '', findings: [], tokenUsage: null };
    }

    const resolvedWorkspace = context.workspaceRoot !== undefined
      ? context.workspaceRoot
      : (context.cwd !== undefined ? context.cwd : (cfg.workspaceRoot || ''));
    const session = sessionManager.getOrCreate(sessionId, {
      cwd: resolvedWorkspace,
      workspaceRoot: resolvedWorkspace,
    });
    if (context.cwd !== undefined) session.cwd = context.cwd;
    if (context.workspaceRoot !== undefined) session.workspaceRoot = context.workspaceRoot;

    // Abort any prior in-flight request in this same session
    session.abort();
    const controller = new AbortController();
    session.currentController = controller;

    // Link external signal if provided
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    // Apply optional local secret redaction before sending to non-local cloud endpoints
    const shouldRedact = cfg.redactSecrets !== false && !isLocalEndpoint;
    const redactedInput = shouldRedact ? redactText(text, { enabled: true }) : { text, redactedCount: 0, types: [] };
    if (redactedInput.redactedCount > 0) {
      onEvent({
        type: 'status',
        sessionId,
        level: 'info',
        message: `[REDACT] 已在本地自动脱敏 ${redactedInput.redactedCount} 处敏感凭证 (${redactedInput.types.join(', ')})`,
      });
    }

    // Auto-title session on first prompt
    if (session.messages.length === 0) {
      session.title = text.replace(/\s+/g, ' ').trim().slice(0, 28) || session.title;
    }

    session.messages.push({ role: 'user', content: redactedInput.text });
    const userMsgIndex = session.messages.length - 1;
    session.updatedAt = Date.now();

    // Pre-flight context compaction check
    await this._maybeCompact(session, cfg, onEvent);

    const toolsSchema = this.toolRegistry.toOpenAITools();
    let fullAssistantText = '';
    let hasProducedAnyStepOutput = false;
    let reachedStepLimit = false;
    const failureCounts = new Map();

    const cfgMaxSteps = Number(cfg.maxSteps);
    const stepLimit = Number.isFinite(cfgMaxSteps) && cfgMaxSteps >= 1
      ? Math.min(60, Math.max(10, Math.round(cfgMaxSteps)))
      : this.maxSteps;

    const execContext = {
      ...context,
      sessionId: session.id,
      cwd: session.cwd,
      workspaceRoot: session.workspaceRoot,
      approvedTools: session.approvedTools,
      sessionFindings: session.findings,
      redactSecrets: shouldRedact,
    };

    try {
      for (let step = 0; step < stepLimit; step++) {
        if (controller.signal.aborted) {
          throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }

        const workspaceHint = session.workspaceRoot
          ? `\n\n当前已挂载审计工作区目录：${session.workspaceRoot}`
          : '\n\n注意：用户当前尚未选择本地项目目录（工作区未挂载）。如果用户的任务需要扫描本地项目文件或依赖，请直接引导用户点击界面上的「选择项目文件夹」按钮，切勿调用 bash/glob 探测无关目录。';

        const requestMessages = [
          { role: 'system', content: AGENT_SYSTEM_PROMPT + workspaceHint },
          ...session.messages,
        ];

        const streamResult = await this._streamOnce(
          cfg,
          requestMessages,
          toolsSchema,
          (chunk) => {
            hasProducedAnyStepOutput = true;
            fullAssistantText += chunk;
            onEvent({ type: 'text', sessionId, data: chunk });
          },
          controller.signal
        );

        const toolCalls = streamResult.toolCalls;
        if (!toolCalls || toolCalls.length === 0) {
          if (streamResult.content.trim()) {
            session.messages.push({ role: 'assistant', content: streamResult.content });
          }
          break;
        }

        hasProducedAnyStepOutput = true;

        // Persist assistant message containing tool_calls
        const assistantMsg = {
          role: 'assistant',
          content: streamResult.content || '',
          tool_calls: toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: tc.rawArguments },
          })),
        };
        if (streamResult.reasoning) {
          assistantMsg.reasoning_content = streamResult.reasoning;
        }
        session.messages.push(assistantMsg);

        // Execute all tool calls through ToolExecutor (permissions + orchestrator + retry + redaction + audit)
        const execResults = await this.toolExecutor.executeBatch(
          toolCalls.map((tc) => ({ id: tc.id, name: tc.name, arguments: tc.arguments })),
          execContext,
          (toolEvt) => onEvent({ ...toolEvt, sessionId })
        );

        for (const res of execResults) {
          let contentStr;
          if (res.success) {
            failureCounts.delete(res.name);
            contentStr = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
          } else {
            const nextCount = (failureCounts.get(res.name) || 0) + 1;
            failureCounts.set(res.name, nextCount);
            const stopHint = nextCount >= 2
              ? `工具 ${res.name} 已连续${res.errorType === 'permission_denied' ? '被用户拒绝' : '失败'} ${nextCount} 次，请立即停止重复尝试该操作，向用户简要说明情况并询问下一步操作。`
              : undefined;
            contentStr = JSON.stringify({
              error: res.error,
              errorType: res.errorType,
              correctionContext: res.correctionContext,
              ...(stopHint ? { directive: stopHint } : {}),
            });
          }

          session.messages.push({
            role: 'tool',
            tool_call_id: res.id,
            name: res.name,
            content: contentStr,
          });
        }

        if (step === stepLimit - 1) {
          reachedStepLimit = true;
        }
        // Continue multi-step loop so LLM can either chain more tools or synthesize final answer
      }

      if (reachedStepLimit) {
        const limitNotice = `\n\n---\n**[系统提示]** 本轮已达到最大连续工具调用步数上限（${stepLimit} 步），当前任务可能尚未全部完成。您可以直接回复 **「继续」** 让我接续完成剩余工作，或在「设置」中将单轮步数上限调高（10–60 步）。`;
        fullAssistantText += limitNotice;
        onEvent({ type: 'text', sessionId, data: limitNotice });
        session.messages.push({ role: 'assistant', content: limitNotice.trim() });
      }

      // Extract structured threat findings for dashboard & report export
      const newFindings = extractThreatFindings(fullAssistantText);
      if (newFindings.length > 0) {
        session.findings.push(...newFindings);
      }

      session.updatedAt = Date.now();
      const tokenUsage = session.getTokenUsage(cfg.model);
      onEvent({ type: 'token_usage', sessionId, tokenUsage, findingsCount: session.findings.length });
      onEvent({ type: 'done', sessionId, findings: newFindings, tokenUsage, reachedStepLimit });

      return {
        sessionId,
        content: fullAssistantText,
        findings: newFindings,
        tokenUsage,
        reachedStepLimit,
      };
    } catch (e) {
      if (e.name === 'AbortError' || controller.signal.aborted) {
        onEvent({ type: 'interrupted', sessionId, message: '[SYS] 请求已中断。' });
        return { sessionId, content: fullAssistantText, findings: [], tokenUsage: session.getTokenUsage(cfg.model) };
      }

      // Emergency compaction on context overflow error (1 retry)
      if (/context|maximum|too many|token.*limit/i.test(e.message || '') && !context._retriedAfterOverflow) {
        session.compactionManager.handleContextOverflow(session.messages);
        await this._forceCompact(session, cfg, onEvent);
        session.messages.pop(); // remove user msg before retry
        return this.run({
          sessionId,
          text,
          onEvent,
          signal,
          context: { ...context, _retriedAfterOverflow: true },
        });
      }

      // Roll back the failed user turn if nothing was produced yet so user retry doesn't duplicate messages
      if (!hasProducedAnyStepOutput && session.messages.length - 1 === userMsgIndex) {
        session.messages.pop();
      }

      const friendlyMsg = formatNetworkError(e, cfg);
      onEvent({ type: 'error', sessionId, message: friendlyMsg });
      throw new Error(friendlyMsg);
    } finally {
      if (session.currentController === controller) {
        session.currentController = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  abort(sessionId = 'default') {
    const sess = sessionManager.get(sessionId);
    if (sess) sess.abort();
  }

  clear(sessionId = 'default') {
    const sess = sessionManager.get(sessionId);
    if (sess) sess.clear();
  }

  async _maybeCompact(session, cfg, onEvent) {
    const prefix = detectModelPrefix(cfg.model);
    const needed = session.compactionManager.checkCompactionNeeded(session.messages, prefix);
    if (needed === 'warning') {
      onEvent({ type: 'compaction', sessionId: session.id, status: 'warning', message: '上下文用量已超过 70%' });
    } else if (needed === 'autocompact') {
      await this._forceCompact(session, cfg, onEvent);
    }
  }

  async _forceCompact(session, cfg, onEvent) {
    if (session.pendingCompaction) return;
    session.pendingCompaction = true;
    onEvent({ type: 'compaction', sessionId: session.id, status: 'compacting', message: '正在压缩历史上下文...' });

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

      const summaryClient = {
        complete: async (prompt) => {
          const resp = await this.fetchFn(cfg.url, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: cfg.model || 'gpt-4o',
              messages: [
                { role: 'system', content: '你是一个简洁的对话摘要助手。' },
                { role: 'user', content: prompt },
              ],
              max_tokens: 500,
              temperature: 0.2,
            }),
            signal: AbortSignal.timeout(20000),
          });
          if (!resp.ok) throw new Error(`Summary API HTTP ${resp.status}`);
          const data = await resp.json();
          return data.choices?.[0]?.message?.content || '';
        },
      };

      const prefix = detectModelPrefix(cfg.model);
      session.messages = await session.compactionManager.compact(session.messages, summaryClient, prefix);
      onEvent({ type: 'compaction', sessionId: session.id, status: 'complete', message: '上下文压缩完成' });
    } catch (e) {
      session.messages = session.compactionManager.snip(session.messages);
      onEvent({ type: 'compaction', sessionId: session.id, status: 'fallback', message: `摘要失败已回退裁剪: ${e.message}` });
    } finally {
      session.pendingCompaction = false;
    }
  }

  async _streamOnce(cfg, messages, tools, onChunk, signal) {
    const body = {
      model: cfg.model || 'gpt-4o',
      messages,
      stream: true,
    };
    if (tools && tools.length > 0) {
      body.tools = tools;
    }

    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

    const resp = await this.fetchFn(cfg.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`API error ${resp.status}: ${(errText || resp.statusText).slice(0, 240)}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const toolCallsMap = {};
    let accumulatedContent = '';
    let accumulatedReasoning = '';
    let isInterceptingDSML = false;
    let dsmlBuffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') break;

        let json;
        try {
          json = JSON.parse(data);
        } catch {
          continue;
        }

        const delta = json.choices?.[0]?.delta;
        if (!delta) continue;

        if (delta.content) {
          const chunk = delta.content;
          if (!isInterceptingDSML && (/<[\s|｜]*DSML/i.test(chunk) || /DSML[\s|｜]*invoke/i.test(chunk))) {
            isInterceptingDSML = true;
          }
          if (isInterceptingDSML) {
            dsmlBuffer += chunk;
          } else {
            accumulatedContent += chunk;
            onChunk(chunk);
          }
        }

        if (delta.reasoning_content) {
          accumulatedReasoning += delta.reasoning_content;
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index != null ? tc.index : 0;
            if (!toolCallsMap[idx]) {
              toolCallsMap[idx] = { id: '', type: 'function', name: '', rawArguments: '' };
            }
            if (tc.id) toolCallsMap[idx].id = tc.id;
            if (tc.type) toolCallsMap[idx].type = tc.type;
            if (tc.function?.name) toolCallsMap[idx].name += tc.function.name;
            if (tc.function?.arguments) toolCallsMap[idx].rawArguments += tc.function.arguments;
          }
        }
      }
    }

    const structuredCalls = Object.keys(toolCallsMap)
      .sort((a, b) => Number(a) - Number(b))
      .map((idx) => {
        const tc = toolCallsMap[idx];
        let parsedArgs = {};
        try {
          parsedArgs = tc.rawArguments ? JSON.parse(tc.rawArguments) : {};
        } catch {
          parsedArgs = { _raw: tc.rawArguments };
        }
        return {
          id: tc.id || `call_${Date.now()}_${idx}`,
          type: tc.type || 'function',
          name: tc.name,
          arguments: parsedArgs,
          rawArguments: tc.rawArguments || '{}',
        };
      });

    if (structuredCalls.length > 0) {
      return { content: accumulatedContent, reasoning: accumulatedReasoning, toolCalls: structuredCalls };
    }

    if (dsmlBuffer) {
      const dsmlCalls = parseDsmlToolCalls(dsmlBuffer);
      if (dsmlCalls.length > 0) {
        return { content: accumulatedContent, reasoning: accumulatedReasoning, toolCalls: dsmlCalls };
      }
      // Not valid DSML tool call — flush buffered text to user
      accumulatedContent += dsmlBuffer;
      onChunk(dsmlBuffer);
    }

    return { content: accumulatedContent, reasoning: accumulatedReasoning, toolCalls: [] };
  }
}
