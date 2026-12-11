import { describe, it, expect } from 'vitest';
import { isBlockedIP, validateSafePublicURL, WebFetchTool } from '../../src/js/tools/tools/WebFetchTool.js';

describe('Security: SSRF Protection (WebFetchTool)', () => {
  it('blocks loopback, RFC1918, metadata, unspecified, IPv6 ULA, and IPv4-mapped IPv6', () => {
    const blocked = [
      '127.0.0.1',
      '127.0.1.1',
      '0.0.0.0',
      '10.0.0.1',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
    ];
    for (const ip of blocked) {
      expect(isBlockedIP(ip)).toBe(true);
    }
    expect(isBlockedIP('93.184.216.34')).toBe(false);
    expect(isBlockedIP('1.1.1.1')).toBe(false);
  });

  it('blocks DNS rebinding / hostnames resolving to internal IPs', async () => {
    const fakeLookup = async () => [{ address: '127.0.0.1', family: 4 }];
    await expect(validateSafePublicURL('http://evil.nip.io/admin', { lookupFn: fakeLookup }))
      .rejects.toThrow(/non-public IP/i);
  });

  it('blocks HTTP 302 redirects pointing to internal metadata or localhost', async () => {
    const fakeLookup = async (host) => {
      if (host === 'public.example.com') return [{ address: '93.184.216.34', family: 4 }];
      return [{ address: '169.254.169.254', family: 4 }];
    };
    const fakeFetch = async () => ({
      status: 302,
      headers: new Map([['location', 'http://169.254.169.254/latest/meta-data/']]),
    });

    await expect(
      WebFetchTool.call({ url: 'https://public.example.com/start' }, { lookupFn: fakeLookup, fetchFn: fakeFetch })
    ).rejects.toThrow(/Access denied/i);
  });

  it('blocks non-HTTP(S) schemes and credentials in URL', async () => {
    await expect(validateSafePublicURL('file:///C:/Windows/win.ini')).rejects.toThrow(/HTTP\/HTTPS/i);
    await expect(validateSafePublicURL('https://user:pass@example.com')).rejects.toThrow(/credentials/i);
  });
});
