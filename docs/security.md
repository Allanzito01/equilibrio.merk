# Segurança — equilibrio.merk

> Documento vivo. Cada parte acrescenta sua seção. Seção 1: **banco (Parte 0)**.
> Seção 2: **Edge Functions (Parte 1)**. Front e cabeçalhos do site entram nas
> próximas seções.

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

## 2. Edge Functions — cadastro, login, admin, conta e contato (Parte 1)

Código em `supabase/functions/`: cada função tem só um `index.ts` (entrada no
Deno) e a lógica fica em `_shared/` (JavaScript com `// @ts-check`), testada no
Node. Contrato final: [`docs/api.md`](api.md).

### 2.1 Princípios

- **Zero dependências** nas funções: falam com o GoTrue (`/auth/v1`) e o
  PostgREST (`/rest/v1`) só com `fetch`. Nada de supabase-js nem pacote npm em
  produção (`npm audit --omit=dev`: 0). O lint barra imports não relativos e `console.log`.
- **O servidor decide tudo.** O papel (admin) e o status vêm do banco a cada
  chamada, nunca do corpo nem de claims do JWT. O id do usuário vem do token
  validado pelo GoTrue (`GET /auth/v1/user`, que confere assinatura, validade e
  **se a sessão ainda existe**). Sessão revogada = token recusado na hora.
- **Repositório público:** nenhum segredo no código. Secrets só no Supabase:
  `IP_HASH_SALT` (≥ 32 chars) e `ALLOWED_ORIGINS` (modelo em
  `supabase/functions/.env.example`). Sem sal ou com configuração incompleta, as
  funções **falham fechadas** (`internal`) e avisam no log.
- **Erros não vazam detalhes:** exceções inesperadas viram `internal` com
  mensagem genérica; o log do servidor registra só tipo/mensagem técnica, nunca o
  corpo da requisição (senhas não aparecem em log — há teste).
- `verify_jwt = false` no gateway (funções anônimas + chaves novas não-JWT); a
  verificação é feita no código para quem exige login.

### 2.2 Camada HTTP (`_shared/http.js`)

POST + `application/json` obrigatórios; corpo ≤ 16 KB; JSON inválido →
`invalid_input`. CORS por lista branca (`ALLOWED_ORIGINS`) e, além do CORS, o
servidor **recusa** requisições de navegador vindas de outra origem. Respostas com
`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer` e CSP `default-src 'none'`.

### 2.3 Cadastro (register)

Honeypot (`website`) responde sucesso sem criar nada; 5 cadastros/hora por IP;
teto de **20 pendentes**; username com a regra do banco; as três caixas e a
versão vigente dos Termos são obrigatórias (teste garante que a versão no código
é a de `docs/legal/*.md`). Usuário criado pela admin API com e-mail sintético
confirmado → trigger cria o profile **pending**. Se gravar o aceite falhar, o
usuário recém-criado é apagado (nada fica pela metade).

**Política de senha** (`_shared/validate.js`): ≥ 10 caracteres (admin ≥ 14),
≤ 72 bytes (limite do bcrypt), fora da lista offline de **2.379 senhas comuns com
10+ caracteres** (SecLists, licença MIT, top 100 mil + 10 mil, mais uma lista
pt-BR curada, em `_shared/common-passwords*.{js,txt}`; regenerar com
`supabase/scripts/build-common-passwords.mjs`), ≥ 4 caracteres distintos, não ser
sequência de teclado/alfabeto/números e não conter o username. A lista só precisa
das senhas com 10+ caracteres, porque as menores já são recusadas pelo tamanho.

### 2.4 Login

- Ordem: bloqueio vigente? → busca do profile + password grant (mesmo trabalho
  para quem existe e quem não existe) → em falha, conta tentativa
  (`login_register_failure`) e grava `login_fail` (com `target_id` se a conta
  existe, para o painel destacar ataques ao admin) e `lockout` quando bloqueia.
- **Enumeração:** senha errada, usuário inexistente e username malformado dão o
  **mesmo corpo** (`invalid_credentials`). Toda resposta do login (inclusive
  sucesso e erro interno) é estendida até **700 ms + 0–99 ms aleatórios**, o que
  esconde a diferença de tempo do bcrypt do GoTrue. Há teste para os dois casos.
- **Bloqueio:** 5 falhas/username em 15 min ou 20/IP → `locked` por 15 min
  (vale também para nomes inexistentes, então o bloqueio não revela se a conta
  existe). Falhas durante o bloqueio não o estendem.
- `pending_approval` / `account_disabled` **só depois da senha certa**.
- Login ok: zera o contador do username, grava `last_seen_at` e `login_ok`.

### 2.5 Hook "Custom Access Token" (migration 0007)

O GoTrue chama `public.custom_access_token_hook` a cada emissão **e renovação**
de token. Ele:
1. **recusa** emitir token para conta que não está `active` (inclusive quem chamar
   o GoTrue direto com a anon key, pulando a Edge Function). O hook roda só
   depois de a senha ser conferida, então a recusa não revela nada a quem não
   sabe a senha;
2. grava `last_seen_at` (no máx. 1x/hora). Sem isso, quem usa o app só
   renovando a sessão seria desativado pela rotina de 3 meses.

