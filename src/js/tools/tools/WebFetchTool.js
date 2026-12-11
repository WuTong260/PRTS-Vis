/**
 * Web Fetch Tool - Fetch web content with DNS-resolved SSRF protection and manual redirect validation
 * @module tools/tools/WebFetchTool
 */

import dns from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import { TOOL_ACCESS_MODE } from '../core/Tool.js';

const BLOCKED_IP_RANGES = new Set([
  'unspecified',
  'broadcast',
  'multicast',
  'linkLocal',
  'loopback',
  'carrierGradeNat',
  'private',
  'reserved',
  'uniqueLocal',
  'ipv4Mapped',
  'rfc6145',
  'rfc6052',
  '6to4',
  'teredo',
  'benchmarking',
  'amt',
  'as112',
  'deprecated',
  'orchid2',
  'droneRemoteIdProtocolEntityTags',
]);

const BLOCKED_PORTS = new Set([
  22, 23, 25, 111, 135, 137, 138, 139, 445,
  1433, 1521, 2375, 2376, 3306, 3389, 5432, 5900, 5984,
  6379, 8080, 8443, 9200, 9300, 11211, 27017,
]);

const MAX_REDIRECTS = 3;
const MAX_RESPONSE_BYTES = 512 * 1024; // 512 KB

/**
 * Check whether an IP string is non-public (private, loopback, link-local, metadata, IPv4-mapped, etc.).
 * @param {string} ipStr
 * @returns {boolean} true if blocked
 */
export function isBlockedIP(ipStr) {
  try {
    let addr = ipaddr.parse(ipStr);
    if (addr.kind() === 'ipv6' && addr.isIPv4MappedAddress()) {
      addr = addr.toIPv4Address();
    }
    const range = addr.range();
    return range !== 'unicast' || BLOCKED_IP_RANGES.has(range);
  } catch {
    return true; // Fail closed on unparseable IP
  }
}

/**
 * Validate URL syntax, protocol, hostname, port, and DNS-resolved IPs against SSRF.
 * @param {string} rawUrl
 * @param {{ lookupFn?: Function }} [options]
 * @returns {Promise<URL>}
 */
export async function validateSafePublicURL(rawUrl, options = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Access denied: only HTTP/HTTPS protocols supported');
  }

  if (url.username || url.password) {
    throw new Error('Access denied: credentials in URL are not allowed');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Access denied: internal hostname blocked');
  }

  if (url.port) {
    const portNum = Number.parseInt(url.port, 10);
    if (Number.isNaN(portNum) || BLOCKED_PORTS.has(portNum)) {
      throw new Error(`Access denied: port ${url.port} is blocked`);
    }
  }

  // If hostname is already an IP literal (decimal/hex/IPv4/IPv6), check directly
  if (ipaddr.isValid(hostname)) {
    if (isBlockedIP(hostname)) {
      throw new Error(`Access denied: internal/private IP blocked (${hostname})`);
    }
    return url;
  }

  // Resolve DNS records and reject if ANY resolved IP is non-public
  const lookupFn = options.lookupFn || ((h) => dns.lookup(h, { all: true }));
  let records;
  try {
    records = await lookupFn(hostname);
  } catch (e) {
    throw new Error(`DNS resolution failed for ${hostname}: ${e.message}`);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`DNS resolution returned no addresses for ${hostname}`);
  }

  for (const rec of records) {
    if (isBlockedIP(rec.address)) {
      throw new Error(`Access denied: ${hostname} resolves to non-public IP (${rec.address})`);
    }
  }

  return url;
}

async function readStreamWithLimit(response, maxBytes) {
  if (!response.body) {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let result = '';
  let truncated = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      const allowed = value.byteLength - (received - maxBytes);
      if (allowed > 0) {
        result += decoder.decode(value.subarray(0, allowed), { stream: false });
      }
      truncated = true;
      try { await reader.cancel(); } catch {}
      break;
    }
    result += decoder.decode(value, { stream: true });
  }
  result += decoder.decode();
  return truncated ? `${result}\n[Content truncated at ${Math.round(maxBytes / 1024)}KB]` : result;
}

export const WebFetchTool = {
  name: 'web_fetch',
  description: '安全获取公网网页内容（具备 DNS 解析 SSRF 校验与重定向逐跳校验）',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '公网 HTTP/HTTPS URL' },
    },
    required: ['url'],
  },
  accessMode: TOOL_ACCESS_MODE.READ,
  timeout: 30000,
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  isDestructive: () => false,

  async call(args, options = {}) {
    const fetchFn = options.fetchFn || fetch;
    const lookupFn = options.lookupFn;
    let currentUrl = args.url;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await validateSafePublicURL(currentUrl, { lookupFn });

      const response = await fetchFn(currentUrl, {
        headers: {
          'User-Agent': 'PRTS-Vis/1.3',
          'Accept': 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(25000),
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`HTTP ${response.status} redirect without Location header`);
        }
        if (hop === MAX_REDIRECTS) {
          throw new Error(`Too many redirects (max ${MAX_REDIRECTS})`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const contentType = response.headers.get('content-type') || '';
      const content = await readStreamWithLimit(response, MAX_RESPONSE_BYTES);

      return {
        url: currentUrl,
        content: content.slice(0, 100000),
        contentType: contentType.split(';')[0],
        size: content.length,
        truncated: content.length > 100000,
      };
    }

    throw new Error('Unexpected redirect loop termination');
  },
};
