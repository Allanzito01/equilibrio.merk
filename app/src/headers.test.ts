import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildHeadersFile, parseGlobalHeaders, readGlobalHeaders, supabaseOrigin, TURNSTILE_ORIGIN } from '../build/headers';
import { appPath } from './test/paths';

function cspOf(headers: Record<string, string>) {
  return Object.fromEntries(
    (headers['Content-Security-Policy'] ?? '')
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...values] = d.split(/\s+/);
        return [name, values];
      }),
  ) as Record<string, string[] | undefined>;
}

const template = readFileSync(appPath('public/_headers'), 'utf8');
const headers = readGlobalHeaders(appPath('public/_headers'));
const csp = cspOf(headers);
const built = (opts: Parameters<typeof buildHeadersFile>[1]) => cspOf(parseGlobalHeaders(buildHeadersFile(template, opts)));

describe('public/_headers (modelo de segurança)', () => {
  it('CSP estrita: sem inline/eval, só scripts próprios, sem iframes', () => {
    expect(csp['default-src']).toEqual(["'none'"]);
    expect(csp['script-src']).toEqual(["'self'"]);
    expect(csp['style-src']).toEqual(["'self'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['frame-src']).toBeUndefined();
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['base-uri']).toEqual(["'none'"]);
    expect(headers['Content-Security-Policy']).not.toMatch(/unsafe-inline|unsafe-eval|\*|https:\s/);
  });

  it('modelo: connect-src só o próprio site (o host do Supabase entra no build)', () => {
    expect(csp['connect-src']).toEqual(["'self'"]);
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

describe('QA-07 · CSP do build com o host EXATO do Supabase', () => {
  it('aceita só a origem do projeto (https; http apenas em localhost)', () => {
    expect(supabaseOrigin('https://abcdefgh.supabase.co')).toBe('https://abcdefgh.supabase.co');
    expect(supabaseOrigin(' https://abcdefgh.supabase.co/ ')).toBe('https://abcdefgh.supabase.co');
    expect(supabaseOrigin('http://127.0.0.1:54321')).toBe('http://127.0.0.1:54321');
    for (const bad of [undefined, '', 'abcdefgh.supabase.co', 'http://abcdefgh.supabase.co', 'https://*.supabase.co', 'https://a.supabase.co/rest/v1', 'https://u:p@a.supabase.co', 'https://a.supabase.co?x=1', 'javascript:alert(1)']) {
      expect(supabaseOrigin(bad), String(bad)).toBeNull();
    }
  });

  it('connect-src recebe https e wss do projeto, sem curinga', () => {
    const c = built({ supabase: 'https://abcdefgh.supabase.co', captcha: false });
    expect(c['connect-src']).toEqual(["'self'", 'https://abcdefgh.supabase.co', 'wss://abcdefgh.supabase.co']);
    expect(Object.values(c).flat().join(' ')).not.toContain('*');
    expect(c['script-src']).toEqual(["'self'"]);
    expect(c['frame-src']).toBeUndefined();
  });

  it('o resto do arquivo (outros cabeçalhos e regras de cache) fica igual', () => {
    const out = buildHeadersFile(template, { supabase: 'https://abcdefgh.supabase.co', captcha: false });
    const strip = (t: string) => t.split(/\r?\n/).filter((l) => !l.includes('Content-Security-Policy'));
    expect(strip(out)).toEqual(strip(template));
  });
});

describe('QA-01 · Turnstile só entra na CSP quando há chave', () => {
  it('sem chave: nada da Cloudflare', () => {
    const c = built({ supabase: 'https://abcdefgh.supabase.co', captcha: false });
    expect(JSON.stringify(c)).not.toContain('cloudflare');
  });

  it('com chave: libera challenges.cloudflare.com só em script-src e frame-src', () => {
    const c = built({ supabase: 'https://abcdefgh.supabase.co', captcha: true });
    expect(c['script-src']).toEqual(["'self'", TURNSTILE_ORIGIN]);
    expect(c['frame-src']).toEqual([TURNSTILE_ORIGIN]);
    expect(c['connect-src']).not.toContain(TURNSTILE_ORIGIN);
    expect(c['frame-ancestors']).toEqual(["'none'"]);
  });
});
