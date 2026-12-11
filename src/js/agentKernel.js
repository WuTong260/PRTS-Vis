/**
 * Agent Kernel - Registers all 19 PRTS-Vis security & developer tools and exports the
 * unified AgentEngine singleton shared by Electron Main Process and CLI Server.
 * @module js/agentKernel
 */

import { toolRegistry } from './tools/core/ToolRegistry.js';
import { ToolOrchestrator } from './tools/core/ToolOrchestrator.js';
import { ToolExecutor } from './tools/execution/ToolExecutor.js';
import { resultSummarizer } from './tools/formatters/ResultSummarizer.js';
import { AgentEngine, AGENT_SYSTEM_PROMPT } from '../core/agentEngine.js';
import { sessionManager } from '../core/sessionManager.js';
import { loadStoredConfig } from '../main/configStore.js';

// Tool Implementations (19 total)
import { AnalyzeConfigLeakTool } from './tools/tools/AnalyzeConfigLeakTool.js';
import { QueryLocalCveTool } from './tools/tools/QueryLocalCveTool.js';
import { FetchOnlineCveTool } from './tools/tools/FetchOnlineCveTool.js';
import { ScanDependenciesTool } from './tools/tools/ScanDependenciesTool.js';
import { ExportAuditReportTool } from './tools/tools/ExportAuditReportTool.js';
import { ReadFileTool } from './tools/tools/ReadFileTool.js';
import { WriteFileTool } from './tools/tools/WriteFileTool.js';
import { GlobTool } from './tools/tools/GlobTool.js';
import { GrepTool } from './tools/tools/GrepTool.js';
import { BashTool } from './tools/tools/BashTool.js';
import { WebFetchTool } from './tools/tools/WebFetchTool.js';
import { FileEditTool } from './tools/tools/FileEditTool.js';
import { AskUserQuestionTool } from './tools/tools/AskUserQuestionTool.js';
import { TodoWriteTool } from './tools/tools/TodoWriteTool.js';
import { WebSearchTool } from './tools/tools/WebSearchTool.js';
import { ToolSearchTool } from './tools/tools/ToolSearchTool.js';
import { TaskCreateTool } from './tools/tools/TaskCreateTool.js';
import { BriefTool } from './tools/tools/BriefTool.js';
import { NotebookEditTool } from './tools/tools/NotebookEditTool.js';

toolRegistry.registerAll([
  AnalyzeConfigLeakTool,
  QueryLocalCveTool,
  FetchOnlineCveTool,
  ScanDependenciesTool,
  ExportAuditReportTool,
  ReadFileTool,
  WriteFileTool,
  GlobTool,
  GrepTool,
  BashTool,
  WebFetchTool,
  FileEditTool,
  AskUserQuestionTool,
  TodoWriteTool,
  WebSearchTool,
  ToolSearchTool,
  TaskCreateTool,
  BriefTool,
  NotebookEditTool,
]);

const toolOrchestrator = new ToolOrchestrator({ maxConcurrency: 5 });

const toolExecutor = new ToolExecutor(toolOrchestrator, {
  summarizer: resultSummarizer,
  maxRetries: 2,
  degradationStrategies: {
    fetch_online_cve: (error) => ({
      success: true,
      data: {
        status: 'degraded',
        message: 'Online CVE fetch unavailable; consider query_local_cve for offline intelligence.',
        originalError: error.message,
      },
    }),
  },
});

const agentEngine = new AgentEngine({
  toolRegistry,
  toolExecutor,
  getConfig: loadStoredConfig,
  maxSteps: 25,
});

export const TOOLS_SCHEMA = toolRegistry.toOpenAITools();
export { AGENT_SYSTEM_PROMPT, toolRegistry, toolOrchestrator, toolExecutor, agentEngine, sessionManager };
export { executeTool } from './tools.js';

export function clearHistory(sessionId = 'default') {
  agentEngine.clear(sessionId);
}

export function abortCurrent(sessionId = 'default') {
  agentEngine.abort(sessionId);
}

/**
 * High-level sendMessage wrapper used by CLI Server & legacy callers.
 */
export async function sendMessage(text, onChunk, signal, options = {}) {
  const sessionId = options.sessionId || options.context?.sessionId || 'default';
  return agentEngine.run({
    sessionId,
    text,
    signal,
    context: options.context || {},
    onEvent: (evt) => {
      if (evt.type === 'text' && onChunk) onChunk(evt.data);
      if (options.onEvent) options.onEvent(evt);
    },
  });
}
