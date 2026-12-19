import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';
import { buildHeadersFile, parseGlobalHeaders, supabaseOrigin } from './headers';

/**
 * Gera `<outDir>/_headers` a partir de `public/_headers` (modelo) e das variáveis do build.
 * - Build de PRODUÇÃO sem VITE_SUPABASE_URL válida (ou sem a anon key) → falha, para nunca
 *   publicar um app que não conecta ou com CSP aberta.
 * - `vite preview` aplica exatamente o arquivo gerado (os E2E provam a CSP real).
 */
export function securityHeaders(): Plugin {
  let config: ResolvedConfig;
  let headersText = '';

  return {
    name: 'equilibrio-security-headers',
    configResolved(resolved) {
      config = resolved;
    },
    buildStart() {
      const env = config.env as Record<string, string | undefined>;
      const supabase = supabaseOrigin(env.VITE_SUPABASE_URL);
      if (config.mode === 'production') {
        if (!supabase) {
          this.error(
            'VITE_SUPABASE_URL ausente ou inválida (use https://<projeto>.supabase.co). ' +
              'O build de produção precisa do endereço exato do projeto para a CSP (connect-src). Veja app/.env.example.',
          );
        }
        if (!env.VITE_SUPABASE_ANON_KEY?.trim()) {
          this.error('VITE_SUPABASE_ANON_KEY ausente: o build de produção não conectaria ao Supabase. Veja app/.env.example.');
        }
      }
      const template = readFileSync(resolve(config.root, 'public/_headers'), 'utf8');
      headersText = buildHeadersFile(template, { supabase, captcha: Boolean(env.VITE_CAPTCHA_SITE_KEY?.trim()) });
    },
    writeBundle(options) {
      const dir = options.dir ?? resolve(config.root, config.build.outDir);
      writeFileSync(join(dir, '_headers'), headersText);
    },
    configurePreviewServer(server) {
      const file = resolve(config.root, config.build.outDir, '_headers');
      const headers = parseGlobalHeaders(readFileSync(file, 'utf8'));
      server.middlewares.use((_req, res, next) => {
        for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
        next();
      });
    },
  };
}
