// @ts-check
// Achados de QA ainda abertos viram testes que RODAM de verdade, mas não quebram
// o `npm test` enquanto o achado não for corrigido.
//
// Por que não `test(nome, { todo }, fn)`: no Node 18.16 um todo que falha ainda
// faz o processo sair com código 1 (bug do executor). Aqui a falha é capturada e
// o teste é marcado com t.todo(...), aparecendo como "ok … # TODO QA-xx ABERTO".
// Quando o achado for corrigido, o teste passa sozinho e avisa (diagnóstico)
// para trocar `finding(...)` por um `test(...)` normal — aí ele passa a proteger.
import { test } from 'node:test';

/**
 * @param {string} id ex.: "QA-02"
 * @param {string} name o comportamento ESPERADO (seguro)
 * @param {() => Promise<void> | void} fn asserções do comportamento esperado
 * @param {string} [report] relatório que descreve o achado
 */
export function finding(id, name, fn, report = 'docs/reviews/p0-p1.md') {
  test(`[${id}] ${name}`, async (t) => {
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
      t.todo(`${id} ABERTO (ver ${report}): ${msg}`);
      return;
    }
    t.diagnostic(`${id} parece CORRIGIDO: troque finding(...) por test(...) para o teste passar a proteger.`);
  });
}
