import { describe, expect, it } from 'vitest';
import { readGlobalHeaders } from '../build/headers';
import { appPath } from './test/paths';

const headers = readGlobalHeaders(appPath('public/_headers'));
const csp = Object.fromEntries(
  (headers['Content-Security-Policy'] ?? '')
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const [name, ...values] = d.split(/\s+/);
      return [name, values.join(' ')];
    }),
);

describe('public/_headers (segurança)', () => {
  it('CSP estrita: sem inline/eval, só scripts próprios, sem iframes', () => {
    expect(csp['default-src']).toBe("'none'");
    expect(csp['script-src']).toBe("'self'");
    expect(csp['style-src']).toBe("'self'");
    expect(csp['frame-ancestors']).toBe("'none'");
    expect(csp['object-src']).toBe("'none'");
    expect(csp['base-uri']).toBe("'none'");
    expect(headers['Content-Security-Policy']).not.toMatch(/unsafe-inline|unsafe-eval|\*\s|https:\s/);
  });

  it('connect-src só fala com o próprio site e o Supabase', () => {
    expect(csp['connect-src']?.split(' ').sort()).toEqual(["'self'", 'https://*.supabase.co', 'wss://*.supabase.co']);
  });

  it('HSTS, nosniff, no-referrer, sem iframe e microfone só no próprio site', () => {
    expect(headers['Strict-Transport-Security']).toMatch(/max-age=\d{8,}; includeSubDomains/);
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Permissions-Policy']).toContain('microphone=(self)');
    expect(headers['Permissions-Policy']).toContain('camera=()');
  });
});
