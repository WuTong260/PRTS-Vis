import { describe, it, expect } from 'vitest';
import { AgentEngine, extractThreatFindings, formatNetworkError } from '../../src/core/agentEngine.js';
import { sessionManager } from '../../src/core/sessionManager.js';
import { ToolOrchestrator } from '../../src/js/tools/core/ToolOrchestrator.js';
import { ToolExecutor } from '../../src/js/tools/execution/ToolExecutor.js';
import { toolRegistry } from '../../src/js/tools/core/ToolRegistry.js';

function makeSseResponse(chunks) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return { ok: true, status: 200, body: stream };
}

describe('Core: Unified Multi-Step AgentEngine & Permission Gate', () => {
  it('executes multi-step tool loops (2+ tool rounds) and enforces human confirmation on write tools', async () => {
    const mutatingName = 'test_write_tool_phase4';
    toolRegistry.register({
      name: mutatingName,
      description: 'Test mutating tool',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
      isReadOnly: () => false,
      isSystemModification: () => true,
      async call(args) {
        return { echoed: args.value };
      },
    });

    let confirmCalls = 0;
    const orch = new ToolOrchestrator({ maxConcurrency: 2 });
    const exec = new ToolExecutor(orch, {
      confirmHandler: async () => {
        confirmCalls++;
        return { approved: false, reason: 'Operator rejected' };
      },
    });

    let callTurn = 0;
    const mockFetch = async () => {
      callTurn++;
      if (callTurn === 1) {
        return makeSseResponse([
          {
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  id: 'tc_1',
                  type: 'function',
                  function: { name: mutatingName, arguments: '{"value":"danger"}' },
                }],
              },
            }],
          },
        ]);
      }
      return makeSseResponse([
        { choices: [{ delta: { content: 'Tool was denied as expected.' } }] },
      ]);
    };

    const engine = new AgentEngine({
      toolRegistry,
      toolExecutor: exec,
      getConfig: () => ({ url: 'https://mock.local/v1/chat', apiKey: 'sk-test', model: 'gpt-4o', redactSecrets: true }),
      fetchFn: mockFetch,
      maxSteps: 5,
    });

    const events = [];
    const res = await engine.run({
      sessionId: 'test_sess_perm',
      text: 'Run write tool',
      onEvent: (e) => events.push(e),
    });

    expect(confirmCalls).toBe(1);
    expect(callTurn).toBe(2);
    expect(events.some((e) => e.type === 'tool_result' && e.denied === true)).toBe(true);
    expect(res.content).toContain('Tool was denied');

    toolRegistry.unregister(mutatingName);
  });

  it('extracts structured [THREAT] findings from markdown responses', () => {
    const md = `### [THREAT] Log4Shell RCE
- **Severity（等级）**: CRITICAL
- **Evidence（证据）**: [DATA_SOURCE: ONLINE] log4j 2.14.1
- **Explainer（原理）**: JNDI injection
- **Action（修复建议）**: Upgrade to 2.17.1`;

    const findings = extractThreatFindings(md);
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('CRITICAL');
    expect(findings[0].source).toBe('ONLINE');
    expect(findings[0].title).toBe('Log4Shell RCE');
  });

  it('translates raw fetch/HTTP errors into clear Chinese diagnostics', () => {
    const connRefused = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:11434' },
    });
    const localMsg = formatNetworkError(connRefused, { url: 'http://127.0.0.1:11434/v1/chat/completions' });
    expect(localMsg).toContain('Ollama');
    expect(localMsg).toContain('ECONNREFUSED');

    const timeoutErr = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ETIMEDOUT' },
    });
    expect(formatNetworkError(timeoutErr, {})).toContain('请求超时');
    expect(formatNetworkError(new Error('API error 401: invalid key'), {})).toContain('身份认证失败');
    expect(formatNetworkError(new Error('API error 402: insufficient balance'), {})).toContain('余额不足');
  });

  it('rolls back failed initial user message on network error and preserves empty workspace', async () => {
    const orch = new ToolOrchestrator({ maxConcurrency: 2 });
    const exec = new ToolExecutor(orch);
    const engine = new AgentEngine({
      toolRegistry,
      toolExecutor: exec,
      getConfig: () => ({ url: 'https://api.deepseek.com/v1/chat/completions', apiKey: 'sk-test', model: 'deepseek-chat' }),
      fetchFn: async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } });
      },
    });

    const events = [];
    await expect(
      engine.run({
        sessionId: 'test_sess_rollback',
        text: 'hello',
        context: { cwd: '', workspaceRoot: '' },
        onEvent: (e) => events.push(e),
      })
    ).rejects.toThrow(/请求超时/);

    const sess = sessionManager.get('test_sess_rollback');
    expect(sess.messages).toHaveLength(0);
    expect(sess.workspaceRoot).toBe('');
    expect(events.some((e) => e.type === 'error' && e.message.includes('请求超时'))).toBe(true);
    sessionManager.delete('test_sess_rollback');
  });

  it('defaults maxSteps to 25 and emits a clear continuation prompt when step limit is reached', async () => {
    const readToolName = 'test_readonly_step_tool';
    toolRegistry.register({
      name: readToolName,
      description: 'Read-only test tool for maxSteps limit',
      inputSchema: { type: 'object', properties: { n: { type: 'number' } } },
      isReadOnly: () => true,
      async call(args) {
        return { ok: true, n: args?.n || 0 };
      },
    });

    const orch = new ToolOrchestrator({ maxConcurrency: 2 });
    const exec = new ToolExecutor(orch);
    const defaultEngine = new AgentEngine({
      toolRegistry,
      toolExecutor: exec,
      getConfig: () => ({ url: 'https://mock.local/v1/chat', apiKey: 'sk-test', model: 'gpt-4o' }),
    });
    expect(defaultEngine.maxSteps).toBe(25);

    let stepCalls = 0;
    const engine = new AgentEngine({
      toolRegistry,
      toolExecutor: exec,
      getConfig: () => ({ url: 'https://mock.local/v1/chat', apiKey: 'sk-test', model: 'gpt-4o' }),
      maxSteps: 2,
      fetchFn: async () => {
        stepCalls++;
        return makeSseResponse([
          {
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  id: `tc_step_${stepCalls}`,
                  type: 'function',
                  function: { name: readToolName, arguments: JSON.stringify({ n: stepCalls }) },
                }],
              },
            }],
          },
        ]);
      },
    });

    const events = [];
    const res = await engine.run({
      sessionId: 'test_sess_maxsteps',
      text: 'Keep auditing',
      onEvent: (e) => events.push(e),
    });

    expect(stepCalls).toBe(2);
    expect(res.reachedStepLimit).toBe(true);
    expect(res.content).toContain('最大连续工具调用步数上限（2 步）');
    expect(res.content).toContain('继续');
    expect(events.some((e) => e.type === 'done' && e.reachedStepLimit === true)).toBe(true);

    toolRegistry.unregister(readToolName);
    sessionManager.delete('test_sess_maxsteps');
  });
});
