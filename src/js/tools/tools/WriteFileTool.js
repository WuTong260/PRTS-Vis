/**
 * Write File Tool - Create or overwrite files with atomic write
 * @module tools/tools/WriteFileTool
 */

import { TOOL_ACCESS_MODE } from '../core/Tool.js';
import { expandPath, validatePathSecurityAsync, isDangerousPath } from '../utils/pathSecurity.js';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const WriteFileTool = {
  name: 'write_file',
  description: '创建或覆盖文件内容',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径' },
      content: { type: 'string', description: '文件内容' },
    },
    required: ['path', 'content'],
  },
  accessMode: TOOL_ACCESS_MODE.WRITE,
  timeout: 30000,
  isReadOnly: () => false,
  isConcurrencySafe: () => false,
  isSystemModification: () => true,
  isDestructive: (args) => {
    try {
      return Boolean(args?.path && existsSync(args.path));
    } catch {
      return false;
    }
  },
  getResourceId: (args) => 'file:' + args.path,

  async call(args, options = {}) {
    const cwd = options.context?.cwd || process.cwd();
    const workspaceRoot = options.context?.workspaceRoot || cwd;
    const filePath = expandPath(args.path, cwd);

    const securityCheck = await validatePathSecurityAsync(args.path, {
      baseDir: cwd,
      workspaceRoot,
      allowOutsideWorkspace: Boolean(options.context?.allowOutsideWorkspace),
      allowDangerous: false,
    });
    if (!securityCheck.valid) throw new Error(securityCheck.error);

    if (isDangerousPath(filePath)) {
      throw new Error('Access denied: cannot write to dangerous path');
    }

    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });

    // Atomic write with random hidden temp filename and cleanup on failure
    const tempName = `.prts.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    const tempPath = path.join(dir, tempName);
    try {
      await fs.writeFile(tempPath, args.content, 'utf-8');
      await fs.rename(tempPath, filePath);
    } catch (e) {
      try { await fs.unlink(tempPath); } catch {}
      throw e;
    }

    const stats = await fs.stat(filePath);
    return { path: filePath, bytes: stats.size };
  },
};
