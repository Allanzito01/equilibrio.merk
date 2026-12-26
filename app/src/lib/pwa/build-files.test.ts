import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildHeadersFile } from '../../../build/headers';
import { versionFileContent } from '../../../build/version-file-plugin';
import { appPath, rootVersion } from '../../test/paths';
import { APP_VERSION } from '../version';

/** Cabeçalhos de um caminho exato do arquivo _headers (formato Cloudflare Pages). */
function headersFor(text: string, path: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = raw.trim();
      continue;
    }
    if (current !== path) continue;
    const idx = raw.indexOf(':');
    out[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
  }
  return out;
}

const template = readFileSync(appPath('public/_headers'), 'utf8');
const built = buildHeadersFile(template, { supabase: 'https://abc.supabase.co', captcha: false });

describe('_headers: o app nunca fica preso numa versão antiga', () => {
  it.each(['/', '/index.html', '/version.json', '/sw.js', '/manifest.webmanifest'])('%s vai com Cache-Control: no-cache', (path) => {
    expect(headersFor(template, path)['Cache-Control']).toBe('no-cache');
    expect(headersFor(built, path)['Cache-Control']).toBe('no-cache'); // o build preserva
  });

  it('/assets/* continua imutável (nomes com hash)', () => {
    expect(headersFor(built, '/assets/*')['Cache-Control']).toBe('public, max-age=31536000, immutable');
  });
});

describe('version.json e registro do service worker', () => {
  it('version.json traz a versão da raiz, a mesma embutida no JS', () => {
    expect(JSON.parse(versionFileContent(rootVersion))).toEqual({ version: rootVersion });
    expect(APP_VERSION).toBe(rootVersion);
  });

  it('vite.config: registerType "prompt", registro pelo app e version.json fora do precache', () => {
    const config = readFileSync(appPath('vite.config.ts'), 'utf8');
    expect(config).toMatch(/registerType:\s*'prompt'/);
    expect(config).toMatch(/injectRegister:\s*false/);
    expect(config).toMatch(/clientsClaim:\s*true/);
    expect(config).not.toMatch(/skipWaiting:\s*true/);
    expect(config).toMatch(/versionFile\(appVersion\)/);
    expect(config).toMatch(/const appVersion = readAppVersion\(\);/);
    const glob = /globPatterns:\s*\['([^']+)'\]/.exec(config)?.[1] ?? '';
    expect(glob).not.toMatch(/json/);
  });
});
