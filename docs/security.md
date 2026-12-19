# Segurança — equilibrio.merk

> Documento vivo. Cada parte acrescenta sua seção. Esta versão cobre o **banco
> (Parte 0)**: schema, RLS, rotinas e criação do admin. Edge Functions (P1),
> front e cabeçalhos HTTP entram nas próximas seções.

## 1. Banco de dados e RLS (Parte 0)

### 1.1 Princípio: padrão negar

- **RLS ligado em todas as tabelas** do schema `public` (teste automático falha
  se alguma tabela ficar sem RLS; o `npm run lint` também confere cada migration).
- O Supabase dá, por padrão, `ALL` em tabelas/funções novas para `anon` e
  `authenticated`. A migration `0001` **revoga esses defaults** (`alter default
  privileges ... revoke`). Consequência para a Parte 2+: **toda tabela nova precisa
  de `grant` explícito e de políticas explícitas**, senão ninguém (exceto o
  servidor) a acessa.
- `anon` não tem **nenhum** privilégio em tabela nem função do `public`.
- `authenticated` só tem `SELECT` (filtrado por RLS) em `profiles`, `audit_log` e
  `admin_messages`. **Nenhuma escrita direta** pelo cliente: toda escrita passa
  pelas Edge Functions com `service_role`.
- `login_attempts` e as rotinas (`job_*`) não são acessíveis por clientes.

### 1.2 Tabelas

| Tabela | Quem lê | Quem escreve | Observações |
|---|---|---|---|
| `profiles` | o próprio usuário (qualquer status); admin **ativo** lê todos | só servidor (Edge Functions / script) | trigger-guarda barra escrita de `anon`/`authenticated` mesmo se alguém conceder GRANT por engano |
| `audit_log` | admin ativo | servidor (insert) | **imutável** (nenhum UPDATE); sem username e sem IP em claro (só `ip_hash` SHA-256 com sal); retenção 6 meses |
| `login_attempts` | ninguém (só servidor) | servidor | 5 falhas/username em 15 min → 15 min; 20 falhas/IP em 15 min → 15 min |
| `admin_messages` | remetente (as próprias); admin ativo (todas) | servidor (Edge Function `contact`) | até 2000 caracteres; apagadas junto com a conta |

### 1.3 Funções auxiliares

- `is_active_user()` — `true` só se o JWT pertence a um profile `status='active'`.
  **Toda política de dados de app (Parte 2+) deve usá-la.** Desativar uma conta
  corta o acesso **na hora**, mesmo com access token ainda válido.
- `is_admin()` — admin com `status='active'`. **Nunca** usar para liberar conteúdo
  de listas: o admin não vê listas (Parte 2 terá RLS que o exclui).
- Ambas são `SECURITY DEFINER` com `search_path` vazio (evita recursão de RLS e
  sequestro de `search_path`); EXECUTE só para `authenticated` e `service_role`.
- `admin_revoke_sessions(user_id)` — apaga `auth.sessions` (e, em cascata, os
  refresh tokens) do usuário. Só `service_role`. Usada ao desativar conta, trocar
  senha e no `create-admin --reset-password`. Combinada com `is_active_user()`,
  cumpre a promessa da Política de "desativar derruba as sessões em todos os
  aparelhos" (o access token restante, ≤ 1 h, já é barrado pelo RLS por status).
- `login_lock_status`, `login_register_failure`, `login_register_success` — lógica
  de bloqueio para a Edge Function `login`. Só `service_role`.

### 1.4 Cadastro e e-mail sintético

- Trigger `on_auth_user_created`: todo `auth.users` novo ganha profile
  `status='pending'`, `role='user'`. O username é extraído do e-mail sintético;
  **metadados enviados pelo cliente são ignorados** (ninguém se cadastra como admin
  ou ativo). E-mail fora de `@users.equilibrio-merk.invalid` ou username inválido
  ⇒ a criação do usuário **falha**.
- Regra do username (banco, script e — obrigatório — Edge Function/front):
  minúsculo, 3–30 caracteres, `^[a-z0-9_-]+(\.[a-z0-9_-]+)*$` (sem ponto no
  início/fim nem `..`). Único (a normalização em minúsculas torna-o único sem
  diferenciar maiúsculas). O username **não muda** depois do cadastro.

**Verificação do GoTrue com `<username>@users.equilibrio-merk.invalid`
(feita em 19/12/2026, lendo o código-fonte de `supabase/auth`, branch master):**

- `POST /admin/users` (usado pelo register e pelo script) chama só
  `validateEmail` (`internal/api/mail.go`): vazio, > 255 chars e
  `checkmail.ValidateFormat` (regex RFC 5322 *dot-atom*). **Não há bloqueio de TLD
  reservado nem consulta DNS/MX** nesse fluxo. O e-mail é gravado em minúsculas.
  Com `email_confirm: true` o usuário já nasce confirmado e **nenhum e-mail é enviado**.
- `POST /token?grant_type=password` não valida formato nem DNS; exige provider
  Email ligado e usuário confirmado. Ele **não** converte para minúsculas: a Edge
  Function deve sempre montar o e-mail com o username já em minúsculas.
