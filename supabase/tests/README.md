# Testes do banco (schema, RLS, rotinas) — PGlite + node:test

```bash
cd supabase
npm install        # só @electric-sql/pglite (Postgres 16 em WebAssembly)
npm test           # node --test tests/
npm run lint       # sintaxe, RLS em toda tabela, varredura de segredos
npm run audit      # npm audit --audit-level=high
```

Sem Docker na máquina, não há Supabase local. Cada arquivo de teste sobe um
Postgres **em memória** (PGlite), aplica `support/supabase-stub.sql` e depois
**todas** as migrations de `supabase/migrations/` em ordem — exatamente os mesmos
arquivos que irão para o projeto real.

## Por que `node:test` e não Vitest

Toda versão do Vitest que roda em Node 18 (a máquina tem 18.16, que não deve ser
trocada) depende de `tinypool` ≤ 2.1.1, com alerta **crítico**
(GHSA-5gmw-xhrv-c9v3 / GHSA-85c8-ppgw-ccpr); as versões corrigidas exigem
Node ≥ 20/22. A regra do projeto é `npm audit` sem high/critical, então usamos o
executor de testes **nativo** do Node (`node:test` + `node:assert/strict`): zero
dependências de teste. Os arquivos são `.mjs` com `// @ts-check` (JSDoc).

## O stub de `auth` (o que é falso e o que é real)

`support/supabase-stub.sql` imita só o necessário do Supabase:

| Item | No stub | No Supabase real |
|---|---|---|
| Papéis `anon`, `authenticated`, `service_role` (`bypassrls`) | criados | já existem |
| `auth.users` | colunas mínimas (`id`, `email`, metadados) | tabela do GoTrue |
| `auth.sessions` / `auth.refresh_tokens` | mínimas, com a mesma cascata | tabelas do GoTrue |
| `auth.uid()`, `auth.role()`, `auth.jwt()` | mesmas definições: leem `request.jwt.claims` | idem |
| Defaults permissivos do `public` (ALL para anon/authenticated) | **replicados de propósito** | idem |

Os defaults permissivos são replicados para provar que as migrations os
**revogam** (teste "tabelas criadas depois também nascem sem grant").

Como um teste "vira" um usuário (igual ao PostgREST):

```js
await asUser(db, userId, (d) => d.query('select * from public.profiles'));
// = set_config('request.jwt.claims', '{"sub": "...", "role": "authenticated"}') + SET ROLE authenticated
await asAnon(db, ...);     // SET ROLE anon
await asService(db, ...);  // SET ROLE service_role (bypassa RLS, como as Edge Functions)
```

Fora desses helpers, o teste roda como superusuário (equivale ao `postgres`, que é
quem o pg_cron usa para as rotinas).

## Limitações conhecidas

- **pg_cron** não existe no PGlite: a migration `0006` só emite um aviso; as
  funções `job_disable_inactive()` / `job_purge_audit()` são testadas chamando-as
  direto. O agendamento real deve ser conferido no projeto Supabase
  (`select * from cron.job;`).
- PGlite é Postgres **16**; o Supabase novo usa 17. O SQL usado é compatível com ambos.
- O GoTrue não roda aqui: a criação de usuário é simulada com `insert into auth.users`
  (o que dispara o mesmo trigger). O e-mail sintético foi verificado lendo o
  código-fonte do GoTrue (ver `docs/security.md`).
- `create-admin.test.mjs` usa um "Supabase falso" que traduz cada chamada REST/Auth
  do script em SQL no PGlite como `service_role`.

## Cobertura (resumo)

- `schema.test.mjs`: migrations aplicam; RLS ligado em todas as tabelas; anon sem
  nenhum grant; authenticated só SELECT; funções sem EXECUTE para anon; SECURITY
  DEFINER com `search_path` vazio; trigger cria profile `pending`/`user`, ignora
  metadados, recusa e-mail fora do domínio e usernames inválidos.
- `rls.test.mjs`: A não lê B; pending/disabled não passam em `is_active_user()`;
  usuário não altera `role`/`status`/`must_change_password` (nem com GRANT indevido,
  por causa do trigger-guarda); anônimo não lê nada; admin ativo lê
  profiles/audit/mensagens; admin desativado não; audit imutável e pseudônimo após
  exclusão da conta; mensagens apagadas com a conta; `admin_revoke_sessions`.
