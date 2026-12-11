import { describe, it, expect } from 'vitest';
import { parse, sanitizeUrl } from '../../src/js/markedLocal.js';

describe('Security: Markdown XSS & URI Sanitization', () => {
  it('blocks javascript: and data: URIs in links', () => {
    expect(sanitizeUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeUrl('JAVASCRIPT:require("child_process").exec("calc")')).toBe('');
    expect(sanitizeUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeUrl('file:///etc/passwd')).toBe('');
    expect(sanitizeUrl('https://github.com/WuTong260/PRTS-Vis')).toBe('https://github.com/WuTong260/PRTS-Vis');
  });

  it('prevents attribute breakout via unescaped quotes in markdown link href', () => {
    const payload = '[click](https://example.com" onmouseover="require(\'child_process\').exec(\'calc\'))';
    const html = parse(payload);
    expect(html).not.toMatch(/onmouseover\s*=/i);
    expect(html).not.toContain('<script');
  });

  it('escapes raw HTML tags such as <script>, <img>, <svg> instead of passing them through', () => {
    const payloads = [
      '<script>alert(1)</script>',
      '<img src=x onerror="alert(1)">',
      '<svg onload="alert(1)"></svg>',
    ];
    for (const p of payloads) {
      const html = parse(p);
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/onerror\s*=/i);
      expect(html).not.toMatch(/onload\s*=/i);
    }
  });

  it('renders safe fenced code blocks with copy button wrapper', () => {
    const html = parse('```js\nconst a = "<script>";\n```');
    expect(html).toContain('btn-copy-code');
    expect(html).toContain('&lt;script&gt;');
  });
});
