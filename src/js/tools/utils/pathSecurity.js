/**
 * Path Security Utilities - Defense-in-depth path validation with Workspace Jail & Symlink resolution
 * @module tools/utils/pathSecurity
 */

import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';

export const DANGEROUS_DIRECTORIES = [
  '.git', '.vscode', '.idea', '.claude',
  '.ssh', '.aws', '.gnupg', '.prts-vis',
];

export const DANGEROUS_FILES = [
  '.gitconfig', '.gitmodules', '.bashrc', '.bash_profile',
  '.zshrc', '.zprofile', '.profile', '.ripgreprc',
  '.mcp.json', '.claude.json',
  '.env', '.env.local', '.env.production', '.env.development',
  'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa',
  'credentials', 'credentials.json', 'cli.token',
];

export const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.kdbx']);

export const BLOCKED_DEVICE_PATHS = new Set([
  '/dev/zero', '/dev/random', '/dev/urandom', '/dev/full',
  '/dev/stdin', '/dev/tty', '/dev/console', '/dev/stdout', '/dev/stderr',
  '/dev/fd/0', '/dev/fd/1', '/dev/fd/2',
]);

export function expandPath(inputPath, baseDir = process.cwd()) {
  if (inputPath === '~' || inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.resolve(os.homedir(), inputPath.slice(2));
  }
  if (path.isAbsolute(inputPath)) {
    return path.normalize(inputPath);
  }
  return path.resolve(baseDir, inputPath);
}

export function containsPathTraversal(inputPath) {
  if (!inputPath || typeof inputPath !== 'string') return false;
  const segments = inputPath.replace(/\\/g, '/').split('/');
  return segments.includes('..');
}

export function isUncPath(filePath) {
  return filePath.startsWith('\\\\') || filePath.startsWith('//');
}

export function hasSuspiciousWindowsPathPattern(filePath) {
  if (filePath.includes('\0')) return true;

  // NTFS ADS (Alternate Data Streams) - colon after drive letter (index >= 2)
  const colonIndex = filePath.indexOf(':', 2);
  if (colonIndex !== -1) return true;

  // Long path / device prefix
  if (filePath.includes('\\\\?\\') || filePath.includes('\\\\.\\')) return true;

  // Trailing dots or spaces (can hide extensions on Windows)
  if (filePath.endsWith('.') || filePath.endsWith(' ')) return true;

  // Multiple consecutive dots (path traversal obfuscation)
  if (/\.{3,}/.test(filePath)) return true;

  // Windows DOS device names (reserved filenames)
  const dosDevices = ['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9', 'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'];
  const baseName = path.basename(filePath).toUpperCase();
  for (const device of dosDevices) {
    if (baseName === device || baseName.startsWith(device + '.')) {
      return true;
    }
  }
  return false;
}

export function isBlockedDevicePath(filePath) {
  if (BLOCKED_DEVICE_PATHS.has(filePath)) return true;

  if (filePath.startsWith('/proc/') &&
      (filePath.endsWith('/fd/0') || filePath.endsWith('/fd/1') || filePath.endsWith('/fd/2'))) {
    return true;
  }

  if (/^[A-Z]:\\(dev|con|prn|aux|nul|com[1-9]|lpt[1-9])(\\.|$)/i.test(filePath)) {
    return true;
  }

  return false;
}

export function isDangerousPath(filePath) {
  const normalized = filePath.toLowerCase();
  const segments = normalized.split(/[\\/]+/);

  for (const segment of segments) {
    if (!segment) continue;
    for (const dir of DANGEROUS_DIRECTORIES) {
      if (segment === dir.toLowerCase()) return true;
    }
  }

  const baseName = path.basename(filePath).toLowerCase();
  if (baseName.startsWith('.env.')) return true;
  for (const file of DANGEROUS_FILES) {
    if (baseName === file.toLowerCase()) return true;
  }

  const ext = path.extname(baseName);
  if (SENSITIVE_EXTENSIONS.has(ext)) return true;

  return false;
}

/**
 * Check whether targetPath is strictly inside rootDir (case-insensitive on Windows).
 */
