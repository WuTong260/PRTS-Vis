/**
 * Grep Tool - Search for patterns in files
 * @module tools/tools/GrepTool
 */

import { TOOL_ACCESS_MODE } from '../core/Tool.js';
import { expandPath, validatePathSecurityAsync } from '../utils/pathSecurity.js';
import fs from 'node:fs/promises';
import path from 'node:path';

const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'release', 'build', '.venv', 'venv', '__pycache__', '.next', 'coverage',
]);
const MAX_FILE_SIZE_BYTES = 1024 * 1024; // 1MB per file
const MAX_PATTERN_LENGTH = 500;

function isLikelyBinary(buf) {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

async function grepInFile(filePath, regex, options = {}) {
  const { limit = 50 } = options;
  const results = [];
  try {
    const stat = await fs.stat(filePath);
    if (stat.size > MAX_FILE_SIZE_BYTES) return results;

    const rawBuf = await fs.readFile(filePath);
    if (isLikelyBinary(rawBuf)) return results;

    const content = rawBuf.toString('utf-8');
    const lines = content.split('\n');
    const deadline = Date.now() + 200; // per-file ReDoS guard
    for (let i = 0; i < lines.length; i++) {
      if ((i & 63) === 0 && Date.now() > deadline) break;
      if (regex.test(lines[i])) {
        results.push({ line: i + 1, content: lines[i].slice(0, 200) });
        if (results.length >= limit) break;
      }
    }
  } catch {}
  return results;
}

async function searchDirectory(dirPath, regex, options, results = [], depth = 0) {
  if (results.length >= 500 || depth > 12) return results;

  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (results.length >= 500) break;
    if (entry.isSymbolicLink()) continue;

    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      await searchDirectory(fullPath, regex, options, results, depth + 1);
    } else if (entry.isFile()) {
      const matches = await grepInFile(fullPath, regex, options);
      if (matches.length > 0) results.push({ file: fullPath, matches });
    }
  }
  return results;
}

export const GrepTool = {
  name: 'grep',
  description: '在文件中搜索包含指定文本的行（自动忽略 node_modules/.git/dist 及二进制文件）',
  inputSchema: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '搜索模式（支持正则）' },
      path: { type: 'string', optional: true, description: '搜索目录或文件路径' },
      case_sensitive: { type: 'boolean', optional: true },
    },
    required: ['pattern'],
  },
  accessMode: TOOL_ACCESS_MODE.READ,
  timeout: 60000,
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  isDestructive: () => false,

  async call(args, options = {}) {
    const cwd = options.context?.cwd || process.cwd();
    const workspaceRoot = options.context?.workspaceRoot || cwd;
    const rawTarget = args.path || '.';

    if (!args.pattern || args.pattern.length > MAX_PATTERN_LENGTH) {
      throw new Error(`Invalid pattern: must be 1-${MAX_PATTERN_LENGTH} characters`);
    }

    // Do NOT use 'g' flag so regex.test() never suffers lastIndex state drift across lines
    let regex;
    try {
      regex = new RegExp(args.pattern, args.case_sensitive ? '' : 'i');
    } catch (e) {
      throw new Error(`Invalid regex pattern: ${e.message}`);
    }

    const securityCheck = await validatePathSecurityAsync(rawTarget, {
      baseDir: cwd,
      workspaceRoot,
      allowOutsideWorkspace: Boolean(options.context?.allowOutsideWorkspace),
    });
    if (!securityCheck.valid) throw new Error(securityCheck.error);

    const searchPath = expandPath(rawTarget, cwd);
    const stat = await fs.stat(searchPath);
    if (stat.isFile()) {
      const matches = await grepInFile(searchPath, regex);
      const results = matches.length > 0 ? [{ file: searchPath, matches }] : [];
      return { results, totalFiles: results.length, truncated: false };
    }

    const results = await searchDirectory(searchPath, regex, {});
    return { results: results.slice(0, 100), totalFiles: results.length, truncated: results.length > 100 };
  },
};