Só `supabase_auth_admin` executa o hook. **Precisa ser ligado no painel** do
projeto hospedado (Authentication → Hooks); localmente está em `config.toml`.
Sem o hook, o login continua seguro (a função derruba a sessão de contas não
ativas), mas o item 2 deixa de funcionar.

### 2.6 Painel do admin

Só admin **ativo** e sem senha provisória; a checagem acontece antes de ler o
corpo. Contas de admin (inclusive a própria) não são ativadas, desativadas nem
recebem senha provisória pelo painel, só pelo script. Isso evita que o admin
se tranque para fora ou que uma sessão de admin roubada derrube o outro admin.

- **Desativar** = status `disabled` + `admin_revoke_sessions` (apaga
  `auth.sessions`/refresh tokens): todos os aparelhos caem na hora. O access token
  restante (≤ 1 h) já é recusado pelo GoTrue (sessão inexistente) e pelo RLS
  (`is_active_user()`), e o hook impede novos tokens.
- **Senha provisória:** 16 caracteres sem ambíguos (≈ 92 bits), sorteio com
  rejeição (sem viés), devolvida uma única vez e não guardada em lugar nenhum;
  `must_change_password = true` e sessões derrubadas.
- Histórico e mensagens vêm de funções SQL exclusivas do `service_role`
  (`admin_audit_feed`, `admin_messages_feed`); nunca há conteúdo de listas.

### 2.7 Minha conta

- **Trocar senha:** confere a senha atual (com o mesmo bloqueio do login), aplica
  a política, encerra **todas as outras sessões**
  (`admin_revoke_other_sessions`, mantendo a atual pelo `session_id` do token) e
  limpa `must_change_password`.
- **Baixar meus dados:** JSON com conta, mensagens e eventos de segurança (sem
  hash de IP nem segredos).
- **Excluir conta:** confere a senha; grava `account_delete` (só ids pseudônimos +
  ip_hash) e apaga o usuário no GoTrue (definitivo, `should_soft_delete: false`).
  A cascata apaga profile, mensagens e sessões (Política, item 6). O admin não se
  exclui por aqui.
- Com senha provisória, só a troca de senha é permitida.

### 2.8 Contato

Anônimo ou logado; honeypot; limpeza de caracteres de controle e de inversão de
texto (bidi); 5 mensagens/hora por IP e 10/dia por conta (`rate_limits`, janela
fixa). O remetente vem do token, nunca do corpo.

### 2.9 Hash de IP

`ip_hash = HMAC-SHA-256(IP_HASH_SALT, ip)` em hex. O contrato fala em "SHA-256 com
sal", e o HMAC é a forma correta disso (sem extensão de tamanho). O IP vem do
primeiro valor de `X-Forwarded-For`, posto pelo gateway do Supabase. O IP em
texto aberto nunca é gravado.

### 2.10 Riscos conhecidos e pendências

- **Login direto no GoTrue:** a anon key é pública. Alguém pode tentar senhas
  direto em `/auth/v1/token`, sem passar pela Edge Function, e com isso escapar do
  bloqueio de 5/15 min. Proteções que já existem: limite por IP do próprio GoTrue
  (`sign_in_sign_ups`), senhas fortes e o hook (conta não ativa não recebe token).
  **Recomendação (card futuro):** CAPTCHA no login (Cloudflare Turnstile,
  suportado pelo Supabase Auth). Isso exige mudar o contrato para o front enviar o
  token do CAPTCHA.
- **Limite por IP do GoTrue x Edge Function:** as chamadas ao GoTrue saem do IP
  da Edge Function, e a função repassa `X-Forwarded-For` com o IP do cliente.
  **Verificar no projeto hospedado** se o limite do GoTrue não está somando todos
  os usuários num único IP; se estiver, ajustar o limite no painel.
- Conferir no projeto real, ao publicar: hook ligado; secrets definidos; e um
  teste ponta a ponta (cadastro → aprovação → login → desativar).

### 2.11 Testes

`cd supabase && npm test` (node:test + PGlite). As funções rodam contra um
**Supabase falso** (`tests/support/fake-supabase.mjs`): cada chamada ao GoTrue
ou ao PostgREST vira SQL no PGlite como `service_role` ou `supabase_auth_admin`.
Assim os testes exercitam as migrations, os grants, o RLS e o hook reais. Há
cobertura de todos os 11 códigos do contrato, bloqueio/desbloqueio por tempo,
enumeração (corpo e tempo) e escalonamento de privilégio (não admin, token
forjado, claims falsas). O mutation check manual de 19/12/2026 testou 11
mutações, e todas derrubaram testes.

## 3. Revisão QA e testes adversariais (Partes 0 e 1)

Revisão independente (OWASP ASVS N1 + Top 10) em
[`docs/reviews/p0-p1.md`](reviews/p0-p1.md): achados QA-01 a QA-12, com severidade,
arquivo:linha e correção sugerida. Os testes adversariais ficam em `qa/` (rodam no
`npm test` da raiz) e em `app/src/qa-adversarial.test.tsx`. Achados ainda abertos
aparecem como `# TODO QA-xx ABERTO` na saída, sem quebrar a suíte.
