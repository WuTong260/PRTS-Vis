/**
 * Glob Tool - Search files matching glob patterns
 * @module tools/tools/GlobTool
 */

import { TOOL_ACCESS_MODE } from '../core/Tool.js';
import { expandPath, validatePathSecurityAsync } from '../utils/pathSecurity.js';
import fs from 'node:fs/promises';
import path from 'node:path';

const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'release', 'build', '.venv', 'venv', '__pycache__', '.next', 'coverage',
]);

/**
 * Convert a glob pattern into a RegExp supporting *, **, ?, and escaping regex metacharacters.
 */
export function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let regexStr = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
        } else {
          regexStr += '.*';
          i += 2;
        }
      } else {
        regexStr += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      regexStr += '\\' + ch;
      i += 1;
    } else {
      regexStr += ch;
      i += 1;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr, process.platform === 'win32' ? 'i' : '');
}

async function searchDirectory(rootDir, dirPath, regex, matchBasenameOnly, results = [], depth = 0) {
  if (results.length >= 200 || depth > 12) return results;

  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (results.length >= 200) break;
    if (entry.isSymbolicLink()) continue;

    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      await searchDirectory(rootDir, fullPath, regex, matchBasenameOnly, results, depth + 1);
    } else if (entry.isFile()) {
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      const target = matchBasenameOnly ? entry.name : relPath;
      if (regex.test(target)) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

export const GlobTool = {
  name: 'glob',
  description: '搜索匹配 glob 模式的文件（支持 *.js, src/**/*.js 等）',
  inputSchema: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Glob 模式，如 *.js, **/*.ts, src/**/*.js' },
      path: { type: 'string', optional: true, description: '搜索目录（默认 cwd）' },
    },
    required: ['pattern'],
  },
  accessMode: TOOL_ACCESS_MODE.READ,
  timeout: 30000,
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  isDestructive: () => false,

  async call(args, options = {}) {
    const cwd = options.context?.cwd || process.cwd();
    const workspaceRoot = options.context?.workspaceRoot || cwd;
    const rawTarget = args.path || '.';

    const securityCheck = await validatePathSecurityAsync(rawTarget, {
      baseDir: cwd,
      workspaceRoot,
      allowOutsideWorkspace: Boolean(options.context?.allowOutsideWorkspace),
    });
    if (!securityCheck.valid) throw new Error(securityCheck.error);

    const searchPath = expandPath(rawTarget, cwd);
    const matchBasenameOnly = !args.pattern.includes('/') && !args.pattern.includes('\\');
    const regex = globToRegExp(args.pattern);
    const results = await searchDirectory(searchPath, searchPath, regex, matchBasenameOnly);
    return {
      files: results.slice(0, 100),
      count: results.length,
      truncated: results.length > 100,
    };
  },
};
