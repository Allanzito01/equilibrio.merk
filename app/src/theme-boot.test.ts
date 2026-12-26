import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { appPath } from './test/paths';

/*
 * O tema é aplicado antes da 1ª pintura por public/theme-boot.js, um script clássico e bloqueante
 * no <head>. Servido pelo próprio site: a CSP continua script-src 'self', sem inline nem hash.
 */
const html = readFileSync(appPath('index.html'), 'utf8');
const boot = readFileSync(appPath('public/theme-boot.js'), 'utf8');

function runBoot(stored: string | null, prefersDark: boolean, noStorage = false) {
  const root = document.documentElement;
  delete root.dataset.theme;
  delete root.dataset.themeMode;
  if (stored === null) localStorage.removeItem('eq.theme');
  else localStorage.setItem('eq.theme', stored);
  const matchMedia = (q: string) => ({ matches: prefersDark && q.includes('dark'), media: q });
  const storage = noStorage
    ? {
        getItem: () => {
          throw new Error('bloqueado');
        },
      }
    : localStorage;
  runInNewContext(boot, { localStorage: storage, document, window: { matchMedia } });
  return { theme: root.dataset.theme, mode: root.dataset.themeMode };
}

afterEach(() => localStorage.clear());

describe('public/theme-boot.js (tema antes de pintar)', () => {
  it('é carregado no <head>, bloqueante (sem async/defer/module), antes do CSS e do app', () => {
    const tag = /<script src="\/theme-boot\.js"><\/script>/.exec(html);
    expect(tag).not.toBeNull();
    const at = tag?.index ?? -1;
    expect(at).toBeLessThan(html.indexOf('</head>'));
    expect(at).toBeLessThan(html.indexOf('<script type="module"'));
  });

  it('o index.html não tem script inline (a CSP não precisa de hash nem unsafe-inline)', () => {
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      expect(m[1]).toMatch(/\bsrc=/);
      expect((m[2] as string).trim()).toBe('');
    }
    expect(readFileSync(appPath('public/_headers'), 'utf8')).toMatch(/script-src 'self';/);
  });

  it.each([
    [null, false, 'light', 'auto'],
    [null, true, 'dark', 'auto'],
    ['light', true, 'light', 'light'],
    ['dark', false, 'dark', 'dark'],
    ['roxo', true, 'dark', 'auto'],
  ])('guardado %s, aparelho escuro=%s → data-theme %s (modo %s)', (stored, dark, theme, mode) => {
    expect(runBoot(stored, dark)).toEqual({ theme, mode });
  });

  it('sem acesso ao armazenamento: segue o aparelho, sem erro', () => {
    expect(runBoot(null, true, true)).toEqual({ theme: 'dark', mode: 'auto' });
  });
});