export function isWithinWorkspace(targetPath, rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);

  const normRoot = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot;
  const normTarget = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;

  const rel = path.relative(normRoot, normTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolve realpath for an existing path, or for the nearest existing ancestor when creating new files.
 */
async function resolveRealPathSafe(targetPath) {
  const resolved = path.resolve(targetPath);
  try {
    return await fs.realpath(resolved);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const parent = path.dirname(resolved);
    if (parent === resolved) return resolved;
    const realParent = await resolveRealPathSafe(parent);
    return path.join(realParent, path.basename(resolved));
  }
}

/**
 * Synchronous path validation (basic structural & sensitive path checks).
 */
export function validatePathSecurity(filePath, options = {}) {
  const { allowUnc = false, allowDangerous = false, workspaceRoot = null, allowOutsideWorkspace = false } = options;

  if (!filePath || typeof filePath !== 'string') {
    return { valid: false, error: 'Invalid path: must be a non-empty string' };
  }

  if (filePath.includes('\0')) {
    return { valid: false, error: 'Access denied: null byte in path' };
  }

  if (isBlockedDevicePath(filePath)) {
    return { valid: false, error: 'Access denied: blocked device file' };
  }

  if (!allowUnc && isUncPath(filePath)) {
    return { valid: false, error: 'Access denied: UNC path blocked' };
  }

  if (hasSuspiciousWindowsPathPattern(filePath)) {
    return { valid: false, error: 'Access denied: suspicious Windows path pattern' };
  }

  if (containsPathTraversal(filePath)) {
    return { valid: false, error: 'Access denied: path traversal detected' };
  }

  if (!allowDangerous && isDangerousPath(filePath)) {
    return { valid: false, error: 'Access denied: dangerous or sensitive path' };
  }

  if (workspaceRoot && !allowOutsideWorkspace) {
    const resolvedTarget = expandPath(filePath, workspaceRoot);
    if (!isWithinWorkspace(resolvedTarget, workspaceRoot)) {
      return { valid: false, error: 'Access denied: path escapes authorized workspace root' };
    }
  }

  return { valid: true };
}

/**
 * Full async path validation with raw input check, realpath symlink resolution, and Workspace Jail.
 */
export async function validatePathSecurityAsync(rawPath, options = {}) {
  const {
    baseDir = process.cwd(),
    workspaceRoot = baseDir,
    allowUnc = false,
    allowDangerous = false,
    allowOutsideWorkspace = false,
  } = options;

  if (!rawPath || typeof rawPath !== 'string') {
    return { valid: false, error: 'Invalid path: must be a non-empty string' };
  }

  if (rawPath.includes('\0')) {
    return { valid: false, error: 'Access denied: null byte in path' };
  }

  if (!allowUnc && isUncPath(rawPath)) {
    return { valid: false, error: 'Access denied: UNC path blocked' };
  }

  // Note: allow relative paths like "." or "./foo" without false-positive trailing dot error
  const expanded = expandPath(rawPath, baseDir);

  if (isBlockedDevicePath(rawPath) || isBlockedDevicePath(expanded)) {
    return { valid: false, error: 'Access denied: blocked device file' };
  }

  if (hasSuspiciousWindowsPathPattern(expanded)) {
    return { valid: false, error: 'Access denied: suspicious Windows path pattern' };
  }

  // Reject explicit traversal segments if they escape workspace (or always if no workspaceRoot)
  if (containsPathTraversal(rawPath) && !workspaceRoot) {
    return { valid: false, error: 'Access denied: path traversal detected' };
  }

  let realTarget = expanded;
  let realRoot = workspaceRoot ? path.resolve(workspaceRoot) : null;

  try {
    realTarget = await resolveRealPathSafe(expanded);
    if (realRoot) {
      realRoot = await resolveRealPathSafe(realRoot);
    }
  } catch (e) {
    return { valid: false, error: `Access denied: failed to resolve path (${e.message})` };
  }

  if (!allowDangerous && (isDangerousPath(expanded) || isDangerousPath(realTarget))) {
    return { valid: false, error: 'Access denied: dangerous or sensitive path' };
  }

  if (realRoot && !allowOutsideWorkspace && !isWithinWorkspace(realTarget, realRoot)) {
    return { valid: false, error: `Access denied: path "${rawPath}" escapes authorized workspace (${realRoot})` };
  }

  return { valid: true, resolvedPath: realTarget };
}
