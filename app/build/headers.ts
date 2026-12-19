import { readFileSync } from 'node:fs';

/**
 * Cabeçalhos de segurança (formato Cloudflare Pages).
 *
 * `public/_headers` é o MODELO versionado: a CSP dele só libera o próprio site ('self').
 * No build, `buildHeadersFile` acrescenta o host EXATO do projeto Supabase (de VITE_SUPABASE_URL)
 * em connect-src e, só se VITE_CAPTCHA_SITE_KEY existir, o Cloudflare Turnstile. O resultado
 * vai para `<outDir>/_headers`, que é o que o Cloudflare Pages e o `vite preview` aplicam.
 * Nunca há curinga (*.supabase.co): um XSS não conseguiria mandar dados a outro projeto.
 */

export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/** Lê o bloco global "/*" de um arquivo _headers. */
export function readGlobalHeaders(file: string): Record<string, string> {
  return parseGlobalHeaders(readFileSync(file, 'utf8'));
}

export function parseGlobalHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let inGlobal = false;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      inGlobal = raw.trim() === '/*';
      continue;
    }
    if (!inGlobal) continue;
    const idx = raw.indexOf(':');
    if (idx === -1) continue;
    headers[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
  }
  return headers;
}

/**
 * Origem do projeto Supabase a partir da URL do .env. Só https (ou http em localhost,
 * para testes locais); sem caminho, usuário/senha, curinga nem lixo. Inválida → null.
 */
export function supabaseOrigin(url: string | undefined): string | null {
  const value = url?.trim().replace(/\/+$/, '');
  if (!value || value.includes('*')) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const local = /^(localhost|127\.0\.0\.1)$/.test(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
  return parsed.origin;
}

export interface HeadersOptions {
  /** Origem já validada (supabaseOrigin). Sem ela, connect-src fica só com 'self'. */
  supabase: string | null;
  /** Liga o Turnstile na CSP (só quando há VITE_CAPTCHA_SITE_KEY). */
  captcha: boolean;
}

type Csp = [string, string[]][];

function parseCsp(value: string): Csp {
  return value
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const [name = '', ...values] = d.split(/\s+/);
      return [name, values];
    });
}

function addSources(csp: Csp, directive: string, sources: string[]) {
  const entry = csp.find(([name]) => name === directive);
  if (entry) {
    for (const s of sources) if (!entry[1].includes(s)) entry[1].push(s);
    return;
  }
  // nova diretiva antes de base-uri, para a ordem ficar legível
  const at = csp.findIndex(([name]) => name === 'base-uri');
  csp.splice(at === -1 ? csp.length : at, 0, [directive, [...sources]]);
}

/** Aplica as opções à CSP do modelo e devolve o arquivo _headers final. */
export function buildHeadersFile(template: string, options: HeadersOptions): string {
  return template
    .split(/\r?\n/)
    .map((line) => {
      const m = /^(\s+Content-Security-Policy:\s*)(.*)$/.exec(line);
      if (!m) return line;
      const csp = parseCsp(m[2] ?? '');
      if (options.supabase) {
        addSources(csp, 'connect-src', [options.supabase, options.supabase.replace(/^http/, 'ws')]);
      }
      if (options.captcha) {
        addSources(csp, 'script-src', [TURNSTILE_ORIGIN]);
        addSources(csp, 'frame-src', [TURNSTILE_ORIGIN]);
      }
      return `${m[1]}${csp.map(([name, values]) => [name, ...values].join(' ')).join('; ')}`;
    })
    .join('\n');
}
