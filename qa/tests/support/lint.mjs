// @ts-check
// Lint sem dependências do pacote qa/: sintaxe de todo .mjs (node --check) e
// nenhum teste esquecido com .only/.skip (que esconderia achados).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const qa = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** @param {string} dir @returns {string[]} */
const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    if (n === 'node_modules') return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const problems = [];
for (const f of walk(qa).filter((x) => x.endsWith('.mjs'))) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    problems.push(`${relative(qa, f)}: erro de sintaxe\n${/** @type {any} */ (e).stderr}`);
  }
  if (/\b(it|test|describe)\.(only|skip)\s*\(|\{\s*(only|skip)\s*:\s*true/.test(readFileSync(f, 'utf8'))) {
    problems.push(`${relative(qa, f)}: .only/.skip esconde testes`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('qa lint ok');
