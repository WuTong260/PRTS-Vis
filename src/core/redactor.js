/**
 * Local Secret Redactor - Masks credentials and sensitive tokens before sending to external LLMs
 * @module core/redactor
 */

const SECRET_RULES = [
  { id: 'openai_key', regex: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g, label: 'OPENAI_KEY' },
  { id: 'anthropic_key', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, label: 'ANTHROPIC_KEY' },
  { id: 'github_token', regex: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, label: 'GITHUB_TOKEN' },
  { id: 'aws_access_key', regex: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g, label: 'AWS_AK' },
  { id: 'aliyun_ak', regex: /\bLTAI[A-Za-z0-9]{16,24}\b/g, label: 'ALIYUN_AK' },
  { id: 'generic_ak_sk', regex: /\b(?:AK|SK)[A-Za-z0-9]{16,32}\b/g, label: 'CLOUD_KEY' },
  { id: 'slack_token', regex: /\bxox[baprs]-[0-9]{8,}-[A-Za-z0-9-]+\b/gi, label: 'SLACK_TOKEN' },
  { id: 'jwt_token', regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, label: 'JWT' },
  {
    id: 'pem_private_key',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    label: 'PRIVATE_KEY_BLOCK',
  },
  {
    id: 'db_uri_cred',
    regex: /\b((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
    label: 'DB_PASSWORD',
    replaceFn: (_m, prefix, _secret, at) => `${prefix}[REDACTED:DB_PASSWORD]${at}`,
  },
  {
    id: 'kv_secret',
    regex: /\b((?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key)\s*[=:]\s*["'])([^"'\r\n]{4,128})(["'])/gi,
    label: 'SECRET_ASSIGNMENT',
    replaceFn: (_m, prefix, secret, quote) => `${prefix}${maskSecret(secret)}${quote}`,
  },
];

/**
 * Mask a single secret value while preserving minimal prefix/suffix for audit identification.
 * @param {string} value
 * @returns {string}
 */
export function maskSecret(value) {
  if (!value || typeof value !== 'string') return '[REDACTED]';
  if (value.length <= 8) return '****';
  if (value.length <= 16) return value.slice(0, 2) + '****' + value.slice(-2);
  return value.slice(0, 4) + '****' + value.slice(-4);
}

/**
 * Redact sensitive credentials from plain text.
 * @param {string} text
 * @param {{ enabled?: boolean }} [options]
 * @returns {{ text: string, redactedCount: number, types: string[] }}
 */
export function redactText(text, options = {}) {
  const enabled = options.enabled !== false;
  if (!enabled || !text || typeof text !== 'string') {
    return { text: text || '', redactedCount: 0, types: [] };
  }

  let output = text;
  let redactedCount = 0;
  const types = new Set();

  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    output = output.replace(rule.regex, (...args) => {
      redactedCount++;
      types.add(rule.label);
      if (rule.replaceFn) return rule.replaceFn(...args);
      const match = args[0];
      if (rule.id === 'pem_private_key') {
        return `[REDACTED:${rule.label}]`;
      }
      return `[REDACTED:${rule.label}:${maskSecret(match)}]`;
    });
  }

  return {
    text: output,
    redactedCount,
    types: Array.from(types),
  };
}

/**
 * Deeply redact string fields inside an arbitrary JSON-serializable object.
 * @param {*} value
 * @param {{ enabled?: boolean }} [options]
 * @returns {*}
 */
export function redactObject(value, options = {}) {
  if (options.enabled === false) return value;
  if (typeof value === 'string') return redactText(value, options).text;
  if (Array.isArray(value)) return value.map((item) => redactObject(item, options));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(apiKey|api_key|token|password|secret|authorization)$/i.test(k) && typeof v === 'string') {
        out[k] = maskSecret(v);
      } else {
        out[k] = redactObject(v, options);
      }
    }
    return out;
  }
  return value;
}

/**
 * Calculate Shannon entropy of a string (bits per character).
 * Useful for catching unknown-format high-entropy secrets.
 * @param {string} str
 * @returns {number}
 */
export function shannonEntropy(str) {
  if (!str || str.length === 0) return 0;
  const freq = new Map();
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    freq.set(ch, (freq.get(ch) || 0) + 1);
  }
  let entropy = 0;
  const len = str.length;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}
