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
