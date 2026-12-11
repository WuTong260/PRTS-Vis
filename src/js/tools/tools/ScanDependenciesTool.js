/**
 * ScanDependenciesTool - Software Composition Analysis (SCA) scanner
 * Parses package-lock.json, package.json, requirements.txt, go.mod, Cargo.lock
 * and batch-queries OSV.dev for known CVEs.
 * @module tools/tools/ScanDependenciesTool
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { TOOL_ACCESS_MODE } from '../core/Tool.js';
import { validatePathSecurityAsync, expandPath } from '../utils/pathSecurity.js';

const MANIFEST_FILES = [
  'package-lock.json',
  'package.json',
  'requirements.txt',
  'go.mod',
  'Cargo.lock',
];

function cleanVersion(v) {
  if (!v) return null;
  const cleaned = String(v).trim().replace(/^[~^>=<v\s]+/, '');
  return /^\d+\.\d+/.test(cleaned) ? cleaned : null;
}

export function parsePackageLock(jsonText) {
  const data = JSON.parse(jsonText);
  const deps = [];
  const seen = new Set();

  if (data.packages && typeof data.packages === 'object') {
    for (const [pkgPath, info] of Object.entries(data.packages)) {
      if (!pkgPath || !info?.version) continue;
      const name = info.name || pkgPath.replace(/^.*node_modules\//, '');
      const key = `${name}@${info.version}`;
      if (!seen.has(key)) {
        seen.add(key);
        deps.push({ name, version: info.version, ecosystem: 'npm', dev: Boolean(info.dev) });
      }
    }
  } else if (data.dependencies && typeof data.dependencies === 'object') {
    for (const [name, info] of Object.entries(data.dependencies)) {
      if (!info?.version) continue;
      const key = `${name}@${info.version}`;
      if (!seen.has(key)) {
        seen.add(key);
        deps.push({ name, version: info.version, ecosystem: 'npm', dev: Boolean(info.dev) });
      }
    }
  }
  return deps;
}

export function parsePackageJson(jsonText) {
  const data = JSON.parse(jsonText);
  const deps = [];
  for (const [group, isDev] of [['dependencies', false], ['devDependencies', true]]) {
    const map = data[group];
    if (!map || typeof map !== 'object') continue;
    for (const [name, ver] of Object.entries(map)) {
      const cleaned = cleanVersion(ver);
      if (cleaned) deps.push({ name, version: cleaned, ecosystem: 'npm', dev: isDev });
    }
  }
  return deps;
}

export function parseRequirementsTxt(text) {
  const deps = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line || line.startsWith('-')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*(?:==|>=|~=)\s*([0-9][A-Za-z0-9._-]*)/);
    if (match) {
      deps.push({ name: match[1], version: match[2], ecosystem: 'PyPI', dev: false });
    }
  }
  return deps;
}

export function parseGoMod(text) {
  const deps = [];
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.split('//')[0].trim();
    const match = line.match(/^(?:require\s+)?([a-zA-Z0-9._\-/]+)\s+v([0-9][^\s]*)$/);
    if (match && !match[1].startsWith('go')) {
      deps.push({ name: match[1], version: match[2], ecosystem: 'Go', dev: false });
    }
  }
  return deps;
}

export function parseCargoLock(text) {
  const deps = [];
  const blocks = text.split('[[package]]').slice(1);
  for (const block of blocks) {
    const nameMatch = block.match(/name\s*=\s*"([^"]+)"/);
    const verMatch = block.match(/version\s*=\s*"([^"]+)"/);
    if (nameMatch && verMatch) {
      deps.push({ name: nameMatch[1], version: verMatch[2], ecosystem: 'crates.io', dev: false });
    }
  }
  return deps;
}

async function queryOsvBatch(deps, fetchFn) {
  const queries = deps.map((d) => ({
    version: d.version,
    package: { name: d.name, ecosystem: d.ecosystem },
  }));

  const findings = [];
  const CHUNK_SIZE = 100;

  for (let i = 0; i < queries.length; i += CHUNK_SIZE) {
    const batch = queries.slice(i, i + CHUNK_SIZE);
    const resp = await fetchFn('https://api.osv.dev/v1/querybatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'PRTS-Vis/1.3' },
      body: JSON.stringify({ queries: batch }),
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) throw new Error(`OSV batch API HTTP ${resp.status}`);
    const data = await resp.json();
    const results = Array.isArray(data.results) ? data.results : [];

    for (let j = 0; j < results.length; j++) {
      const vulns = results[j]?.vulns;
      if (Array.isArray(vulns) && vulns.length > 0) {
        const dep = deps[i + j];
        findings.push({
          package: dep.name,
          version: dep.version,
          ecosystem: dep.ecosystem,
          dev: dep.dev,
          vulnerabilities: vulns.slice(0, 5).map((v) => ({
            id: v.id,
            modified: v.modified,
          })),
          vulnCount: vulns.length,
        });
      }
    }
  }

  return findings;
}

export const ScanDependenciesTool = {
  name: 'scan_dependencies',
  description: 'SCA 软件成分分析：解析工作区依赖清单（package-lock.json / package.json / requirements.txt / go.mod / Cargo.lock）并批量调用 OSV.dev 检索真实 CVE 漏洞。',
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        optional: true,
        description: '目标目录或单个依赖清单文件路径（默认当前工作区）',
      },
      include_dev: {
        type: 'boolean',
        optional: true,
        description: '是否包含开发依赖（默认 true）',
      },
    },
  },
  category: 'security',
  timeout: 30000,
  accessMode: TOOL_ACCESS_MODE.READ,
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  isDestructive: () => false,

  async call(args = {}, options = {}) {
    const fetchFn = options.fetchFn || fetch;
    const cwd = options.context?.cwd || process.cwd();
    const workspaceRoot = options.context?.workspaceRoot || cwd;
    const rawTarget = args.path || '.';
    const includeDev = args.include_dev !== false;

    const securityCheck = await validatePathSecurityAsync(rawTarget, {
      baseDir: cwd,
      workspaceRoot,
      allowOutsideWorkspace: Boolean(options.context?.allowOutsideWorkspace),
    });
    if (!securityCheck.valid) throw new Error(securityCheck.error);

    const targetPath = securityCheck.resolvedPath || expandPath(rawTarget, cwd);
    const stat = await fs.stat(targetPath);

    let filesToScan = [];
    if (stat.isFile()) {
      filesToScan = [targetPath];
    } else {
      for (const name of MANIFEST_FILES) {
        const candidate = path.join(targetPath, name);
        try {
          await fs.access(candidate);
          filesToScan.push(candidate);
          // Prefer package-lock.json over package.json if both exist
          if (name === 'package-lock.json') break;
        } catch {}
      }
      // Also check non-npm manifests even if package-lock.json matched
      for (const name of ['requirements.txt', 'go.mod', 'Cargo.lock']) {
        const candidate = path.join(targetPath, name);
        if (!filesToScan.includes(candidate)) {
          try {
            await fs.access(candidate);
            filesToScan.push(candidate);
          } catch {}
        }
      }
    }

    if (filesToScan.length === 0) {
      return {
        status: 'no_manifests',
        path: targetPath,
        message: `No supported dependency manifests (${MANIFEST_FILES.join(', ')}) found.`,
      };
    }

    const allDeps = [];
    const scannedManifests = [];
    for (const file of filesToScan) {
      const base = path.basename(file);
      const raw = await fs.readFile(file, 'utf-8');
      let parsed = [];
      if (base === 'package-lock.json') parsed = parsePackageLock(raw);
      else if (base === 'package.json') parsed = parsePackageJson(raw);
      else if (base === 'requirements.txt') parsed = parseRequirementsTxt(raw);
      else if (base === 'go.mod') parsed = parseGoMod(raw);
      else if (base === 'Cargo.lock') parsed = parseCargoLock(raw);

      scannedManifests.push({ file, parsedCount: parsed.length });
      allDeps.push(...parsed);
    }

    const filteredDeps = (includeDev ? allDeps : allDeps.filter((d) => !d.dev)).slice(0, 300);
    if (filteredDeps.length === 0) {
      return {
        status: 'clean',
        manifests: scannedManifests,
        scannedDependencies: 0,
        message: 'Manifests parsed, but 0 pinned dependencies found.',
      };
    }

    try {
      const vulnerablePackages = await queryOsvBatch(filteredDeps, fetchFn);
      return {
        status: vulnerablePackages.length > 0 ? 'vulnerable' : 'clean',
        source: 'osv.dev',
        dataSourceTag: '[DATA_SOURCE: ONLINE]',
        manifests: scannedManifests,
        scannedDependencies: filteredDeps.length,
        vulnerableCount: vulnerablePackages.length,
        vulnerablePackages: vulnerablePackages.slice(0, 40),
        truncated: vulnerablePackages.length > 40,
      };
    } catch (e) {
      return {
        status: 'degraded',
        manifests: scannedManifests,
        scannedDependencies: filteredDeps.length,
        error: `OSV.dev query failed: ${e.message}`,
        recommendation: 'Check network connectivity or run query_local_cve for offline checks.',
      };
    }
  },
};
