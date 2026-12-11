/**
 * QueryLocalCveTool - Query local offline CVE database
 * @module tools/tools/QueryLocalCveTool
 */

import semver from 'semver';
import { LOCAL_CVE_DB } from '../../cveDatabase.js';
import { TOOL_ACCESS_MODE } from '../core/Tool.js';

const SCHEMA = {
  type: 'object',
  properties: {
    software_name: {
      type: 'string',
      description: 'Software name to query (e.g., redis, nginx, log4j)',
      minLength: 1,
      maxLength: 64,
    },
    version: {
      type: 'string',
      description: 'Software version (e.g., 5.0.5). Use "unknown" if not specified.',
      default: 'unknown',
    },
  },
  required: ['software_name'],
};

function normalizeVersionRange(range) {
  if (!range || range === 'any' || range === '*') return '*';
  // Convert "A to B" -> ">=A <=B", "5.7.x, 8.0.x" -> "5.7.x || 8.0.x"
  let r = range.trim();
  if (r.includes(',')) {
    return r.split(',').map(part => normalizeVersionRange(part)).join(' || ');
  }
  const toMatch = r.match(/^([^\s]+)\s+to\s+([^\s]+)$/i);
  if (toMatch) {
    const low = semver.coerce(toMatch[1], { includePrerelease: true }) || toMatch[1];
    const high = semver.coerce(toMatch[2], { includePrerelease: true }) || toMatch[2];
    return `>=${low} <=${high}`;
  }
  const dashMatch = r.match(/^([^\s]+)\s+-\s+([^\s]+)$/);
  if (dashMatch) {
    return `${dashMatch[1]} - ${dashMatch[2]}`;
  }
  return r;
}

/**
 * @type {Object}
 */
export const QueryLocalCveTool = {
  name: 'query_local_cve',
  description: 'Query local offline vulnerability database with SemVer range matching. Returns matched CVE list when user asks about software security vulnerabilities.',
  inputSchema: SCHEMA,
  category: 'cve',
  timeout: 3000,
  accessMode: TOOL_ACCESS_MODE.READ,

  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  isDestructive: () => false,
  isPrivacyRisk: () => false,

  getResourceId: (args) => `cve_local_${args.software_name || 'unknown'}`,

  validateInput(input) {
    const errors = [];

    if (!input || typeof input !== 'object') {
      return { valid: false, errors: [{ field: 'software_name', type: 'required', hint: 'software_name is required' }] };
    }

    if (typeof input.software_name !== 'string' || input.software_name.trim().length === 0) {
      errors.push({ field: 'software_name', type: 'required', hint: 'software_name must be a non-empty string' });
    }

    if (input.version !== undefined && typeof input.version !== 'string') {
      errors.push({ field: 'version', type: 'type', expected: 'string', received: typeof input.version });
    }

    return { valid: errors.length === 0, errors, data: errors.length === 0 ? input : null };
  },

  async call(args) {
    const softwareName = (args.software_name || '').toLowerCase().trim();
    const version = (args.version || 'unknown').trim();

    let matchedKey = null;
    let source = 'local';

    if (LOCAL_CVE_DB[softwareName]) {
      matchedKey = softwareName;
    } else {
      const keys = Object.keys(LOCAL_CVE_DB);
      for (const key of keys) {
        if (key.includes(softwareName) || softwareName.includes(key)) {
          matchedKey = key;
          source = 'local_fuzzy';
          break;
        }
      }
    }

    if (!matchedKey) {
      return {
        status: 'not_found',
        software: softwareName,
        version,
        matches: [],
        matchCount: 0,
        message: `No entries for "${softwareName}" in local database. Consider fetch_online_cve for live intelligence.`,
        source,
        queryTime: Date.now(),
      };
    }

    const allEntries = LOCAL_CVE_DB[matchedKey];
    const hasExplicitVersion = version && version.toLowerCase() !== 'unknown';
    const relevantMatches = hasExplicitVersion
      ? allEntries.filter(m => this._versionMatches(version, m.version_range))
      : allEntries;

    if (hasExplicitVersion && relevantMatches.length === 0) {
      return {
        status: 'not_affected',
        software: matchedKey,
        version,
        matches: [],
        matchCount: 0,
        totalInDb: allEntries.length,
        message: `Version ${version} of ${matchedKey} did not match any affected version range in the local database.`,
        source,
        queryTime: Date.now(),
      };
    }

    return {
      status: 'vulnerable',
      software: matchedKey,
      ...(source === 'local_fuzzy' ? { originalQuery: softwareName } : {}),
      version,
      matches: relevantMatches,
      matchCount: relevantMatches.length,
      totalInDb: allEntries.length,
      source,
      queryTime: Date.now(),
    };
  },

  _versionMatches(version, range) {
    if (!range || range === 'any' || range === '*') return true;
    const coerced = semver.coerce(version, { includePrerelease: true });
    if (!coerced) return false;

    const normalizedRange = normalizeVersionRange(range);
    const validRange = semver.validRange(normalizedRange, { includePrerelease: true });
    if (!validRange) return false;

    return semver.satisfies(coerced, validRange, { includePrerelease: true });
  },
};