- O bloqueio de `.invalid`/`.test`/`.local` e a checagem MX existem só no
  validador estendido (`internal/mailer/validateclient`), que roda **apenas ao
  enviar e-mail** e **só** se `GOTRUE_MAILER_EMAIL_VALIDATION_EXTENDED=true` ou
  `EMAIL_VALIDATION_SERVICE_URL` estiver configurado — ambos desligados por padrão.
- O regex do checkmail recusa ponto no início/fim e `..` no local-part — por isso
  a regra do username acima.
- **Conclusão:** viável. **Pendência (não bloqueante):** confirmar no projeto
  hospedado, quando existir, criando 1 usuário de teste pelo `create-admin`
  (o hospedado pode rodar build diferente). **Alternativa se um dia for recusado:**
  trocar o domínio por um subdomínio real do dono sem MX (ex.:
  `users.<dominio-do-dono>`), mantendo o resto igual; último recurso: identidade
  por `phone` sintético (a admin API aceita), que exigiria provider Phone ligado.
- Consequências: nunca usar fluxos que **enviam** e-mail (recuperação por e-mail,
  magic link, convite, troca de e-mail). Recuperação de senha de usuário = senha
  provisória pelo admin; do admin = só pelo script.

### 1.5 Rotinas (pg_cron)

| Job | Quando (UTC) | O que faz |
|---|---|---|
| `equilibrio_disable_inactive` | 03:17 diário | `active` + `role='user'` sem acesso há **3 meses** (`coalesce(last_seen_at, created_at)`) → `disabled` / `inactivity`; derruba sessões; grava `inactivity_disable`. **Não apaga dados.** |
| `equilibrio_purge_audit` | 03:37 diário | apaga `audit_log` com mais de **6 meses** e contadores de login com mais de 1 dia (preserva bloqueio vigente) |

- **Decisão:** admins não são desativados por inatividade. Desativar o único
  admin trancaria o painel; ele só voltaria pelo script. O admin é protegido por
  senha ≥ 14 e bloqueio de tentativas.
- A migration `0006` é idempotente (remove e recria os jobs) e só avisa quando
  pg_cron não existe (testes). Conferir no projeto real: `select jobname, schedule from cron.job;`.

### 1.6 Exclusão de conta e LGPD (o que o banco garante)

- Apagar o usuário em `auth.users` apaga em cascata `profiles` e
  `admin_messages` dele. (Parte 2: listas, mercados e links **devem** referenciar
  `auth.users(id) on delete cascade` — a Política promete isso.)
- `audit_log` **não** tem FK para usuários: os eventos ficam até completar 6 meses
  só com ids pseudônimos (`actor_id`/`target_id`) e `ip_hash`, **sem username**
  (o profile some), como diz a Política, itens 6 e 7.

### 1.7 Criação/recuperação do admin (`scripts/create-admin.mjs`)

- Único caminho para criar um admin (nunca pelo "Registre-se") e para recuperar a
  senha dele. Sem dependências npm (menor superfície de ataque).
- Lê `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` do `.env` local (no
  `.gitignore`; modelo em `.env.example`) ou do ambiente. `https` obrigatório.
- Senha: pedida no terminal sem eco (duas vezes) ou `ADMIN_PASSWORD` no ambiente
  (nunca no `.env`). Regras: ≥ 14 caracteres, ≤ 72 bytes (limite do bcrypt), sem
  espaços nas pontas, variada, sem conter o username.
- Idempotente: rodar de novo só garante `role=admin`/`status=active`; não pede
  senha. `--reset-password` troca a senha **e derruba todas as sessões**;
  `--promote-existing` é exigido para promover um usuário comum (evita promoção
  acidental). Grava `register`/`activate`/`password_change` no audit.
- Nunca imprime senha nem chave; erros inesperados não mostram detalhes internos.

```bash
cp .env.example .env    # preencha SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY
node scripts/create-admin.mjs --username <seu-admin>
node scripts/create-admin.mjs --username <seu-admin> --reset-password
```

### 1.8 Configuração do Auth (`supabase/config.toml`)

- Cadastro público do GoTrue **desligado** (`[auth] enable_signup = false`); a
  admin API continua criando usuários (register/script).
- Provider Email **ligado** (`[auth.email] enable_signup = true` — no CLI essa chave
  liga o provider; desligá-la quebraria o login). Confirmação de e-mail desligada.
- Access token 1 h com rotação de refresh token; inatividade de sessão 30 dias
  (`[auth.sessions]` exige plano Pro no hospedado — no gratuito, o front aplica os
  30 dias e a rotina de 3 meses desativa contas paradas).
- Senha mínima do GoTrue 10 (register exige também a lista de senhas comuns).
- Realtime, Storage e Inbucket desligados (não usados).
- Região do projeto hospedado: São Paulo (`sa-east-1`), escolhida na criação.

### 1.9 Testes e verificação

- `cd supabase && npm test` — PGlite + `node:test` (ver `supabase/tests/README.md`,
  inclusive o stub de `auth` e por que não Vitest).
- `npm run lint` (sintaxe, RLS por migration, varredura de segredos) e
  `npm run audit` (sem high/critical; hoje: 0 vulnerabilidades).
- Mutation check manual feito em 19/12/2026: trocar a política "próprio profile"
  por `true`, afrouxar `is_active_user()`, remover o revoke de defaults, conceder
  ALL em profiles e aceitar role vindo de metadados — **cada mutação derrubou
  testes**.
