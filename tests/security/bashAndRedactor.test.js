import { describe, it, expect } from 'vitest';
import { isSafeReadOnlyCommand, buildSanitizedEnv } from '../../src/js/tools/tools/BashTool.js';
import { redactText, maskSecret, shannonEntropy } from '../../src/core/redactor.js';
import { AnalyzeConfigLeakTool } from '../../src/js/tools/tools/AnalyzeConfigLeakTool.js';

describe('Security: BashTool Whitelist & Env Sanitization', () => {
  it('allows strictly simple read-only commands', () => {
    expect(isSafeReadOnlyCommand('git status')).toBe(true);
    expect(isSafeReadOnlyCommand('pwd')).toBe(true);
    expect(isSafeReadOnlyCommand('node -v')).toBe(true);
  });

  it('rejects command chaining, pipes, subshells, and mutating commands from auto-allow', () => {
    expect(isSafeReadOnlyCommand('echo hi && rm -rf /')).toBe(false);
    expect(isSafeReadOnlyCommand('git status; del important.txt')).toBe(false);
    expect(isSafeReadOnlyCommand('ls | sh')).toBe(false);
    expect(isSafeReadOnlyCommand('powershell -enc AAAA')).toBe(false);
    expect(isSafeReadOnlyCommand('rm -rf ./dist')).toBe(false);
    expect(isSafeReadOnlyCommand('git status $(whoami)')).toBe(false);
  });

  it('strips API keys and sensitive env vars from child environment', () => {
    const clean = buildSanitizedEnv({
      PATH: '/usr/bin',
      PRTS_API_KEY: 'sk-super-secret-value',
      AWS_SECRET_ACCESS_KEY: 'secret',
      GITHUB_TOKEN: 'ghp_123456',
      CUSTOM_PASSWORD: 'abc',
      NODE_ENV: 'test',
    });
    expect(clean.PATH).toBe('/usr/bin');
    expect(clean.NODE_ENV).toBe('test');
    expect(clean.PRTS_API_KEY).toBeUndefined();
    expect(clean.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(clean.GITHUB_TOKEN).toBeUndefined();
    expect(clean.CUSTOM_PASSWORD).toBeUndefined();
  });
});

describe('Security: Local Redactor & Config Leak Analyzer', () => {
  it('masks OpenAI, GitHub, AWS, and DB URI secrets before external LLM transmission', () => {
    const raw = [
      'OPENAI_KEY=sk-proj-1234567890abcdefghijklmnop',
      'GITHUB=ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'DB=postgres://admin:SuperSecretPass99@db.internal:5432/prod',
    ].join('\n');

    const res = redactText(raw);
    expect(res.redactedCount).toBeGreaterThanOrEqual(3);
    expect(res.text).not.toContain('1234567890abcdefghijklmnop');
    expect(res.text).not.toContain('SuperSecretPass99');
    expect(res.text).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('AnalyzeConfigLeakTool reports line numbers and NEVER returns raw plaintext secrets', async () => {
    const secretVal = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456';
    const result = await AnalyzeConfigLeakTool.call({
      config_text: `line1\napi_key = "${secretVal}"\n`,
    });
    expect(result.status).toBe('vulnerable');
    expect(result.findings[0].line).toBe(2);
    expect(JSON.stringify(result)).not.toContain(secretVal);
    expect(result.findings[0].redactedSample).toBe(maskSecret(secretVal));
  });

  it('computes high Shannon entropy for random keys and low entropy for repeated placeholders', () => {
    expect(shannonEntropy('aaaaaaaaaaaaaaaaaaaa')).toBe(0);
    expect(shannonEntropy('aB3$kL9mN2pQ7rS5tU8vW1xY4z')).toBeGreaterThan(4.0);
  });
});
