import { readFileSync } from 'node:fs';

/**
 * Lê os cabeçalhos globais (bloco "/*") de public/_headers (formato Cloudflare Pages).
 * Usado pelo `vite preview` para que os testes E2E rodem sob a MESMA CSP da produção.
 */
export function readGlobalHeaders(file: string): Record<string, string> {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const headers: Record<string, string> = {};
  let inGlobal = false;
  for (const raw of lines) {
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
