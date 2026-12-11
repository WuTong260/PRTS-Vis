/**
 * Bash Tool - Execute shell commands with strict read-only whitelist, env sanitization,
 * workspace boundary validation, and cross-platform process-tree termination.
 * @module tools/tools/BashTool
 */

import { spawn } from 'node:child_process';
import { TOOL_ACCESS_MODE } from '../core/Tool.js';
import { validatePathSecurityAsync } from '../utils/pathSecurity.js';

// Shell metacharacters that can chain/subshell/redirect commands — NEVER auto-allowed as read-only
const SHELL_CHAIN_META = /[|&;`$<>()\r\n]/;

// Strictly read-only, single-command prefixes allowed without interactive confirmation
const SAFE_READONLY_PATTERNS = [
  /^pwd$/i,
  /^whoami$/i,
  /^hostname$/i,
  /^uname(\s+-[a-zA-Z]+)*$/i,
  /^ls(\s+[^;|&`$<>()]*)?$/i,
  /^dir(\s+[^;|&`$<>()]*)?$/i,
  /^node\s+(-v|--version)$/i,
  /^npm\s+(-v|--version)$/i,
  /^python3?\s+(--version|-V)$/i,
  /^git\s+(status|branch|rev-parse|describe)(\s+[^;|&`$<>()]*)?$/i,
  /^git\s+(log|diff|show)(\s+[^;|&`$<>()]*)?$/i,
];

const HIGH_RISK_KEYWORDS = /\b(rm|del|erase|rmdir|rd|format|mkfs|dd|shutdown|reboot|halt|poweroff|reg\s+delete|chmod|chown|icacls|curl|wget|powershell|pwsh|cmd\s+\/c|invoke-webrequest|iwr|nc|ncat|certutil)\b/i;

const ENV_ALLOWLIST = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'COMSPEC', 'WINDIR',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM', 'COLORTERM',
  'NODE_ENV', 'FORCE_COLOR', 'NO_COLOR',
]);

const SENSITIVE_ENV_KEY = /(key|token|secret|pass|pwd|auth|cookie|credential|private|session)/i;

/**
 * Determine whether a shell command is strictly read-only and single-stage.
 * Defaults to false (fail-closed) for anything complex or chained.
 * @param {string} command
 * @returns {boolean}
 */
export function isSafeReadOnlyCommand(command) {
  if (!command || typeof command !== 'string') return false;
  const trimmed = command.trim();
  if (!trimmed || SHELL_CHAIN_META.test(trimmed)) return false;
  return SAFE_READONLY_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * Build a sanitized child process environment stripping API keys and secrets.
 * @param {NodeJS.ProcessEnv} [sourceEnv=process.env]
 * @returns {Record<string, string>}
 */
export function buildSanitizedEnv(sourceEnv = process.env) {
  const clean = {};
  for (const [k, v] of Object.entries(sourceEnv)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (SENSITIVE_ENV_KEY.test(k)) continue;
    if (ENV_ALLOWLIST.has(upper)) {
      clean[k] = v;
    }
  }
  return clean;
}

function classifyCommand(command) {
  if (HIGH_RISK_KEYWORDS.test(command || '')) return 'dangerous';
  if (isSafeReadOnlyCommand(command)) return 'readonly';
  return 'mutating';
}

function terminateChildTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {
      try { child.kill(); } catch {}
    }
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try { child.kill('SIGTERM'); } catch {}
    }
  }
}

export const BashTool = {
  name: 'bash',
  description: '执行系统终端命令。写操作、复合命令或高危命令需人工审批。',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的命令' },
      cwd: { type: 'string', optional: true, description: '工作目录（必须在工作区内）' },
      timeout: { type: 'number', optional: true, description: '超时（毫秒，最大 120000）' },
    },
    required: ['command'],
  },
  accessMode: TOOL_ACCESS_MODE.EXCLUSIVE,
  timeout: 120000,
  isReadOnly: (args) => isSafeReadOnlyCommand(args?.command),
  isConcurrencySafe: () => false,
  isDestructive: (args) => !isSafeReadOnlyCommand(args?.command),
  isSystemModification: (args) => !isSafeReadOnlyCommand(args?.command),
  getResourceId: () => 'bash',

  async call(args, options = {}) {
    const baseCwd = options.context?.cwd || process.cwd();
    const workspaceRoot = options.context?.workspaceRoot || baseCwd;
    const targetCwd = args.cwd || baseCwd;

    const securityCheck = await validatePathSecurityAsync(targetCwd, {
      baseDir: baseCwd,
      workspaceRoot,
      allowOutsideWorkspace: Boolean(options.context?.allowOutsideWorkspace),
      allowDangerous: true,
    });
    if (!securityCheck.valid) {
      throw new Error(`Access denied: invalid working directory (${securityCheck.error})`);
    }

    const cwd = securityCheck.resolvedPath || targetCwd;
    const commandType = classifyCommand(args.command);
    const timeout = Math.min(Math.max(1000, args.timeout || 60000), 120000);

    return new Promise((resolve, reject) => {
      let settled = false;
      const child = spawn(args.command, [], {
        shell: true,
        cwd,
        env: buildSanitizedEnv(process.env),
        detached: process.platform !== 'win32',
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (data) => {
        if (stdout.length < 50000) {
          stdout += data.toString();
          if (stdout.length >= 50000) {
            stdout = stdout.slice(0, 50000) + '\n[Output truncated]';
            terminateChildTree(child);
          }
        }
      });

      child.stderr.on('data', (data) => {
        if (stderr.length < 10000) {
          stderr += data.toString();
          if (stderr.length > 10000) {
            stderr = stderr.slice(0, 10000) + '\n[Stderr truncated]';
          }
        }
      });

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        terminateChildTree(child);
        reject(new Error(`Command timeout after ${timeout}ms`));
      }, timeout);

      child.on('close', (code) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        resolve({
          exit_code: code,
          stdout: stdout.slice(0, 50000),
          stderr: stderr.slice(0, 10000),
          commandType,
        });
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        reject(err);
      });
    });
  },
};
