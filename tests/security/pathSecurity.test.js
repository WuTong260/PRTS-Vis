import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { validatePathSecurity, validatePathSecurityAsync } from '../../src/js/tools/utils/pathSecurity.js';

describe('Security: Path Validation & Workspace Jail', () => {
  let tempRoot;

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'prts-jail-'));
    await fs.writeFile(path.join(tempRoot, 'safe.txt'), 'hello', 'utf8');
  });

  afterAll(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('allows normal files inside workspace', async () => {
    const res = await validatePathSecurityAsync('safe.txt', { baseDir: tempRoot, workspaceRoot: tempRoot });
    expect(res.valid).toBe(true);
  });

  it('blocks path traversal escaping workspace root', async () => {
    const res = await validatePathSecurityAsync('../../etc/passwd', { baseDir: tempRoot, workspaceRoot: tempRoot });
    expect(res.valid).toBe(false);
  });

  it('blocks reading ~/.prts-vis/config.json and ~/.ssh/id_rsa', async () => {
    const cfgPath = path.join(os.homedir(), '.prts-vis', 'config.json');
    const sshPath = path.join(os.homedir(), '.ssh', 'id_rsa');
    expect((await validatePathSecurityAsync(cfgPath, { baseDir: tempRoot, workspaceRoot: tempRoot })).valid).toBe(false);
    expect((await validatePathSecurityAsync(sshPath, { baseDir: tempRoot, workspaceRoot: tempRoot })).valid).toBe(false);
  });

  it('blocks sensitive dotfiles and private key extensions inside workspace', async () => {
    expect((await validatePathSecurityAsync('.env', { baseDir: tempRoot, workspaceRoot: tempRoot })).valid).toBe(false);
    expect((await validatePathSecurityAsync('.env.production', { baseDir: tempRoot, workspaceRoot: tempRoot })).valid).toBe(false);
    expect((await validatePathSecurityAsync('server.key', { baseDir: tempRoot, workspaceRoot: tempRoot })).valid).toBe(false);
    expect((await validatePathSecurityAsync('cert.pem', { baseDir: tempRoot, workspaceRoot: tempRoot })).valid).toBe(false);
  });

  it('blocks UNC paths, ADS streams, null bytes, and Windows DOS device names', () => {
    expect(validatePathSecurity('\\\\evil\\share\\a.txt').valid).toBe(false);
    expect(validatePathSecurity('C:\\temp\\file.txt:hidden').valid).toBe(false);
    expect(validatePathSecurity('safe.txt\0.jpg').valid).toBe(false);
    expect(validatePathSecurity('CON.txt').valid).toBe(false);
  });
});
