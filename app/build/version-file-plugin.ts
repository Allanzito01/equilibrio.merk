import type { Plugin } from 'vite';

/** Conteúdo de /version.json: a versão da raiz (a mesma embutida no JS como __APP_VERSION__). */
export function versionFileContent(version: string): string {
  return `${JSON.stringify({ version })}\n`;
}

/**
 * Gera `<outDir>/version.json` no build e o serve no `vite dev`. O app compara com a versão
 * embutida para avisar "Nova versão disponível" mesmo se o service worker falhar. Fica fora do
 * precache (globPatterns não inclui .json) e vai com Cache-Control: no-cache (public/_headers).
 */
export function versionFile(version: string): Plugin {
  return {
    name: 'equilibrio-version-file',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: versionFileContent(version) });
    },
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(versionFileContent(version));
      });
    },
  };
}
