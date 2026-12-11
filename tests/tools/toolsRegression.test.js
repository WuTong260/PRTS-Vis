import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { WriteFileTool } from '../../src/js/tools/tools/WriteFileTool.js';
import { GrepTool } from '../../src/js/tools/tools/GrepTool.js';
import { GlobTool, globToRegExp } from '../../src/js/tools/tools/GlobTool.js';
import { QueryLocalCveTool } from '../../src/js/tools/tools/QueryLocalCveTool.js';
import { parsePackageJson, parseRequirementsTxt } from '../../src/js/tools/tools/ScanDependenciesTool.js';
import { buildSarifReport } from '../../src/js/tools/tools/ExportAuditReportTool.js';
import { lockManager } from '../../src/js/tools/core/ReadWriteLock.js';

describe('Tools Regression Suite', () => {
  let tmpDir;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'prts-tools-'));
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'src', 'app.js'), 'matchLine 1\nmatchLine 2\nmatchLine 3\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'node_modules', 'pkg', 'dep.js'), 'matchLine hidden\n', 'utf8');
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('WriteFileTool accurately checks isDestructive with existsSync and writes atomically', async () => {
    const newFile = path.join(tmpDir, 'created.txt');
    expect(WriteFileTool.isDestructive({ path: newFile })).toBe(false);
    const res = await WriteFileTool.call({ path: 'created.txt', content: 'ok' }, { context: { cwd: tmpDir, workspaceRoot: tmpDir } });
    expect(res.bytes).toBe(2);
    expect(WriteFileTool.isDestructive({ path: newFile })).toBe(true);
  });

  it('GrepTool matches consecutive lines without g-flag lastIndex bug and skips node_modules', async () => {
    const res = await GrepTool.call({ pattern: 'matchLine' }, { context: { cwd: tmpDir, workspaceRoot: tmpDir } });
    expect(res.totalFiles).toBe(1);
    expect(res.results[0].matches).toHaveLength(3);
  });

  it('GlobTool matches nested paths like src/**/*.js and escapes dots properly', async () => {
    expect(globToRegExp('*.js').test('fooXjs')).toBe(false);
    expect(globToRegExp('*.js').test('app.js')).toBe(true);
    const res = await GlobTool.call({ pattern: 'src/**/*.js' }, { context: { cwd: tmpDir, workspaceRoot: tmpDir } });
    expect(res.count).toBe(1);
    expect(res.files[0]).toMatch(/app\.js$/);
  });

  it('QueryLocalCveTool returns not_affected for patched versions instead of false positives', async () => {
    const vuln = await QueryLocalCveTool.call({ software_name: 'log4j', version: '2.14.1' });
    expect(vuln.status).toBe('vulnerable');
    expect(vuln.matchCount).toBe(1);

    const safe = await QueryLocalCveTool.call({ software_name: 'log4j', version: '2.17.2' });
    expect(safe.status).toBe('not_affected');
    expect(safe.matchCount).toBe(0);
  });

  it('ScanDependenciesTool parsers extract pinned versions cleanly', () => {
    const npmDeps = parsePackageJson(JSON.stringify({ dependencies: { express: '^4.18.2' } }));
    expect(npmDeps).toEqual([{ name: 'express', version: '4.18.2', ecosystem: 'npm', dev: false }]);

    const pyDeps = parseRequirementsTxt('# comment\nflask==2.3.1\nrequests>=2.31.0\n');
    expect(pyDeps).toHaveLength(2);
    expect(pyDeps[0]).toEqual({ name: 'flask', version: '2.3.1', ecosystem: 'PyPI', dev: false });
  });

  it('ExportAuditReportTool outputs valid SARIF 2.1.0 JSON', () => {
    const sarif = JSON.parse(buildSarifReport({
      title: 'Test Audit',
      findings: [{ title: 'Hardcoded Key', severity: 'CRITICAL', evidence: 'line 2', action: 'Rotate' }],
    }));
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs[0].results[0].level).toBe('error');
  });

  it('ReadWriteLock automatically cleans up idle locks from LockManager', async () => {
    lockManager.clear();
    await lockManager.withReadLock('temp-res', async () => 'ok');
    expect(lockManager.size).toBe(0);
  });
});
