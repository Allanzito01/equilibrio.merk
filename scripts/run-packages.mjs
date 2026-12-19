#!/usr/bin/env node
// Roda um script npm em cada pacote do repositório (app/, supabase/) que exista
// e que declare esse script. Falha se algum falhar. Sem dependências.
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = process.argv[2];
if (!script) {
  console.error('uso: node scripts/run-packages.mjs <script>');
  process.exit(2);
}

// qa/: testes adversariais (usa o PGlite instalado em supabase/ — rode supabase antes).
const packages = ['app', 'supabase', 'qa'];
let ran = 0;
let failed = [];
for (const pkg of packages) {
  const manifest = join(root, pkg, 'package.json');
  if (!existsSync(manifest)) {
    console.log(`\n— ${pkg}/: sem package.json, pulando`);
    continue;
  }
  const { scripts = {} } = JSON.parse(readFileSync(manifest, 'utf8'));
  if (!scripts[script]) {
    console.log(`\n— ${pkg}/: sem script "${script}", pulando`);
    continue;
  }
  console.log(`\n▶ ${pkg}/: npm run ${script}`);
  const result = spawnSync('npm', ['--prefix', pkg, 'run', script], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  ran += 1;
  if (result.status !== 0) failed.push(pkg);
}

if (ran === 0) {
  console.error(`nenhum pacote tem o script "${script}"`);
  process.exit(1);
}
if (failed.length) {
  console.error(`\n✖ falhou em: ${failed.join(', ')}`);
  process.exit(1);
}
console.log(`\n✔ "${script}" passou em ${ran} pacote(s)`);
