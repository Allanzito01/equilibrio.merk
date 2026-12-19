# qa/ — testes adversariais e de conformidade

Testes escritos do ponto de vista de quem ataca, mais as varreduras que conferem
o repositório e os textos legais contra o código. Relatório e achados:
[`docs/reviews/p0-p1.md`](../docs/reviews/p0-p1.md).

```bash
npm --prefix supabase ci   # o qa/ reutiliza o PGlite instalado em supabase/
npm --prefix qa test       # node --test tests/
npm --prefix qa run lint   # sintaxe + nenhum .only/.skip esquecido
```

O `npm test` da raiz já roda `qa/` junto com `app/` e `supabase/`.

| Arquivo | O que ataca/confere |
|---|---|
| `tests/adversarial-edge.test.mjs` | IDOR, pending/disabled, escalada a admin, força bruta, enumeração, honeypot, XSS/injeção na entrada, CSRF/CORS — contra as migrations reais + Edge Functions no "Supabase falso" de `supabase/tests/support` |
| `tests/repo-security.test.mjs` | `_headers`/CSP, `index.html` sem script inline, front sem HTML cru, segredos (arquivos e histórico do git), `config.toml` |
| `tests/legal-consistency.test.mjs` | Promessas dos Termos/Política (gratuito, sem dados pessoais, números, prazos, eventos) × código |
| `../app/src/qa-adversarial.test.tsx` | XSS no painel do admin, mensagens e Markdown; redirecionamento aberto (Vitest, roda com os testes do app) |

## Achados abertos (`finding`)

`finding('QA-xx', nome, fn)` (em `tests/support/finding.mjs`) roda o comportamento
**esperado**. Enquanto o achado existir, aparece como `ok … # TODO QA-xx ABERTO`
sem quebrar o `npm test`. Quem corrigir verá o diagnóstico "parece CORRIGIDO":
troque `finding(...)` por `test(...)` para o teste passar a proteger contra
regressão. (Não usamos `{ todo: … }`: no Node 18.16 um todo que falha ainda faz o
processo sair com código 1.)
