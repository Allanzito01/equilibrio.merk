import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Única fonte da versão do sistema: o campo "version" do package.json da RAIZ do repositório. */
export const rootPackageJson = fileURLToPath(new URL('../../package.json', import.meta.url));

export function readAppVersion(): string {
  const { version } = JSON.parse(readFileSync(rootPackageJson, 'utf8')) as { version?: unknown };
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error(`package.json da raiz sem "version" válida: ${String(version)}`);
  }
  return version;
}