- `jobs.test.mjs`: inatividade desativa só quem passou de 3 meses (sem apagar
  dados, derrubando sessões, com audit, idempotente, sem tocar admin/pending);
  retenção apaga audit > 6 meses.
- `login-attempts.test.mjs`: 5 falhas → 15 min; janela; bloqueio não se estende;
  sucesso zera; 20 falhas por IP.
- `create-admin.test.mjs`: cria, idempotente, `--reset-password`, reativa admin,
  recusa promover sem flag, senha fraca, erros sem vazar a chave.

## Edge Functions (Parte 1)

As funções (`supabase/functions/_shared/`) são JavaScript ESM puro com
`// @ts-check`: rodam no Deno (produção) e no Node 18 (testes), sem build.
`support/edge.mjs` monta cada função com `createServer(handler, { env, fetch })`
e passa um `fetch` falso (`support/fake-supabase.mjs`) que traduz as chamadas:

| Chamada do adaptador | No falso |
|---|---|
| `POST /auth/v1/token?grant_type=password` | confere `fakehash:<senha>` em `auth.users`, cria `auth.sessions` e **chama o hook real** como `supabase_auth_admin` (desligável com `setupEdge({ hook: false })`) |
| `GET /auth/v1/user` | aceita o token só se a sessão ainda existir (como o GoTrue) |
| `POST/PUT/DELETE /auth/v1/admin/users` | insert/update/delete em `auth.users` (dispara o trigger de profile) |
| `/rest/v1/<tabela>` e `/rest/v1/rpc/<função>` | SQL como `service_role` (grants e RLS reais) |

Simplificações: senha "fakehash", JWT sem assinatura real ("fakesig"), filtros
PostgREST só `col=eq.valor`, `order` e `limit`. O tempo mínimo do login é
verificado com `sleep` falso (as esperas pedidas ficam em `e.sleeps`).
`support/webcrypto.mjs` expõe WebCrypto em `globalThis.crypto` (o Node 18 não
expõe; o Deno sim).

- `edge-http.test.mjs`: **um cenário real para cada um dos 15 códigos** do contrato (os 4 da Parte 4 pela função `share`),
  camada HTTP (método, JSON, 16 KB, CORS, configuração ausente, erro sem
  vazamento), validação, hash de IP e senha provisória.
- `edge-login.test.mjs`: sucesso, enumeração (mesmo corpo e tempo mínimo),
  bloqueio/desbloqueio por tempo, IP, pending/disabled com e sem hook.
- `edge-register.test.mjs`, `edge-admin.test.mjs` (escalonamento de privilégio,
  revogação imediata), `edge-account.test.mjs` (exclusão conforme a Política),
  `edge-contact.test.mjs`, `edge-sql.test.mjs` (migration 0007 e hook).
- `edge-qa-fixes.test.mjs`: correções da revisão QA (migration 0008): senha
  provisória fora do RLS (QA-02), IP confiável e tetos globais (QA-03), IP
  pseudônimo ao GoTrue e limpeza dos dados do GoTrue (QA-04), `admin.delete_user`
  e retenção de 30 dias para pendentes (QA-05), bloqueio do admin por
  username+IP (QA-06), CAPTCHA preparado e desligado (QA-01) e exemplos de
  `.env` (QA-10). O fake também simula o CAPTCHA do GoTrue, o Turnstile e a
  gravação de IP em `auth.sessions`.

## Listas (Parte 2)

- `lists.test.mjs`: RLS das 4 tabelas (dono lê; outro usuário e admin ativo
  recebem 0 linhas e não escrevem; pending/disabled/senha provisória barrados;
  anônimo sem acesso), escrita direta barrada pelo `list_guard`, guardas de
  vínculo e imutabilidade, cada op da `apply_list_ops` com idempotência, entrada
  inválida, rollback no meio do lote, tetos 50/30/300/500, finalize com
  `reuse` true/false, `nothing_checked`, arredondamento e unidade inteira x decimal.
- `lists-retention.test.mjs`: rotina da lixeira (30 dias) e cascata da exclusão.
- `edge-lists.test.mjs`: `account.export` com listas e compras; `account.delete`
  e `admin.delete_user` apagam tudo.

