/**
 * ExportAuditReportTool - Export session security findings as Markdown, Standalone HTML, or SARIF 2.1.0
 * @module tools/tools/ExportAuditReportTool
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { TOOL_ACCESS_MODE } from '../core/Tool.js';
import { validatePathSecurityAsync, expandPath } from '../utils/pathSecurity.js';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mapSarifLevel(severity) {
  const s = String(severity || '').toUpperCase();
  if (s === 'CRITICAL' || s === 'HIGH') return 'error';
  if (s === 'MEDIUM') return 'warning';
  return 'note';
}

export function buildMarkdownReport({ title, sessionId, workspace, findings, generatedAt }) {
  const counts = findings.reduce((acc, f) => {
    const k = String(f.severity || 'INFO').toUpperCase();
    acc[k] = (acc[k] || 0) + 1;
    return acc;
  }, {});

  const lines = [
    `# ${title}`,
    '',
    `- **Generated**: ${generatedAt}`,
    `- **Session**: \`${sessionId}\``,
    `- **Workspace**: \`${workspace}\``,
    `- **Summary**: CRITICAL=${counts.CRITICAL || 0} | HIGH=${counts.HIGH || 0} | MEDIUM=${counts.MEDIUM || 0} | LOW=${counts.LOW || 0} | INFO=${counts.INFO || 0}`,
    '',
    '---',
    '',
  ];

  if (findings.length === 0) {
    lines.push('No formal `[THREAT]` findings were recorded in this session.');
  } else {
    findings.forEach((f, idx) => {
      lines.push(`## ${idx + 1}. [${String(f.severity || 'INFO').toUpperCase()}] ${f.title}`);
      if (f.source) lines.push(`- **Source**: \`${f.source}\``);
      if (f.evidence) lines.push(`- **Evidence**: ${f.evidence}`);
      if (f.explainer) lines.push(`- **Explainer**: ${f.explainer}`);
      if (f.action) lines.push(`- **Remediation**: ${f.action}`);
      lines.push('');
    });
  }

  return lines.join('\n');
}

export function buildSarifReport({ title, findings }) {
  return JSON.stringify({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'PRTS-Vis Tactical Terminal',
            version: '1.3.0',
            informationUri: 'https://github.com/WuTong260/PRTS-Vis',
            rules: findings.map((f, i) => ({
              id: f.ruleId || `PRTS-${String(i + 1).padStart(3, '0')}`,
              shortDescription: { text: f.title || 'Security Finding' },
              help: { text: f.action || 'Review and remediate finding.' },
            })),
          },
        },
        results: findings.map((f, i) => ({
          ruleId: f.ruleId || `PRTS-${String(i + 1).padStart(3, '0')}`,
          level: mapSarifLevel(f.severity),
          message: {
            text: `${f.title}\nEvidence: ${f.evidence || 'N/A'}\nRemediation: ${f.action || 'N/A'}`,
          },
          locations: f.file
            ? [{ physicalLocation: { artifactLocation: { uri: f.file }, region: { startLine: f.line || 1 } } }]
            : [],
        })),
        properties: { reportTitle: title },
      },
    ],
  }, null, 2);
}

export function buildHtmlReport({ title, sessionId, workspace, findings, generatedAt }) {
  const rows = findings.length === 0
    ? '<p class="empty">No threat findings recorded.</p>'
    : findings.map((f, i) => `
      <section class="card sev-${escapeHtml(String(f.severity || 'info').toLowerCase())}">
        <header><span class="badge">${escapeHtml(String(f.severity || 'INFO').toUpperCase())}</span> ${i + 1}. ${escapeHtml(f.title)}</header>
        <div class="body">
          ${f.evidence ? `<p><strong>Evidence:</strong> ${escapeHtml(f.evidence)}</p>` : ''}
          ${f.explainer ? `<p><strong>Explainer:</strong> ${escapeHtml(f.explainer)}</p>` : ''}
          ${f.action ? `<p><strong>Remediation:</strong> ${escapeHtml(f.action)}</p>` : ''}
        </div>
      </section>`).join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(title)}</title>
<style>
  body { background:#090c10; color:#dce5ec; font-family:Consolas,monospace; margin:0; padding:32px; line-height:1.6; }
  h1 { color:#00e5ff; letter-spacing:0.15em; border-bottom:1px solid #00e5ff44; padding-bottom:12px; }
  .meta { color:#8b9bb0; font-size:13px; margin-bottom:24px; }
  .card { background:#0f141b; border:1px solid #1f2a38; border-left:3px solid #00e5ff; padding:16px 20px; margin-bottom:16px; }
  .sev-critical, .sev-high { border-left-color:#ff3b4e; }
  .sev-medium { border-left-color:#ffb800; }
  header { font-weight:700; font-size:15px; color:#fff; margin-bottom:10px; }
  .badge { display:inline-block; padding:2px 8px; font-size:11px; background:#00e5ff22; color:#00e5ff; margin-right:8px; }
  .sev-critical .badge, .sev-high .badge { background:#ff3b4e22; color:#ff3b4e; }
  .sev-medium .badge { background:#ffb80022; color:#ffb800; }
  strong { color:#00e5ff; }
</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <div class="meta">GENERATED: ${escapeHtml(generatedAt)} | SESSION: ${escapeHtml(sessionId)} | WORKSPACE: ${escapeHtml(workspace)}</div>
  ${rows}
</body>
</html>`;
}

export const ExportAuditReportTool = {
  name: 'export_audit_report',
  description: '将安全审计发现导出为 Markdown (.md)、独立 HTML (.html) 或 SARIF 2.1.0 (.sarif) 标准报告文件。',
  inputSchema: {
    type: 'object',
    properties: {
      output_path: { type: 'string', description: '输出文件路径（在工作区内）' },
      format: { type: 'string', enum: ['markdown', 'html', 'sarif'], description: '报告格式' },
      title: { type: 'string', optional: true, description: '报告标题' },
      findings: {
        type: 'array',
        optional: true,
        description: '结构化威胁发现列表（若省略则使用当前会话已采集的发现）',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            severity: { type: 'string' },
            evidence: { type: 'string' },
            explainer: { type: 'string' },
            action: { type: 'string' },
            file: { type: 'string' },
            line: { type: 'number' },
          },
        },
      },
    },
    required: ['output_path', 'format'],
  },
  category: 'security',
  timeout: 15000,
  accessMode: TOOL_ACCESS_MODE.WRITE,
  isReadOnly: () => false,
  isConcurrencySafe: () => false,
  isDestructive: () => false,
  isSystemModification: () => true,

  async call(args, options = {}) {
    const cwd = options.context?.cwd || process.cwd();
    const workspaceRoot = options.context?.workspaceRoot || cwd;
    const securityCheck = await validatePathSecurityAsync(args.output_path, {
      baseDir: cwd,
      workspaceRoot,
      allowOutsideWorkspace: Boolean(options.context?.allowOutsideWorkspace),
    });
    if (!securityCheck.valid) throw new Error(securityCheck.error);

    const outPath = securityCheck.resolvedPath || expandPath(args.output_path, cwd);
    const findings = Array.isArray(args.findings) && args.findings.length > 0
      ? args.findings
      : (options.context?.sessionFindings || []);

    const payload = {
      title: args.title || 'PRTS-Vis Tactical Security Audit Report',
      sessionId: options.context?.sessionId || 'default',
      workspace: workspaceRoot,
      findings,
      generatedAt: new Date().toISOString(),
    };

    let content;
    if (args.format === 'sarif') content = buildSarifReport(payload);
    else if (args.format === 'html') content = buildHtmlReport(payload);
    else content = buildMarkdownReport(payload);

    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, content, 'utf-8');

    return {
      success: true,
      path: outPath,
      format: args.format,
      findingCount: findings.length,
      bytes: Buffer.byteLength(content, 'utf-8'),
    };
  },
};
