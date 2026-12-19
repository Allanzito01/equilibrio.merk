// @ts-check
// Regera supabase/functions/_shared/common-passwords.js.
// Uso: baixe as listas do SecLists (MIT) para uma pasta e rode:
//   node supabase/scripts/build-common-passwords.mjs <pasta-com-as-listas>
// Arquivos esperados na pasta: xato-net-10-million-passwords-100000.txt, 10k-most-common.txt
// (de Passwords/Common-Credentials/ em github.com/danielmiessler/SecLists).
// A lista pt-BR fica versionada em _shared/common-passwords-ptbr.txt.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2];
if (!dir) {
  console.error('Uso: node supabase/scripts/build-common-passwords.mjs <pasta-com-as-listas>');
  process.exit(1);
}
const shared = join(dirname(fileURLToPath(import.meta.url)), '..', 'functions', '_shared');
const sources = [
  join(dir, 'xato-net-10-million-passwords-100000.txt'),
  join(dir, '10k-most-common.txt'),
  join(shared, 'common-passwords-ptbr.txt'),
];
const set = new Set();
for (const file of sources) {
  if (!existsSync(file)) throw new Error(`não encontrado: ${file}`);
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const p = line.trim().toLowerCase();
    if (p.length >= 10 && Buffer.byteLength(p) <= 72 && /^[\x20-\x7e]+$/.test(p)) set.add(p);
  }
}
const arr = [...set].sort();
writeFileSync(
  join(shared, 'common-passwords.js'),
  '// Gerado por supabase/scripts/build-common-passwords.mjs. NÃO editar à mão.\n' +
    '// Senhas comuns com 10+ caracteres (só elas importam: a regra mínima é 10).\n' +
    '// Fontes: SecLists (MIT) — Passwords/Common-Credentials/xato-net-10-million-passwords-100000.txt\n' +
    '// e 10k-most-common.txt (github.com/danielmiessler/SecLists) + lista pt-BR curada do projeto.\n' +
    '// Comparação sempre em minúsculas.\n' +
    `export const COMMON_PASSWORDS_COUNT = ${arr.length};\n` +
    `export const COMMON_PASSWORDS_RAW = ${JSON.stringify(arr.join('\n'))};\n`,
);
console.log(`${arr.length} senhas comuns gravadas.`);
