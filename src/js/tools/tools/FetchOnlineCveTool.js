/**
 * FetchOnlineCveTool - Multi-source vulnerability intelligence (OSV.dev + GitHub Advisory)
 * with 24h local TTL disk cache and SemVer version precision.
 * @module tools/tools/FetchOnlineCveTool
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { TOOL_ACCESS_MODE } from '../core/Tool.js';

const CACHE_DIR = path.join(os.homedir(), '.prts-vis', 'cache');
const CACHE_FILE = path.join(CACHE_DIR, 'vuln-cache.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h

const SCHEMA = {
  type: 'object',
  properties: {
    software_name: {
      type: 'string',
      description: 'Software or package name to query (e.g., redis, log4j, lodash, express)',
      minLength: 2,
      maxLength: 128,
    },
    version: {
      type: 'string',
      optional: true,
      description: 'Optional exact version for OSV.dev precision matching (e.g., 4.17.20)',
    },
    ecosystem: {
      type: 'string',
      optional: true,
      description: 'Optional package ecosystem for OSV.dev (npm, PyPI, Maven, Go, crates.io, NuGet, Packagist)',
    },
  },
  required: ['software_name'],
};

async function readCache(key) {
  try {
    const raw = await fs.readFile(CACHE_FILE, 'utf-8');
    const store = JSON.parse(raw);
    const entry = store[key];
    if (entry && Date.now() - entry.cachedAt < CACHE_TTL_MS) {
      return entry.data;
    }
  } catch {}
  return null;
}

async function writeCache(key, data) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true, mode: 0o700 });
    let store = {};
    try {
      store = JSON.parse(await fs.readFile(CACHE_FILE, 'utf-8'));
    } catch {}
    // Prune expired entries & cap cache size
    const now = Date.now();
    for (const [k, v] of Object.entries(store)) {
      if (!v || now - v.cachedAt > CACHE_TTL_MS) delete store[k];
    }
    const keys = Object.keys(store);
    if (keys.length > 200) {
      for (const oldKey of keys.slice(0, keys.length - 180)) delete store[oldKey];
    }
    store[key] = { cachedAt: now, data };
    await fs.writeFile(CACHE_FILE, JSON.stringify(store, null, 2), { encoding: 'utf-8', mode: 0o600 });
  } catch {}
}

function normalizeOsvSeverity(vuln) {
  const dbSev = vuln.database_specific?.severity;
  if (dbSev) return String(dbSev).toUpperCase();
  const score = vuln.severity?.[0]?.score;
  if (typeof score === 'string' && /CVSS/i.test(score)) return 'HIGH';
  return 'UNKNOWN';
}

async function queryOsv(packageName, version, ecosystem, fetchFn) {
  const body = { package: { name: packageName } };
  if (ecosystem) body.package.ecosystem = ecosystem;
  if (version && version.toLowerCase() !== 'unknown') body.version = version;

  const resp = await fetchFn('https://api.osv.dev/v1/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'PRTS-Vis/1.3' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!resp.ok) throw new Error(`OSV HTTP ${resp.status}`);
  const data = await resp.json();
  const vulns = Array.isArray(data.vulns) ? data.vulns : [];
  return vulns.slice(0, 10).map((v) => ({
    id: (v.aliases && v.aliases.find((a) => a.startsWith('CVE-'))) || v.id,
    osvId: v.id,
    severity: normalizeOsvSeverity(v),
    summary: (v.summary || v.details || 'No summary').replace(/\s+/g, ' ').slice(0, 180),
    published: v.published,
    modified: v.modified,
    references: (v.references || []).slice(0, 3).map((r) => r.url).filter(Boolean),
  }));
}

async function queryGitHubAdvisory(keyword, fetchFn) {
  const headers = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'PRTS-Vis/1.3',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  const url = `https://api.github.com/advisories?query=${encodeURIComponent(keyword)}&per_page=10`;
  const resp = await fetchFn(url, {
    headers,
    signal: AbortSignal.timeout(12000),
  });
  if (!resp.ok) throw new Error(`GHSA HTTP ${resp.status}`);
  const results = await resp.json();
  const advisories = Array.isArray(results) ? results : [];
  return advisories.slice(0, 10).map((item) => ({
    id: item.cve_id || item.ghsa_id || 'UNKNOWN',
    ghsaId: item.ghsa_id,
    severity: (item.severity || 'unknown').toUpperCase(),
    summary: (item.summary || item.description || 'No description').replace(/\s+/g, ' ').slice(0, 180),
    published: item.published_at,
    cvss: item.cvss?.score || null,
    cwe: item.cwes?.map((c) => c.cwe_id || c.name) || [],
    references: (item.references || []).slice(0, 3),
  }));
}

export const FetchOnlineCveTool = {
  name: 'fetch_online_cve',
  description: '从 OSV.dev 和 GitHub Advisory 获取实时在线 CVE 漏洞情报（支持指定版本与生态，内置 24h 本地缓存）。',
  inputSchema: SCHEMA,
  category: 'cve',
  timeout: 18000,
  accessMode: TOOL_ACCESS_MODE.READ,

  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  isDestructive: () => false,
  isPrivacyRisk: () => false,

  getResourceId: (args) => `cve_online_${args.software_name || 'unknown'}`,

  async call(args, options = {}) {
    const fetchFn = options.fetchFn || fetch;
    const softwareName = (args.software_name || '').trim();
    const version = (args.version || '').trim();
    const ecosystem = (args.ecosystem || '').trim();
    const cacheKey = `${ecosystem || 'any'}:${softwareName.toLowerCase()}:${version || 'any'}`;

    const cached = await readCache(cacheKey);
    if (cached) {
      return { ...cached, fromCache: true };
    }

    const errors = [];
    let advisories = [];
    let source = '';

    // 1. Prefer OSV.dev when ecosystem or version is provided (or always try first for exactness)
    if (ecosystem || version) {
      try {
        advisories = await queryOsv(softwareName, version, ecosystem, fetchFn);
        source = 'osv.dev';
      } catch (e) {
        errors.push(`OSV: ${e.message}`);
      }
    }

    // 2. Query GitHub Advisory if OSV returned empty or wasn't queried
    if (advisories.length === 0) {
      try {
        const keyword = softwareName.includes(' ') ? softwareName.split(' ').pop() : softwareName;
        advisories = await queryGitHubAdvisory(keyword, fetchFn);
        source = 'github_advisory';
      } catch (e) {
        errors.push(`GHSA: ${e.message}`);
      }
    }

    if (advisories.length === 0 && errors.length > 0) {
      return {
        status: 'degraded',
        software: softwareName,
        version: version || 'unknown',
        message: 'Online intelligence sources unavailable. Fallback to query_local_cve or retry later.',
        errors,
        source: 'online_error',
        queryTime: Date.now(),
      };
    }

    const severityBreakdown = advisories.reduce((acc, a) => {
      const sev = a.severity || 'UNKNOWN';
      acc[sev] = (acc[sev] || 0) + 1;
      return acc;
    }, {});

    const payload = {
      status: advisories.length > 0 ? 'found' : 'safe',
      software: softwareName,
      version: version || 'unknown',
      ecosystem: ecosystem || 'unspecified',
      totalMatches: advisories.length,
      severityBreakdown,
      advisories,
      source: source || 'online',
      dataSourceTag: '[DATA_SOURCE: ONLINE]',
      queryTime: Date.now(),
    };

    await writeCache(cacheKey, payload);
    return payload;
  },
};
