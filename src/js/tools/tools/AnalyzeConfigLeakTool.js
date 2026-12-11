/**
 * AnalyzeConfigLeakTool - Production-grade hardcoded credential & high-entropy secret scanner
 * with line-level pinpointing and automatic redaction (never leaks plaintext secrets to cloud LLMs).
 * @module tools/tools/AnalyzeConfigLeakTool
 */

import fs from 'node:fs/promises';
import { TOOL_ACCESS_MODE } from '../core/Tool.js';
import { maskSecret, shannonEntropy } from '../../../core/redactor.js';
import { validatePathSecurityAsync, expandPath } from '../utils/pathSecurity.js';

const SCHEMA = {
  type: 'object',
  properties: {
    config_text: {
      type: 'string',
      optional: true,
      description: 'The configuration content to scan for credential leaks',
    },
    file_path: {
      type: 'string',
      optional: true,
      description: 'Optional file path (within workspace) to scan directly',
    },
  },
};

const RULES = [
  { id: 'OPENAI_API_KEY', regex: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g, severity: 'CRITICAL', desc: 'OpenAI API Key' },
  { id: 'ANTHROPIC_API_KEY', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, severity: 'CRITICAL', desc: 'Anthropic API Key' },
  { id: 'PRIVATE_KEY_HEADER', regex: /-----BEGIN\s+(?:RSA |EC |DSA |OPENSSH )?PRIVATE\s+KEY-----/g, severity: 'CRITICAL', desc: 'Private Key Material' },
  { id: 'AWS_ACCESS_KEY', regex: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g, severity: 'HIGH', desc: 'AWS Access Key ID' },
  { id: 'ALIYUN_ACCESS_KEY', regex: /\bLTAI[A-Za-z0-9]{16,24}\b/g, severity: 'HIGH', desc: 'Alibaba Cloud AccessKey ID' },
  { id: 'GITHUB_TOKEN', regex: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, severity: 'HIGH', desc: 'GitHub Access Token' },
  { id: 'GENERIC_AK_SK', regex: /\b(?:AK|SK)[A-Za-z0-9]{16,32}\b/g, severity: 'HIGH', desc: 'Cloud AK/SK Credential Pattern' },
  { id: 'JWT_TOKEN', regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, severity: 'HIGH', desc: 'Hardcoded JSON Web Token' },
  { id: 'DB_CONN_CREDS', regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/[^:\s/@]+:[^@\s/]+@[^\s"']+/gi, severity: 'HIGH', desc: 'Database Connection URI with Credentials' },
  { id: 'WEBHOOK_SECRET', regex: /https:\/\/(?:oapi\.dingtalk\.com\/robot\/send\?access_token=|qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=|open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/)[A-Za-z0-9_-]+/gi, severity: 'MEDIUM', desc: 'IM Bot Webhook Token (DingTalk/WeCom/Feishu)' },
  { id: 'SLACK_TOKEN', regex: /\bxox[baprs]-[0-9]{8,}-[A-Za-z0-9-]+\b/gi, severity: 'MEDIUM', desc: 'Slack Token' },
  { id: 'HARDCODED_PASSWORD', regex: /\b(?:password|passwd|pwd|db_pass)\s*[=:]\s*["']([^"'\r\n]{4,128})["']/gi, severity: 'HIGH', desc: 'Hardcoded Password Assignment' },
  { id: 'API_KEY_ASSIGNMENT', regex: /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token)\s*[=:]\s*["']([^"'\r\n]{8,128})["']/gi, severity: 'MEDIUM', desc: 'Hardcoded API Key / Token Assignment' },
];

const PLACEHOLDER_RE = /^(example|sample|dummy|test|changeme|your[_-]|xxx+|placeholder|replace[_-]|<.*>|\$\{.*\})$/i;

function scanContent(text) {
  const lines = text.split(/\r?\n/);
  const findings = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const lineNo = lineIdx + 1;
    let matchedOnLine = false;

    for (const rule of RULES) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(line)) !== null) {
        const captured = match[1] || match[0];
        if (PLACEHOLDER_RE.test(captured.trim())) continue;
        matchedOnLine = true;
        findings.push({
          ruleId: rule.id,
          description: rule.desc,
          severity: rule.severity,
          line: lineNo,
          confidence: 'HIGH',
          redactedSample: maskSecret(captured),
        });
      }
    }

    // Heuristic Shannon entropy check for unknown-format secrets on assignment lines
    if (!matchedOnLine) {
      const assignMatch = line.match(/\b([A-Za-z0-9_.-]*(?:key|secret|token|pass|cred|auth)[A-Za-z0-9_.-]*)\s*[=:]\s*["']([A-Za-z0-9+/=_-]{20,128})["']/i);
      if (assignMatch) {
        const [, varName, candidate] = assignMatch;
        if (!PLACEHOLDER_RE.test(candidate) && shannonEntropy(candidate) >= 3.8) {
          findings.push({
            ruleId: 'HIGH_ENTROPY_SECRET',
            description: `High-entropy secret candidate in "${varName}"`,
            severity: 'MEDIUM',
            line: lineNo,
            confidence: 'MEDIUM',
            entropy: Number(shannonEntropy(candidate).toFixed(2)),
            redactedSample: maskSecret(candidate),
          });
        }
      }
    }
  }

  return findings;
}

export const AnalyzeConfigLeakTool = {
  name: 'analyze_config_leak',
  description: '扫描配置文本或文件是否存在硬编码凭证、云厂商密钥、私钥与高熵随机秘钥，返回行号与脱敏证据。',
  inputSchema: SCHEMA,
  category: 'security',
  timeout: 10000,
  accessMode: TOOL_ACCESS_MODE.READ,

  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  isDestructive: () => false,
  isPrivacyRisk: () => false,

  getResourceId: () => 'config_analysis',

  async call(args, options = {}) {
    let text = args.config_text || '';
    let scannedTarget = 'inline_text';

    if (!text && args.file_path) {
      const cwd = options.context?.cwd || process.cwd();
      const workspaceRoot = options.context?.workspaceRoot || cwd;
      const securityCheck = await validatePathSecurityAsync(args.file_path, {
        baseDir: cwd,
        workspaceRoot,
        allowOutsideWorkspace: Boolean(options.context?.allowOutsideWorkspace),
        allowDangerous: false,
      });
      if (!securityCheck.valid) {
        throw new Error(securityCheck.error);
      }
      const targetPath = securityCheck.resolvedPath || expandPath(args.file_path, cwd);
      text = await fs.readFile(targetPath, 'utf-8');
      scannedTarget = targetPath;
    }

    if (!text) {
      return {
        status: 'error',
        message: 'Provide either config_text or file_path to scan.',
      };
    }

    const findings = scanContent(text);
    if (findings.length === 0) {
      return {
        status: 'clean',
        target: scannedTarget,
        message: 'No hardcoded credentials or high-entropy secrets detected.',
        scannedLength: text.length,
        totalFindings: 0,
      };
    }

    const severityCounts = findings.reduce((acc, f) => {
      acc[f.severity] = (acc[f.severity] || 0) + 1;
      return acc;
    }, {});

    return {
      status: 'vulnerable',
      target: scannedTarget,
      severityCounts,
      totalFindings: findings.length,
      findings: findings.slice(0, 50),
      truncated: findings.length > 50,
      scannedLength: text.length,
      note: 'All matched credential samples have been locally redacted to prevent secret exfiltration.',
      recommendation: 'Rotate exposed credentials immediately, move secrets to environment variables or a secret manager (Vault/KMS), and scrub git history if committed.',
    };
  },
};
