// @ts-check
// Lint sem dependências (ESLint 9 exige Node ≥ 18.18; a máquina tem 18.16):
//  1. sintaxe de todo .mjs (node --check);
//  2. toda tabela criada numa migration tem RLS ligado na mesma migration;
//  3. nenhum segredo com cara de chave real nos arquivos versionados desta parte.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const problems = [];

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const files = [...walk(join(root, 'supabase')), ...walk(join(root, 'scripts'))];

for (const f of files.filter((f) => /\.(mjs|js)$/.test(f))) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    problems.push(`${relative(root, f)}: erro de sintaxe\n${/** @type {any} */ (e).stderr}`);
  }
}

// Edge Functions rodam no Deno e não têm dependências: só imports relativos.
for (const f of files.filter((f) => /functions[\\/].*\.(js|ts)$/.test(f))) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/g)) {
    const spec = m[1] ?? m[2];
    if (!spec.startsWith('./') && !spec.startsWith('../')) {
      problems.push(`${relative(root, f)}: import não relativo "${spec}" (Edge Functions sem dependências)`);
    }
  }
  if (/\bconsole\.(log|info|debug)\(/.test(src)) problems.push(`${relative(root, f)}: console.log/info/debug (risco de logar dados)`);
}

for (const f of files.filter((f) => /migrations[\\/]\d{4}_.*\.sql$/.test(f))) {
  const sql = readFileSync(f, 'utf8').toLowerCase();
  for (const m of sql.matchAll(/create table (?:if not exists )?([a-z_]+\.[a-z_]+)/g)) {
    if (!sql.includes(`alter table ${m[1]} enable row level security`)) {
      problems.push(`${relative(root, f)}: ${m[1]} sem "enable row level security"`);
    }
  }
}

const secretPatterns = [
  /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, // JWT (anon/service key)
  /sb_secret_[A-Za-z0-9_-]{10,}/,
  /sb_publishable_[A-Za-z0-9_-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
for (const f of [
  ...files,
  join(root, '.env.example'),
  join(root, 'supabase', 'functions', '.env.example'),
  join(root, 'supabase', 'functions', 'dev.env.example'),
]) {
  let text;
  try {
    text = readFileSync(f, 'utf8');
  } catch {
    continue;
  }
  for (const re of secretPatterns) {
    if (re.test(text)) problems.push(`${relative(root, f)}: parece conter um segredo (${re.source.slice(0, 20)}…)`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`lint ok: ${files.length} arquivos verificados`);
