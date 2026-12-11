/**
 * Safe Markdown Renderer - Powered by marked + DOMPurify with strict URL protocol whitelisting
 * Eliminates HTML attribute escape & javascript: URI XSS -> RCE vectors.
 * @module js/markedLocal
 */

import { marked } from 'marked';
import DOMPurify from 'dompurify';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

function escapeAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeUrl(rawHref) {
  if (!rawHref || typeof rawHref !== 'string') return '';
  const trimmed = rawHref.trim();
  try {
    const parsed = new URL(trimmed);
    if (ALLOWED_PROTOCOLS.has(parsed.protocol)) {
      return parsed.toString();
    }
  } catch {
    // Reject invalid/relative/javascript:/data:/file: links
  }
  return '';
}

const renderer = new marked.Renderer();

renderer.link = function ({ href, title, tokens }) {
  const label = this.parser.parseInline(tokens);
  const safeHref = sanitizeUrl(href);
  if (!safeHref) {
    return `<span class="blocked-link" title="Blocked unsafe URI">${label}</span>`;
  }
  const titleAttr = title ? ` title="${escapeAttr(title)}"` : '';
  return `<a href="${escapeAttr(safeHref)}" data-external="true" rel="noopener noreferrer"${titleAttr}>${label}</a>`;
};

renderer.code = function ({ text, lang }) {
  const safeLang = (lang || 'text').replace(/[^a-zA-Z0-9_+-]/g, '').slice(0, 24) || 'text';
  const escaped = escapeAttr(text);
  return `<div class="code-block-wrap"><div class="code-block-header"><span class="code-lang">${safeLang.toUpperCase()}</span><button type="button" class="btn-copy-code">复制</button></div><pre><code class="language-${safeLang}">${escaped}</code></pre></div>`;
};

// Disable raw HTML passthrough in markdown source
renderer.html = function ({ text }) {
  return escapeAttr(text);
};

const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote',
    'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'span', 'div', 'button',
  ],
  ALLOWED_ATTR: ['href', 'title', 'rel', 'class', 'type', 'data-external'],
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'style', 'form', 'input', 'svg', 'math'],
  FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'style'],
};

/**
 * Safely parse Markdown into sanitized HTML.
 * Works both in Browser (DOMPurify with window) and in Node tests (fallback sanitizer when no DOM).
 * @param {string} md
 * @returns {string}
 */
export function parse(md) {
  if (!md || typeof md !== 'string') return '';
  const rawHtml = marked.parse(md, { renderer, gfm: true, breaks: true });
  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    return DOMPurify.sanitize(rawHtml, PURIFY_CONFIG);
  }
  // Node.js headless fallback (e.g. unit tests without jsdom): strip any event handlers or unsafe schemes
  return String(rawHtml)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/href\s*=\s*["']\s*(?:javascript|data|vbscript):[^"']*["']/gi, 'href="#"');
}

export { sanitizeUrl };