## Link compartilhado (Parte 4)

- `share-links.test.mjs` (migration 0017):
  - `share.create`/`share.cancel`/`share_status`;
  - o código e o token gravados só como hash;
  - 1 link ativo por lista e 20 links por dia;
  - a 6ª sessão;
  - a mesma resposta para código inválido, cancelado ou expirado;
  - só as ops do D4 (cada op proibida) e ids de outra lista;
  - a sessão depois de cancelar, vencer, finalizar ou mandar para a lixeira;
  - as marcas do comprador (forja e remoção);
  - os limites por sessão e o freio global;
  - isolamento de admin, outra conta, anon e `service_role`;
  - retenção, exportação e exclusão;
  - correções da 0018: sem freio global (QA-37), conta do dono (senha provisória,
    desativar/reativar, inatividade, troca de senha; QA-38) e marcas de direção nos
    nomes (QA-39).
- `edge-share.test.mjs`: a Edge Function `share` pela camada HTTP:
  - fluxo sem JWT;
  - envelope com `opIndex`;
  - 128 KB, CORS e 18+/aceite;
  - limite por IP em hash;
  - código, token e IP fora das requisições ao banco e do log;
  - `account.export`/`account.delete`;
  - 0018: 2 IPs não bloqueiam um terceiro (QA-37), handlers `admin`/`account`
    cancelam o link (QA-38), `\u0000`/surrogate solto nas ops e no apelido, no
    PGlite e com um PostgREST simulado que responde 400 (QA-40).

## Chaves de API do servidor (EQ_SERVICE_KEY)

- `edge-keys.test.mjs` (`functions/_shared/keys.js`; `docs/security.md` §8):
  - `EQ_SERVICE_KEY`/`EQ_ANON_KEY` com fallback para `SUPABASE_SERVICE_ROLE_KEY`/`SUPABASE_ANON_KEY`;
  - mensagem de configuração ausente;
  - chave nova (`sb_secret_`/`sb_publishable_`) só no `apikey`, legada com `apikey` + `Bearer`;
  - os headers de cada pedido ao Supabase falso num fluxo real, nos dois modos;
  - configuração mista sem vazar o Bearer da service_role.
- O Supabase falso tem dois modos de chave (`createFakeSupabase(db, { keys })`, `setupEdge({ keys })`):
  - `legacy` (padrão): as JWT legadas;
  - `new`: imita o gateway com as legadas desligadas. Só `sb_secret_`/`sb_publishable_` no `apikey`; chave no Bearer dá 401.
- Para rodar a suíte inteira no modo `new`:
  - bash: `EQ_TEST_KEYS=new npm --prefix supabase test`;
  - PowerShell: `$env:EQ_TEST_KEYS='new'; npm --prefix supabase test`.

## Grupos automáticos (0019)

- `item-categories.test.mjs`:
  - aprende ao criar um item numa sublista e ao movê-lo para outra; não aprende
    sem sublista, na mesma sublista, ao restaurar, no reenvio, nem pelo link
    compartilhado;
  - teto de 2000 (sai a de menor `hits` e mais antiga; lote de 199 numa conta
    cheia);
  - limpeza e corte do nome em 40, e as CHECKs;
  - RLS: outra conta e o admin não leem; ninguém do PostgREST escreve; conta
    inativa recusada;
  - grants;
  - cascata e semente da migration.
- `edge-lists.test.mjs`: `account.export` traz `itemCategories`, e
  `account.delete`/`admin.delete_user` apagam a memória.


## Itens em falta (0020)

- `item-unavailable.test.mjs`:
  - op `item.set_unavailable` do dono: marca, desmarca, é idempotente, recusa
    valores inválidos, outra conta e lista na lixeira; lote desfeito; `list_guard`;
  - invariantes com o pego (`checked: true` limpa; CHECK no banco);
  - `list.finalize`: retrato com o em falta sem preço; total e `price_points` só
    dos pegos; `nothing_checked`; lixeira; reaproveitar zera;
  - comprador do link: marca e desmarca com as marcas do D6, `share_read`, só na
    lista do link;
  - RLS e `account.export`.
