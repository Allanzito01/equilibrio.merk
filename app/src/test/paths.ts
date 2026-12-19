import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Pasta app/ (o Vitest roda com cwd = app/). Em jsdom, import.meta.url não é file://. */
export const appPath = (...parts: string[]) => resolve(process.cwd(), ...parts);

/** Versão oficial: "version" do package.json da raiz do repositório. */
export const rootVersion = (JSON.parse(readFileSync(appPath('..', 'package.json'), 'utf8')) as { version: string })
  .version;
