# Front-end (app/) — guia rápido

PWA em React 18 + TypeScript (strict) + Vite 7 + vite-plugin-pwa. Interface em pt-BR.

## Node: runtime local do projeto (Node 22)

A máquina tem Node 18.16 global (não deve ser trocado). As versões **corrigidas** das ferramentas
(Vite ≥ 7, Vitest ≥ 4.1.12, ESLint 9 + typescript-eslint 8, Playwright ≥ 1.55) exigem Node ≥ 20:
com as versões compatíveis com Node 18 o `npm audit` acusava 3 alertas críticos e 8 altos.

Solução (prevista no contrato técnico): o pacote `node@22.24.0` é dependência de desenvolvimento do
`app/`. O `npm run <script>` põe `app/node_modules/.bin` na frente do PATH, então **todos os scripts
do app rodam em Node 22** sem mexer no Node global. Confira: `node -v` → 18.16; `npm --prefix app exec -- node -v` → 22.24.

- Instalar: `npm --prefix app install` (o npm global instala normalmente).
- Navegador dos testes E2E (uma vez): `npm --prefix app run e2e:install`.

## Comandos

Da raiz (rodam em cada pacote que existir — `app/` e, quando chegar, `supabase/`):

| Comando | O que faz |
| --- | --- |
| `npm test` | testes unitários/componentes (Vitest) |
| `npm run lint` | ESLint (zero avisos) |
| `npm run audit` | `npm audit --audit-level=high` (falha se houver alto/crítico) |
| `npm run build` | build de produção do app |

Só no app (`npm --prefix app run <script>`): `dev`, `build`, `preview`, `typecheck`,
`test:e2e` (Playwright contra o build de produção), `screenshots` (gera `docs/design/exemplo-*.png`),
`icons` (regera os ícones PNG provisórios).

> Builds e E2E na máquina compartilhada: `orkestrai heavy -- node "<npm-cli.js>" --prefix app run test:e2e`.

O E2E sobe `vite preview` na porta **4391** (configurável com `E2E_PORT`) e nunca reaproveita um
servidor já aberto — a 4173 padrão do Vite pode estar ocupada por outro app da máquina.

## Versão do sistema

Fonte única: campo `version` do `package.json` da **raiz**. O Vite injeta `__APP_VERSION__` no build
e o rodapé de crédito mostra "V 0.1.0" em todas as telas. Diário: `CHANGELOG.md` (atualizado pelo líder).

## Estrutura

```
app/
  build/            utilidades do build (lê _headers, lê a versão da raiz)
  e2e/              Playwright: smoke.spec.ts, screenshots.spec.ts
  public/           _headers (segurança), _redirects (SPA), ícones, favicon
  src/lib/          router (sem dependências), supabase.ts, api.ts (+ api-mock.ts), validation, format, limit
  src/components/   Button, Field, Checkbox, Alert, Header, TotalFooter, CreditFooter, PageLayout, Icon
  src/pages/        Home, 404, exemplo/ (tela-exemplo de aprovação do visual)
  src/styles/       tokens.css (design tokens), base, components, pages, credit-footer
```

## Roteamento

Roteador próprio, mínimo (`src/lib/router.tsx` + `navigation.ts`): o react-router 6 tem alertas
"high" sem correção na v6. Só aceita caminhos internos (recusa `//host`, `https:`, `\`, controles).
Rotas em `src/routes.ts`. Cloudflare Pages: `public/_redirects` manda tudo para `index.html`.

## API (Edge Functions)

`src/lib/api.ts` segue o contrato (POST JSON, `{ ok, data } | { ok, error: { code, message } }`).
Respostas fora do formato e falhas de rede viram mensagens genéricas (não vazam detalhes).
Com `VITE_API_MOCK=true` usa `api-mock.ts` — **nunca** em build de produção (o código simulado nem
entra no bundle). Username: mesma regra do banco/GoTrue (`src/lib/validation.ts`).

## Segurança no front

- `public/_headers`: CSP estrita (`script-src 'self'`, `style-src 'self'`, sem inline/eval,
  `connect-src` só o próprio site e `*.supabase.co` — **trocar pela URL exata do projeto quando
  existir**), HSTS, nosniff, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`,
  Permissions-Policy (microfone só `self`), COOP/CORP.
- O `vite preview` aplica os mesmos cabeçalhos, então o E2E prova que o app funciona sob a CSP real.
- Service worker não guarda respostas da API em cache (só os arquivos do app).
- ESLint bloqueia `dangerouslySetInnerHTML`, `eval`, `target="_blank"` sem `rel`.
