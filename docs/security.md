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

- `is_active_user()` — `true` só se o JWT pertence a um profile `status='active'`
  **e sem senha provisória** (`must_change_password = false`, desde a 0008/QA-02).
  **Toda política de dados de app (Parte 2+) deve usá-la.** Desativar uma conta
  corta o acesso **na hora**, mesmo com access token ainda válido.
- `is_admin()` — admin com `status='active'` e sem senha provisória. **Nunca** usar
  para liberar conteúdo de listas: o admin não vê listas (Parte 2 terá RLS que o exclui).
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
| `equilibrio_purge_stale_pending` | 03:27 diário | exclui cadastro `pending` **não aprovado em 30 dias** (mesma cascata da exclusão de conta; audit `account_delete` só com o id). QA-05, migration 0008 |
| `equilibrio_scrub_auth_data` | 03:47 diário | apaga o log técnico do GoTrue (`auth.audit_log_entries`) com mais de **7 dias** e zera IP/navegador em `auth.sessions`. QA-04, migration 0008 (ver §4.3) |
| `equilibrio_purge_old_messages` | 03:57 diário | apaga mensagens ao administrador **6 meses após a última atividade** (envio ou resposta, o que for mais recente), anônimas e de usuários. Migration 0009 |
| `equilibrio_purge_list_trash` | 04:07 diário | apaga **de vez** itens, sublistas e listas que estão na lixeira há mais de **30 dias** (`deleted_at < now() - 30 days`). Não toca o histórico de compras. Migration 0012 (ver §5) |

- **Decisão:** admins não são desativados por inatividade. Desativar o único
  admin trancaria o painel; ele só voltaria pelo script. O admin é protegido por
  senha ≥ 14 e bloqueio de tentativas.
- A migration `0006` é idempotente (remove e recria os jobs) e só avisa quando
  pg_cron não existe (testes). Conferir no projeto real: `select jobname, schedule from cron.job;`.

### 1.6 Exclusão de conta e LGPD (o que o banco garante)

- Apagar o usuário em `auth.users` apaga em cascata `profiles` e
  `admin_messages` dele. Parte 2: `shopping_lists`, `list_sections`,
  `list_items` e `purchases` têm `owner_id → profiles(id) on delete cascade`,
  então saem junto (testado em `lists-retention` e `edge-lists`). Mercados e
  links (Partes 3/4) devem seguir o mesmo padrão — a Política promete isso.
- `audit_log` **não** tem FK para usuários: os eventos ficam até completar 6 meses
  só com ids pseudônimos (`actor_id`/`target_id`) e `ip_hash`, **sem username**
  (o profile some), como diz a Política, itens 6 e 7.

### 1.7 Criação/recuperação do admin (`scripts/create-admin.mjs`)

- Único caminho para criar um admin (nunca pelo "Registre-se") e para recuperar a
  senha dele. Sem dependências npm (menor superfície de ataque).
- Lê `SUPABASE_URL` e a chave de serviço do `.env` local (no `.gitignore`; modelo
  em `.env.example`) ou do ambiente: `EQ_SERVICE_KEY` (secret key `sb_secret_…`)
  ou, na falta, `SUPABASE_SERVICE_ROLE_KEY` (legada). `https` obrigatório. Ver §8.
- Senha: pedida no terminal sem eco (duas vezes) ou `ADMIN_PASSWORD` no ambiente
  (nunca no `.env`). Regras: ≥ 14 caracteres, ≤ 72 bytes (limite do bcrypt), sem
  espaços nas pontas, variada, sem conter o username.
- Idempotente: rodar de novo só garante `role=admin`/`status=active`; não pede
  senha. `--reset-password` troca a senha **e derruba todas as sessões**;
  `--promote-existing` é exigido para promover um usuário comum (evita promoção
  acidental). Grava `register`/`activate`/`password_change` no audit.
- Nunca imprime senha nem chave; erros inesperados não mostram detalhes internos.

```bash
cp .env.example .env    # preencha SUPABASE_URL e EQ_SERVICE_KEY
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
teto **global** de 30 cadastros/hora (QA-03); teto de **20 pendentes**; username com a regra do banco; as três caixas e a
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
  existe). Falhas durante o bloqueio não o estendem. **Conta de admin:** 5 falhas
  por username **+ IP** e teto de 50 no username somando todos os IPs (QA-06, §4.5).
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
fixa); anônimas também têm um teto global de 5 a cada 10 min (§4.2). O remetente
vem do token, nunca do corpo.

### 2.9 Hash de IP

`ip_hash = HMAC-SHA-256(IP_HASH_SALT, ip)` em hex. O contrato fala em "SHA-256 com
sal", e o HMAC é a forma correta disso (sem extensão de tamanho). O IP vem do
`cf-connecting-ip` ou do **último** salto do `X-Forwarded-For` (QA-03, §4.2). O
IP em texto aberto nunca é gravado nas nossas tabelas nem repassado ao GoTrue
(QA-04, §4.3).

### 2.10 Riscos conhecidos e pendências

- **Login direto no GoTrue:** a anon key é pública. Alguém pode tentar senhas
  direto em `/auth/v1/token`, sem passar pela Edge Function, e com isso escapar do
  bloqueio de 5/15 min. Proteções que já existem: limite por IP do próprio GoTrue
  (`sign_in_sign_ups`), senhas fortes e o hook (conta não ativa não recebe token).
  **Atualização (QA-01):** `sign_in_sign_ups` baixou para 10 a cada 5 min e o
  CAPTCHA está **preparado e desligado** até decisão do dono (§4.7).
- **Limite por IP do GoTrue x Edge Function:** as chamadas ao GoTrue saem do IP
  da Edge Function, e a função repassa no `X-Forwarded-For` um **IP pseudônimo**
  derivado do hash do IP do cliente (§4.3). **Verificar no projeto hospedado** se
  o limite do GoTrue usa esse valor; se estiver somando todos os usuários num
  único IP, ajustar o limite no painel.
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

## 4. Correções da revisão QA (card "Correções QA · Banco")

Migration `0008_qa_fixes.sql` + Edge Functions. Testes em
`supabase/tests/edge-qa-fixes.test.mjs` e, em `qa/`, os antigos `finding('QA-02')`
e `finding('QA-03')` viraram `test()`. Mutation check de 19/12/2026: 19 mutações
das correções, todas derrubaram testes.

### 4.1 QA-02 · Senha provisória não abre dados (ALTA)

`is_active_user()` e `is_admin()` passaram a exigir `must_change_password = false`.
Com a senha provisória (que o admin viu na tela), a pessoa ainda recebe sessão,
porque precisa dela para trocar a senha. Mas o RLS trata a conta como **não
ativa**: nenhum profile, lista (Parte 2), mensagem ou audit fica visível pelo
PostgREST até a troca. A troca (`account.change_password`) usa service_role e
continua funcionando. O painel do admin já recusava admin com senha provisória.

### 4.2 QA-03 · IP confiável e tetos globais

**Que IP usamos** (`_shared/http.js`, `clientIp`):

1. `cf-connecting-ip`, quando vem e tem forma de IP. A Cloudflare, que fica na
   frente do Supabase, **sobrescreve** esse cabeçalho; um valor forjado pelo
   cliente é recusado na borda.
2. Senão, o salto `TRUSTED_PROXY_HOPS` (padrão **1**) contando da **direita** do
   `X-Forwarded-For`. Motivo: o gateway do Supabase **acrescenta** o IP real no fim
   e **não apaga** o que o cliente mandou. O 1º valor é escolhido pelo atacante.
   Relatos públicos (discussões do Supabase no GitHub) mostram um `X-Forwarded-For`
   forjado chegando à função com o IP real concatenado depois.
3. Senão, `unknown`. Todos os "sem IP" dividem os mesmos limites. Lixo (texto,
   500 caracteres) nunca vira "IP".

O Supabase **não documenta oficialmente** esses cabeçalhos para Edge Functions.
Por isso: **conferir ao publicar** com uma função de eco temporária, mandando
`X-Forwarded-For: 1.2.3.4` e `cf-connecting-ip: 1.2.3.4`. O esperado é que o
`cf-connecting-ip` chegue com o IP real e que o `X-Forwarded-For` termine nele. Se
houver mais de um proxy acrescentando, ajustar `TRUSTED_PROXY_HOPS`.

**Tetos globais** (valem mesmo que alguém forje um IP por requisição; contador
fixo por janela na tabela `rate_limits`, chave `all`):

| Bucket | Limite | Onde |
|---|---|---|
| `register_global` | 30 cadastros/hora (todas as conexões) | `register` |
| `contact_anon_global` | 5 mensagens **anônimas** a cada **10 min** (mesmo ritmo de 30/h) | `contact` |

Efeito colateral aceito: um ataque pode esgotar o teto da janela e atrasar
cadastros/mensagens legítimos (`rate_limited`, "tente de novo mais tarde"). Mas não
cria contas nem inunda a caixa do admin.

**Ajuste do QA-14:** o antigo `contact_global` (200/dia, todas as mensagens) somava
as anônimas. Com 6 conexões, em cerca de 7 horas um atacante calava o "Fale com o
administrador" de **quem está logado** até o dia seguinte. Agora:

- **Logado:** fica **fora de qualquer teto global**. A conta foi aprovada pelo
  admin e continua limitada a 10 mensagens/dia por conta e 5/hora por conexão.
- **Anônimo:** só o teto `contact_anon_global`, com janela **curta** (10 min). É o
  canal de quem esqueceu a senha ou pede reativação. Depois de um ataque, ele volta
  em no máximo 10 minutos. Chamadas negadas não estendem a janela, que é fixa.
- Com o CAPTCHA ligado (QA-01, decisão do dono), o teto anônimo pode subir bastante.

### 4.3 QA-04 · Onde o IP e outros dados ficam guardados (para a Política)

**O que mudou no código:**

- A função **não repassa mais o IP real** ao GoTrue. No `X-Forwarded-For` do
  password grant vai um **IP pseudônimo**: um IPv6 da faixa privada `fd00::/8`
  derivado do `ip_hash`. O mesmo IP real gera sempre o mesmo pseudônimo, então o
  limite por IP do GoTrue continua "por pessoa" e o login não quebrou. Não dá para
  voltar do pseudônimo ao IP sem o sal secreto.
- A rotina diária `job_scrub_auth_data` apaga `auth.audit_log_entries` com mais de
  7 dias e zera `ip`/`user_agent` de `auth.sessions`. Se o projeto não der
  permissão, ela só avisa (`sem_permissao`) e não quebra o cron.

**O que fica guardado, onde e por quanto tempo:**

| Onde | O quê | Por quanto tempo | Dá para mudar? |
|---|---|---|---|
| `public.audit_log` (nosso) | evento, ids pseudônimos, `ip_hash` (HMAC) | 6 meses (rotina diária) | é nosso |
| `public.login_attempts`, `public.rate_limits` (nossos) | `ip_hash` e username digitado (contadores) | 15 min de bloqueio; apagados em até 1–2 dias | é nosso |
| `public.admin_messages` (nosso) | apelido, texto, resposta, `ip_hash` | **6 meses após a última atividade** (envio ou resposta, o que for mais recente), anônimas e de usuários; rotina diária `equilibrio_purge_old_messages` (0009). Excluir a conta apaga na hora | é nosso |
| `auth.users` (GoTrue) | e-mail sintético (contém o username), hash bcrypt da senha, datas de criação e último login. **Sem IP** | até a conta ser excluída | não |
| `auth.sessions` (GoTrue) | `ip` e `user_agent` (navegador) da sessão | enquanto a sessão existir: some ao sair, ao desativar, ao trocar senha, ao excluir a conta ou por inatividade. A rotina zera os dois todo dia | parcial (ver abaixo) |
| `auth.audit_log_entries` (GoTrue) | log técnico do login: tipo de evento, e-mail sintético, `ip_address` | o Supabase não apaga sozinho; a nossa rotina apaga com **mais de 7 dias** | sim, se o projeto permitir DELETE (conferir) |
| Logs da plataforma Supabase (API, Edge Functions, Auth no painel "Logs") | IP real, data/hora, caminho, navegador | retenção do plano (no gratuito, cerca de 1 dia, segundo a página de planos; conferir) | **não**: não dá para apagar nem desligar |

**O que NÃO dá para evitar (texto preciso para a Política):**

- **Renovação de sessão:** o navegador renova o token direto no GoTrue
  (`/auth/v1/token?grant_type=refresh_token`, a cada ~1 h de uso). Nessa chamada o
  GoTrue grava em `auth.sessions` o **IP real e o navegador** da última renovação.
  A rotina zera todo dia, mas a próxima renovação regrava. Na prática, **enquanto a
  sessão estiver em uso, o IP da última renovação fica guardado**. Ele some de vez
  quando a sessão acaba. Para eliminar, a renovação teria de passar por uma Edge
  Function (**mudança de contrato**, decisão do líder).
- O log técnico do GoTrue também registra o IP real das renovações. Ele fica até
  **7 dias** (com a rotina) ou sem prazo (se o projeto não deixar apagar).
- Os logs da plataforma Supabase guardam o IP real pelo prazo do plano.

Sugestão de texto para o Redator: "O endereço IP é guardado embaralhado nas
nossas tabelas. O serviço de login (Supabase) registra o IP e o navegador da
sessão ativa, apagados ao sair, ao desativar ou ao excluir a conta, e mantém um
log técnico apagado em até 7 dias. Os registros de acesso do provedor duram o
prazo do plano dele."

**Conferir no projeto hospedado:**

- `select ip, user_agent from auth.sessions limit 5;` logo após um login pelo app:
  deve mostrar o pseudônimo `fd..`.
- `select public.job_scrub_auth_data();` como `postgres`: deve devolver números,
  não `sem_permissao`.
- Se o painel tiver opção de **não gravar** o log de auditoria do Auth no banco,
  ligá-la.

### 4.4 QA-05 · Excluir conta pelo painel e retenção de pendentes

- `admin { action: "delete_user", userId }`: só alvo **não admin** (qualquer
  status). Grava `account_delete` com `actor` = admin e apaga via admin API: a
  mesma cascata do `account.delete` (profile, mensagens, sessões; na Parte 2,
  listas, mercados e links). O token da pessoa excluída morre junto. Admin com
  senha provisória não consegue excluir.
- Rotina `equilibrio_purge_stale_pending` (03:27 UTC): cadastro `pending` **não
  aprovado em 30 dias** é excluído. O audit fica só com o `target_id`, sem
  username e sem IP, e sai em 6 meses como os demais.

### 4.5 QA-06 · Bloqueio usado contra a conta do admin; efeito CGNAT

- **Usuário comum:** continua 5 falhas no username, de qualquer IP → 15 min.
- **Admin:** 5 falhas do **mesmo IP** bloqueiam só o par username+IP. Quem só
  sabe o nome do admin tranca a si mesmo, não o admin, que entra de outro IP. O
  sucesso limpa o par.
- **Teto do admin:** 50 falhas no username do admin em 15 min, somando todos os
  IPs, bloqueiam o username inteiro. Isso limita a força bruta distribuída. Para
  trancar o admin, o atacante precisa de 10+ IPs.
- **Troca aceita:** contra o admin, um atacante com muitos IPs ganha até 50
  chutes/15 min em vez de 5. A defesa principal é a senha do admin (≥ 14
  caracteres, fora da lista de comuns). O painel destaca `login_fail`/`lockout`
  na conta admin.
- **QA-15 · efeito colateral aceito pelo líder (revela qual username é o admin):**
  - **Como acontece:** o atacante erra 5 vezes um username a partir do IP A e
    tenta uma vez a partir do IP B. Para conta comum ou inexistente, a resposta é
    `locked`; para o admin, `invalid_credentials`. Assim ele descobre qual username
    é o do admin.
  - **Por que aceitamos:** proteger a conta admin contra ser trancada por qualquer
    pessoa que saiba o nome dela vale mais do que esconder o nome. Antes do QA-06,
    5 erros de qualquer lugar deixavam o único admin sem acesso ao painel. O nome do
    admin também não é segredo: a segurança não depende dele.
  - **Mitigação:**
    - senha do admin com **14 caracteres ou mais**, fora da lista de senhas comuns
      (`scripts/create-admin.mjs` e `account.change_password`);
    - as falhas de login na conta admin aparecem **em destaque no painel**
      (`login_fail`/`lockout` com `targetIsAdmin`);
    - teto de 50 falhas/15 min no username do admin e limite de 20 por IP;
    - CAPTCHA preparado (QA-01).
  - **Alternativa descartada por ora:** usar username + IP para todos, com um teto
    alto por username. Isso esconderia qual conta é admin, mas daria mais chutes
    contra contas comuns, cujas senhas exigem só 10 caracteres.
- **CGNAT:** operadoras de celular põem muitos clientes atrás do **mesmo IP
  público**. O limite de 20 falhas por IP pode então bloquear por 15 min pessoas
  que não erraram nada, inclusive o admin, se estiver na mesma operadora e região
  que o atacante. Os tetos globais da §4.2 também são divididos por todos.
  Aceitamos o efeito: é temporário, e a mensagem `locked` só pede para esperar.

### 4.6 QA-10 · `ALLOWED_ORIGINS` de produção sem localhost

- `supabase/functions/.env.example` (produção) traz só `https://SEU-APP.pages.dev`.
- `supabase/functions/dev.env.example` traz `http://localhost:5173`, só para
  desenvolvimento local. O nome não começa com `.env` de propósito: não cai no
  `.gitignore` e não é confundido com um `.env` real pela varredura de segredos.

### 4.7 QA-01 · CAPTCHA preparado e DESLIGADO

- `config.toml`: `sign_in_sign_ups = 10` a cada 5 min (era 30). **No projeto
  hospedado o valor é ajustado no painel** (Authentication → Rate Limits).
- `CAPTCHA_ENABLED` (padrão `false`): com `true`, `login` e `register` exigem
  `captchaToken`.
  - `login`: o token vai ao GoTrue em `gotrue_meta_security.captcha_token`, e o
    próprio Supabase Auth confere. Isso fecha o QA-01: chamar o GoTrue direto sem
    CAPTCHA passa a ser recusado. Token recusado volta como `invalid_input` e
    **não conta** como senha errada.
  - `register`: a criação usa a admin API, que **não** confere CAPTCHA. Por isso a
    função confere direto no Turnstile com `CAPTCHA_SECRET`, sem mandar o IP do
    usuário. Ligado sem `CAPTCHA_SECRET`, o cadastro falha fechado (`internal`).
  - Confirmar a senha de quem já está logado (troca de senha, exclusão da conta)
    chama o GoTrue com a credencial de serviço. O GoTrue dispensa o CAPTCHA para
    chamadas de admin (`verifyCaptcha` em `internal/api/middleware.go`), e esse
    caminho já exige sessão válida e o nosso bloqueio.
- **Para ligar** (decisão do dono):
  1. criar o site no Cloudflare Turnstile (gratuito);
  2. ligar o CAPTCHA no painel do Supabase (Authentication → Bot and Abuse
     Protection) com a mesma chave secreta;
  3. definir os secrets `CAPTCHA_ENABLED=true` e `CAPTCHA_SECRET`;
  4. o front mostrar o widget e mandar `captchaToken`.

  Antes do passo 4, não ligue os passos 2 e 3: o login pararia.

## 5. Listas (Parte 2)

Migrations `0010_shopping_lists.sql` (tabelas, guardas, RLS),
`0011_apply_list_ops.sql` (RPC) e `0012_list_trash_and_export.sql` (lixeira e
exportação). Contrato: [`docs/api.md`](api.md#listas-parte-2) e
[`docs/plano-parte-2.md`](plano-parte-2.md).

### 5.1 Quem lê

- RLS ligado nas 4 tabelas, padrão negar. Todas as políticas são
  `owner_id = auth.uid() and is_active_user()`.
- **Nenhuma política usa `is_admin()`.** O admin ativo é um usuário como outro
  qualquer: vê só as **próprias** listas. O teste confere que ele recebe 0 linhas
  das listas dos outros, e que nenhuma política cita `is_admin`.
- `is_active_user()` (0008) exige conta `active` e **sem senha provisória**:
  conta pendente, desativada ou com senha provisória (que o admin conhece) recebe
  0 linhas até das próprias listas, e a RPC responde `forbidden`.
- `anon` não tem nenhum grant. `service_role` só tem SELECT, usado na exportação
  (`export_lists`, executável só por `service_role`). O painel do admin não chama
  nada que leia listas.

### 5.2 Quem escreve: só a RPC, com o RLS do usuário

- **Decisão: `SECURITY INVOKER`** (o padrão do contrato). A RPC roda como o
  próprio usuário, então o RLS vale em cada INSERT/UPDATE/DELETE. Um erro na RPC
  não vira acesso a dados de outra pessoa.
- O preço do invoker é que `authenticated` precisa de grants de escrita nas
  tabelas (`select, insert, update, delete`; em `purchases` sem `update`). Para
  que esses grants **não** virem uma porta de escrita direta pelo PostgREST
  (`POST /rest/v1/list_items`), o trigger **`list_guard`** recusa qualquer
  escrita de `anon`/`authenticated` fora da RPC:
  - a RPC liga o marcador local da transação `equilibrio.list_ops = on`
    (`set_config(..., true)`) e o desliga no fim; se a RPC falha, o bloco de
    exceção desfaz o marcador junto com o lote;
  - o cliente não consegue ligar o marcador: o PostgREST só expõe tabelas e
    funções do schema `public`, e não há função que chame `set_config` por ele;
  - teste: INSERT/UPDATE/DELETE direto de `authenticated`, até nos próprios dados,
    falha com "escrita direta não permitida"; e numa transação, depois da RPC, o
    marcador já está desligado.
- Assim a validação, os tetos e a idempotência da RPC não podem ser contornados.
- `list_guard` também: impede mudar `owner_id`; mantém `created_at`; põe
  `updated_at = now()`; recusa **qualquer** UPDATE em `purchases` (o histórico é
  imutável, inclusive para `service_role`/`postgres`).
- **`list_guard_links`** (INSERT/UPDATE de sublistas e itens): a lista precisa ser
  do mesmo dono; a sublista do item precisa ser do mesmo dono **e da mesma
  lista**; `list_id` nunca muda. É invoker: para `authenticated`, a lista de outro
  dono é invisível e a checagem recusa; para `postgres`, a checagem é real
  (testado como superusuário, sem RLS).
- Os auxiliares de validação ficam no schema **`app_private`**, que o PostgREST
  não expõe. São funções puras (não leem tabelas), `search_path` vazio, e só
  `authenticated` tem `USAGE`/`EXECUTE` (a RPC invoker precisa). `anon` não tem
  `USAGE`.
- A RPC tem `search_path` vazio, EXECUTE só para `authenticated`, e responde
  sempre `{ok:false, error}` com HTTP 200: nenhum detalhe interno (SQLSTATE,
  nome de constraint, texto do Postgres) chega ao cliente. Exceção inesperada vira
  `internal` com mensagem genérica.
- **Concorrência:** cada lote pega um `pg_advisory_xact_lock` por usuário. Dois
  lotes do mesmo usuário (dois aparelhos) rodam um depois do outro, e os tetos
  (50/100/30/300/5000/500) não estouram.
- **Ids do cliente:** criar com um id que já existe e é de outra pessoa dá
  `forbidden` (violação de chave primária) e nada muda. Só revela que aquele uuid
  existe, o que não tem uso prático: uuid v4 não é adivinhável.

### 5.3 Abuso e limites

- Lote de 1 a 200 ops; campos fora da lista de cada op são recusados.
- Tetos por usuário: 50 listas não apagadas, 30 sublistas e 300 itens por lista
  (contando a lixeira), 500 compras (a mais antiga sai). Desde a 0013 (QA-19),
  também **100 listas e 5000 itens por conta, somando a lixeira**: antes, criar e
  apagar listas em laço enchia o disco por 30 dias (no plano grátis, o projeto
  inteiro fica só-leitura ao passar do disco). Ordem de grandeza por conta, no
  pior caso: 5000 itens + 3000 sublistas + 100 listas + 500 compras.
- Ver §5.7 para o orçamento de linhas por lote e o limite de lotes por minuto.
- Nomes: caracteres de controle viram espaço; espaços repetidos viram um;
  1–60 (lista/sublista) ou 1–80 (item) caracteres. Os mesmos limites estão em
  `CHECK` nas tabelas (defesa em profundidade). O front mostra os nomes como
  texto (sem HTML).
- Dinheiro em centavos inteiros; `total_cents` é `bigint` (300 linhas × o maior
  valor possível passam de 2³¹, mas cabem com folga no inteiro seguro do JS).

### 5.4 Retenção e LGPD

- Lixeira: a rotina `equilibrio_purge_list_trash` (04:07 UTC) apaga de vez o que
  está na lixeira há mais de 30 dias. `trash.empty` apaga antes, quando o usuário
  pede. Política, item 6: "Itens, sublistas e listas na lixeira: apagados de vez
  30 dias depois"; o teste `qa/tests/legal-consistency` confere a frase contra o SQL.
- Histórico de compras: fica enquanto a conta existir; o usuário apaga cada
  compra (`purchase.delete`); a rotina da lixeira não toca em `purchases`.
- "Encerrar" uma compra (`reuse: false`) apaga a lista **de vez**, sem lixeira:
  o retrato fica no histórico.
- `account.export` inclui listas, sublistas e itens (também os da lixeira, com
  `deletedAt`) e compras, numa chamada só (`export_lists`), sem o teto de linhas
  por select do PostgREST (`max_rows`, 500 no `config.toml`; 1000 no padrão do
  hospedado) e sem `owner_id`.
- `account.delete`, `admin.delete_user` e a exclusão de pendentes (30 dias)
  apagam tudo pela cascata das FKs.

### 5.5 Testes

- `supabase/tests/lists.test.mjs`: RLS (dono, outro usuário, admin ativo,
  pending/disabled/senha provisória, anônimo, service_role), escrita direta
  barrada, guardas de vínculo e de imutabilidade, privilégios das funções; cada op
  com idempotência; entrada inválida (tabela de casos); rollback no meio do lote;
  tetos 50/30/300/500; finalize com `reuse` true e false; `nothing_checked`;
  arredondamento (0,333 × 1299 = 433, 1,5 × 199 = 299, …); unidade inteira x
  decimal.
- `supabase/tests/lists-retention.test.mjs`: rotina de 30 dias (31 dias sai,
  29 fica, cascata, histórico fica), privilégio da rotina, cascata da exclusão.
- `supabase/tests/edge-lists.test.mjs`: `account.export` com listas e compras;
  `account.delete` e `admin.delete_user` apagam tudo.

### 5.6 Pendências conhecidas

- O PGlite não tem pg_cron: conferir no projeto real
  `select jobname, schedule from cron.job where jobname = 'equilibrio_purge_list_trash';`.
- O PostgREST precisa ver o schema novo: depois de aplicar as migrations, o
  Supabase recarrega o cache sozinho; se a RPC der 404, rodar
  `notify pgrst, 'reload schema';`.

### 5.7 Correções da revisão de QA da Parte 2 (migration 0013, `docs/reviews/p2.md`)

**QA-18 · custo de um lote.** Antes, um lote de 200 ops alternando
`section.delete`/`section.restore` numa sublista de 300 itens alterava cerca de
60 mil linhas (46 s no PGlite). Agora:

- **Orçamento de 3000 linhas por lote.** A RPC soma o `ROW_COUNT` de cada
  INSERT/UPDATE/DELETE (19 pontos de escrita). A op que passar de 3000 recebe
  `batch_too_large` (código próprio desde a 0014; antes `limit_reached`, que a
  fila do front descartaria) "Alterações demais de uma vez. Tente de novo em
  partes.", com o `opIndex` dela, e o lote todo é desfeito. No ataque acima, o lote para na 10ª op
  (9 × 301 = 2709; a 10ª chega a 3010).
  - **Exceção aprovada pelo líder: `trash.empty` não entra na soma.** Ele é
    limitado pelos tetos da conta (no pior caso 5000 itens + 3000 sublistas + 100
    listas), repetir no mesmo lote não apaga mais nada, e é o caminho que a
    mensagem do QA-19 manda usar. Se contasse, uma conta com mais de 3000 linhas
    na lixeira nunca conseguiria esvaziá-la.
  - Uso normal cabe: 200 criações = 200 linhas; finalizar com 300 itens marcados
    = 302; esvaziar 5000 itens = fora do orçamento (testado).
- **No máximo 60 lotes por minuto por conta.** A RPC chama
  `app_private.list_ops_rate_hit()`, que usa o `rate_limit_hit` da 0007 (janela
  fixa, chave `list_ops`/`auth.uid()`). Acima disso: `rate_limited` com
  `opIndex: null`, sem aplicar nada. A contagem fica fora do bloco que desfaz o
  lote, então lotes recusados por erro também contam. Conta inativa recebe
  `forbidden` antes e não gasta o limite. Os contadores velhos saem pela rotina
  `job_purge_audit` (2 dias).
  - A ponte é **`SECURITY DEFINER`** porque a RPC roda como o usuário e o
    `rate_limit_hit` só é executável por `service_role`. Ela é estreita: não tem
    parâmetros, conta e confere só a própria conta (`auth.uid()`), não lê nem
    escreve listas, não chama `set_config`, tem `search_path` vazio, EXECUTE só
    para `authenticated` e fica no `app_private`, que o PostgREST não expõe
    (`config.toml`: `schemas = ["public"]`). Chamá-la direto não daria a ninguém
    nada além de gastar a própria cota. É a única definer do `app_private`; os
    inventários de teste (`lists.test`, `adversarial-lists`) travam isso.
- **`statement_timeout`.** No Supabase hospedado, o papel `authenticated` tem
  `statement_timeout` de **8 s** por padrão (`anon`, 3 s). Uma RPC mais lenta é
  cancelada pelo Postgres (`57014`, "canceling statement due to statement
  timeout"), e o PostgREST responde com erro HTTP em vez do jsonb da RPC. Nada
  é aplicado. O front deve tratar isso como falha temporária: tentar de novo,
  sem descartar (QA-17).
  Conferir no projeto: `select rolname, rolconfig from pg_roles where rolname in ('anon', 'authenticated');`.
  Não mudamos o padrão.
- **Medido no PGlite** (Postgres em WebAssembly, um núcleo; o Postgres real é
  várias vezes mais rápido):
  - lote de 200 ops no pior caso aceito (9 apagar/restaurar sublista de 300 itens
    + 191 ops leves = 2900 linhas): cerca de 1,9 s;
  - 200 `item.create`: cerca de 0,5 s;
  - o ataque de 20 ops do QA-18 é recusado na 10ª op.

  Com o orçamento, o pior lote fica na ordem de 3000 linhas, uma fração dos 8 s.
  Para medir no hospedado:
  `explain (analyze, buffers) select public.apply_list_ops('[…200 ops…]'::jsonb);`
  rodado como o usuário, com `set role authenticated` e as claims definidas.

**QA-19 · teto por conta somando a lixeira.** 100 listas (vivas + lixeira) e
5000 itens (todas as listas, inclusive a lixeira e os itens de listas na
lixeira). Os tetos anteriores continuam. O `list.restore` também confere as 100.
Restaurar não cria linha, então só recusa contas que já tinham mais de 100 antes
da 0013. A contagem de itens é feita uma vez por lote e mantida a cada inserção,
por causa do lock por usuário.

**QA-21 · padrão global de privilégios.** O `alter default privileges in schema
public revoke execute … from public` da 0001 não tinha efeito: padrões por schema
só somam aos globais, e o padrão global do Postgres dá EXECUTE a `PUBLIC`. A 0013
roda `alter default privileges for role postgres revoke execute on functions from
public` (global) e repete para o papel que roda a migration, se for outro.

- No Supabase hospedado, as migrations (`supabase db push`) e o SQL Editor do
  painel rodam como **`postgres`**: é esse papel que cria as funções do projeto.
  Funções de extensões e do próprio Supabase são criadas por `supabase_admin`, cujo
  padrão não podemos mudar (sem permissão). Elas não ficam no `public` do projeto.
- O padrão `in schema public … to anon, authenticated, service_role` que o
  Supabase grava para o `postgres` continua revogado pela 0001.
- Os revokes explícitos de cada função continuam. Teste: função nova no `public`,
  no `app_private` ou num schema novo não é executável por `anon` nem por
  `authenticated`.
- **Consequência:** função nova também não nasce executável por `service_role`.
  Quem criar uma função para as Edge Functions precisa de
  `grant execute … to service_role`, como as atuais já fazem.

## 6. Mercados e preços (Parte 3)

Migration `0015_markets_prices.sql`. Contrato: [`docs/api.md`](api.md#mercados-e-preços-parte-3)
e [`docs/plano-parte-3.md`](plano-parte-3.md). Os textos legais prometem
mercados, último preço e comparação feitos **só com o histórico da própria
pessoa**, sem dados de outras pessoas e sem IA externa. O banco garante a primeira
parte pelo RLS. Não há nenhuma chamada externa.

### 6.1 Quem lê

- `markets` e `price_points`: RLS ligado, padrão negar, as mesmas políticas da
  §5.1 (`owner_id = auth.uid() and is_active_user()`). **Nenhuma usa
  `is_admin()`**: o teste confere as 6 políticas e que o admin ativo recebe 0
  linhas e `[]` nas RPCs.
- Conta pendente, desativada ou com senha provisória: 0 linhas e `[]`.
- `anon`: nenhum grant nas tabelas nem EXECUTE nas RPCs e auxiliares.
  `service_role`: só SELECT (exportação). Não executa as RPCs de leitura.
- **`price_summary` e `item_suggestions` são `SECURITY INVOKER`.** Elas leem
  `price_points`/`markets` com o RLS de quem chama, e o filtro explícito
  `owner_id = auth.uid()` serve só para o índice. Não há como pedir o preço de
  outra conta: as RPCs não recebem `owner_id` e o RLS esconde o resto. Teste: a
  conta A pede as chaves que só B comprou e recebe `[]`; num item que os dois
  compraram, A vê só o próprio preço e o próprio mercado.

### 6.2 Quem escreve

- Só `apply_list_ops` (§5.2). O `list_guard` agora também protege `markets` e
  `price_points`: INSERT/UPDATE/DELETE direto de `authenticated` (até nos
  próprios dados) falha com "escrita direta não permitida" ou "permission denied".
- `price_points`: `authenticated` tem só SELECT e o INSERT que o `list.finalize`
  (invoker) faz. Não tem UPDATE nem DELETE. Os preços **somem com a compra**
  (cascata da FK, que roda como dono da tabela).
- **Imutável, inclusive para `postgres`.** O `list_guard` recusa qualquer UPDATE
  em `price_points` (desde a 0016, sem exceção). Em `purchases` a única exceção é
  zerar `market_id` sem mudar mais nada, que é o que a FK faz quando o mercado é
  apagado (`on delete set null`). Qualquer outra mudança junto é recusada
  (testado).
- **Mercado sempre do mesmo dono, garantido pela FK composta.**
  `shopping_lists` e `purchases` referenciam `markets (id, owner_id)` por
  `(market_id, owner_id)`, com `on delete set null (market_id)` (Postgres 15+).
  Nem o superusuário consegue ligar a lista ou a compra de B ao mercado de A
  (teste). O preço referencia `purchases (id, owner_id)` e tira o mercado da
  compra: desde a 0016 (QA-30) ele não tem `market_id` próprio. Na RPC, o mercado de outra conta é invisível pelo
  RLS e responde `not_found` "Mercado não encontrado.", igual a um id que não
  existe. Criar um mercado com o id de outra conta dá `forbidden` (§5.2).
- CHECKs de defesa em profundidade: nome 1–40, observação até 80,
  `name_key = item_key(name)`, `base_unit = base_unit(unit)`, unidade da lista
  fixa, `unit_price_cents` 0–99.999.999.000 (`bigint`).

### 6.3 Injeção e entradas das RPCs de leitura

- `item_suggestions` **não usa LIKE**: o prefixo é normalizado por `item_key` e
  comparado com faixa (`>=`/`<`) mais `starts_with`, em collation `"C"`. `%` e
  `_` do texto não viram curinga (teste). Nada é montado como SQL dinâmico: as
  chaves e o prefixo são sempre parâmetros.
- `price_summary` aceita até 300 chaves e ignora as que não são canônicas
  (`item_key(k) = k`, 1–80). Entradas como `"feijao%"` ou `"x' or '1'='1"`
  simplesmente não casam nada.
- Limites: mais de 300 chaves, ou prefixo fora de 1–40, dão erro `22023` (HTTP
  400 pelo PostgREST), sem detalhe interno. O `\u0000` é recusado pelo próprio
  Postgres antes de chegar à função.
- **`item_key` é determinística:** não usa `lower()`, `\s` nem `unaccent`, que
  dependem do locale do servidor ou de extensão. Desde a 0016 (QA-31) ela também
  remove as marcas invisíveis de direção e formatação (U+200E/200F, U+202A–202E,
  U+2061–2064, U+2066–2069, U+180E), comuns em texto colado. As chaves já
  gravadas foram recalculadas na migration. `lo_name` e `lo_note` usam a mesma
  lista fixa de espaços, sem `\s` (QA-32). O PGlite (`C.UTF-8`) e o
  Supabase dão a mesma chave, e o front espelha a regra com os vetores comuns.
  Se banco e front divergissem, o efeito seria só um preço ou sugestão que não
  aparece, nunca acesso a dados de outra pessoa.

### 6.4 Abuso e volume

- Teto de **30 mercados** por conta (`limit_reached`).
- Os preços pagos são limitados pelo teto de 500 compras (no máximo 300 itens
  por compra): até ~150 mil linhas por conta, no pior caso.
- Orçamento de 3000 linhas por lote (§5.7): as linhas de `price_points` do
  finalize contam. Também contam os preços apagados com a compra (`purchase.delete`
  e a compra mais antiga que sai do teto). Teste: 9 × 301 linhas + um finalize
  com 300 preços passa de 3000 e dá `batch_too_large` no finalize; sem contar os
  preços, o lote passaria.
- **`market.delete` (QA-30, corrigido na 0016).** Antes, ele contava 1 e a FK
  zerava o `market_id` de todos os preços do mercado: até 150 mil UPDATEs numa
  op, passando pelo `list_guard` (17,5 s no PGlite). Se passasse do
  `statement_timeout`, o erro 57014 escapava do envelope e a fila offline
  travava. Agora `price_points` não tem `market_id` (o mercado vem da compra), e
  a FK mexe em no máximo 100 listas + 500 compras. Essas linhas contam no
  orçamento (`market.delete` = 1 + listas + compras ≤ 601). Medido: 500 compras e
  150 mil preços num mercado ≈ 40 ms, sem reescrever nenhum preço (teste).
- As RPCs de leitura não têm limite por minuto próprio. Elas são só leitura,
  limitadas pelo `statement_timeout` de `authenticated` (8 s no Supabase) e pelos
  índices `(owner_id, name_key, base_unit, bought_at desc)` e
  `price_points_purchase_idx` (join com `purchases`, desde a 0016), com
  `name_key` em collation `"C"`.
  - Medido no PGlite com 150 mil preços numa conta: `price_summary` (300 chaves)
    ≈ 300–450 ms (era ≈ 200 ms antes do join da 0016); `item_suggestions` ≈ 20 ms
    para um prefixo típico e ≈ 150 ms no pior caso sintético, em que 1100 nomes
    têm o mesmo prefixo.
  - Pendência para o QA: avaliar se vale um limite por minuto nas leituras. Hoje
    o custo fica preso a uma conta ativa, cada chamada é limitada e só lê os
    próprios dados.

### 6.5 Retenção e LGPD

- Mercados: até a pessoa apagar ou a conta ser excluída. Preços pagos: enquanto a
  compra existir (apagar a compra apaga os preços dela; teste).
- `account.export` traz `markets`, `pricePoints`, `lists[].marketId` e
  `purchases[].marketId/marketName` (formato `1`, só campos novos; teste).
- `account.delete` e `admin.delete_user` apagam mercados e preços pela cascata
  de `profiles` (teste em `edge-lists.test.mjs`).
- Política de Privacidade: os textos atuais já cobrem mercados e preços. Não há
  dado novo sobre a pessoa, só o que ela mesma digitou.

### 6.6 Testes

`supabase/tests/markets-prices.test.mjs`:
- vetores do `item_key`, do banco e da referência JS;
- conversão g→kg e ml→L;
- ops de mercado e teto de 30;
- mercado da lista e do finalize, refinalizar sem duplicar, apagar compra e mercado;
- isolamento entre contas, admin e contas inativas;
- escrita direta, imutabilidade e FK composta;
- `price_summary` e `item_suggestions`, com os limites de 300 chaves e de 1–40 no prefixo;
- orçamento com os preços;
- desempenho com 150 mil preços;
- 0016: apagar mercado com 150 mil preços (QA-30), orçamento do `market.delete`,
  recálculo das chaves antigas e invisíveis novos (QA-31), NBSP/U+2003 em nomes e
  observações (QA-32).

Mais `qa/tests/adversarial-markets.test.mjs` (QA-30/31/32 viraram testes que
passam), `edge-lists.test.mjs` (exportação e exclusão) e `schema.test.mjs`
(inventário de tabelas, grants e funções).

## 7. Link compartilhado (Parte 4)

> Migrations `0017_share_links.sql` e `0018_p4_qa_fixes.sql` (correções QA-37..39), Edge Function `share`
> (`supabase/functions/_shared/handlers/share.js`). Contrato:
> [`plano-parte-4.md`](plano-parte-4.md) e [`api.md`](api.md) ("Link compartilhado").
> É a **primeira superfície pública que escreve dados**: quem tem o link altera a
> lista sem conta.
>
> Promessas publicadas que este desenho cumpre:
> - Termos §6;
> - Política §2.3: do link, só o hash do código, a validade e a situação; de quem
>   recebe, o apelido opcional, uma sessão anônima e as alterações marcadas;
> - Política, item 6: excluir a conta apaga os links;
> - Avisos §5.

### 7.1 O código e a sessão

- **Código do link:**
  - 32 bytes (256 bits) gerados no banco pela `share.create`, em base64url (43
    caracteres);
  - a entropia vem de 3 `gen_random_uuid()` (`pg_strong_random`, o CSPRNG do
    servidor; 366 bits), condensados por `sha256`;
  - volta **uma única vez**, na resposta da `share.create`; o banco guarda só
    `sha256(código)` (`share_links.token_hash`).
- **Token da sessão:** 32 bytes gerados na Edge Function (WebCrypto). Só
  `sha256(token)` vai ao banco (`share_sessions.session_hash`). Não é JWT e não dá
  acesso a nada do Supabase.
- **Nem o código nem o token vão ao banco ou ao log.** A Edge Function calcula o
  hash antes de chamar o PostgREST (teste: as requisições ao backend não contêm o
  código, o token nem o IP).
- **Colunas de hash sem grant para nenhum papel do PostgREST**, nem `service_role`
  (grants por coluna; teste). Só as funções definer (dono `postgres`) comparam o
  hash.
- **O código vai no fragmento** (`/compartilhada#c=…`): não chega a servidor, log
  nem `Referer`. A Edge Function responde com `Referrer-Policy: no-referrer`. A tela
  do comprador (Dev App) apaga o fragmento da barra logo depois de ler e não
  carrega nada de terceiros.
- **Força bruta:**
  - 256 bits tornam o chute inviável;
  - abrir o link tem 20 tentativas por IP (hash) a cada 10 min;
  - **sem freio global** (0018, QA-37). A 0017 tinha um teto de 200 códigos
    inválidos por hora no sistema todo, que recusava também o código certo. Com
    janela fixa e o limite por IP, 2 conexões mantinham a abertura de links
    desligada para todo mundo, sem fim, sem ganho de segurança: mesmo com 10 mil
    IPs a 120 tentativas por hora e 1 milhão de links ativos, acertar um código de
    256 bits leva mais de 10^60 anos. O teste confere que 2 IPs martelando códigos inválidos não impedem um
    terceiro de abrir com o código certo.
- **Resposta igual** para código inexistente, malformado, cancelado ou expirado,
  lista na lixeira e dono desativado ou com senha provisória: `share_expired` (HTTP 410) "Este link não vale
  mais." (teste: mesmo status e mesmo corpo).

### 7.2 Validade e morte da sessão

- O link vale **7 dias** (`CHECK expires_at <= created_at + 7 days`) ou até o fim
  antecipado. A sessão vale o mesmo que o link.
- A sessão morre **na hora** quando o dono cancela, gera outro link, finaliza a
  lista (reaproveitando ou encerrando), manda a lista para a lixeira, é desativado,
  recebe senha provisória, troca a senha ou exclui a conta (teste para cada caso).
  Também morre quando passam os 7 dias.
- **Toda chamada confere de novo** sessão → link ativo e no prazo → lista fora da
  lixeira → dono ativo **e sem senha provisória**, o mesmo que o `is_active_user()`
  (`app_private.share_session_lookup` e `share_open`; 0018, QA-38).
- **Conta comprometida (0018, QA-38):** desativar a conta, dar senha provisória ou
  trocar a senha **cancela** os links ativos da conta. Assim, quem invadiu a conta
  e gerou um link perde o acesso junto com as sessões da conta, e reativar a conta
  não ressuscita a sessão (o link cancelado não volta; o dono gera outro).
  - Feito por **triggers**, não nos handlers, para valer em qualquer caminho:
    `profiles_share_cancel_links` (`status` sai de `active` — admin ou rotina de
    inatividade — ou `must_change_password` liga) e
    `on_auth_user_password_share_links` (`auth.users.encrypted_password` muda:
    `account.change_password`, senha provisória do admin, ou a troca feita direto
    no GoTrue com o token da própria pessoa).
  - Os dois chamam `app_private.share_cancel_owner_links(uuid)`, SECURITY DEFINER,
    `search_path=''`, EXECUTE para nenhum papel. Link já vencido vira `expired`,
    não `cancelled`.
  - Efeito colateral aceito: se o GoTrue regravar o hash da senha sem troca (por
    exemplo, ao migrar o algoritmo de hash), os links da conta são cancelados; o
    dono gera outro.
  - A `apply_shared_ops` faz essa conferência **depois** de pegar o mesmo lock por
    dono da `apply_list_ops`. Assim, um cancelamento do dono que chegue no meio
    vale para o lote seguinte, sem corrida.
- `share_guard`:
  - num link, só a situação muda (nem o superusuário altera validade, código ou
    lista);
  - um link cancelado ou expirado não volta a valer;
  - restaurar a lista da lixeira não traz o link de volta.
- No máximo **5 sessões por link** (`share_full`); o lock da linha do link evita
  passar de 5 com aberturas simultâneas.

### 7.3 O que o comprador alcança

- **Só a lista do link.**
  - `apply_shared_ops` roda como definer (sem RLS). Por isso **toda** consulta e
    escrita filtra por `list_id = lista do link`, e o dono gravado é sempre o do
    link.
  - `listId`, `sectionId` ou `id` de outra lista (da mesma conta ou de outra) dão
    `not_found`, igual a um id inexistente.
  - Reusar no `item.create` o id de um item de outra lista dá `forbidden` e não
    toca o item (teste).
- **Só as ops do D4:** `item.create`, `item.update` (sem `position`) e
  `item.delete`. Todas as outras ops conhecidas dão `forbidden`; o teste cobre uma
  a uma e confere que o lote recusado não muda nada. Campo a mais dá
  `invalid_input`.
- **Leitura (D5):** nome, limite, nome do mercado da lista, sublistas e itens fora
  da lixeira. Nunca histórico, mercados, preços pagos, outras listas, `owner_id` ou
  as marcas.
- **Mesmas validações e tetos da Parte 2**: 300 itens por lista e 5000 por conta
  do dono, 1–200 ops por lote, transação única.
- **O comprador nunca recebe JWT.** As funções do comprador só são executáveis
  por `service_role`:
  - `app_private.share_open/share_read/share_leave/apply_shared_ops`, SECURITY
    DEFINER com `search_path=''`;
  - os wrappers `public.share_*`, necessários porque o PostgREST só expõe o
    `public`.
  - `anon`/`authenticated` não executam nenhuma delas (teste).

### 7.4 Marcas do comprador e o dono

- Item criado, alterado ou mandado para a lixeira pelo link guarda
  `shopper_marked`, `shopper_session_id` e `shopper_nickname` (D6).
- **O dono não forja a marca.** O trigger `list_items_shopper` só aceita marca
  quando o marcador `equilibrio.shared_ops` está ligado **e** `current_user` não é
  `anon`/`authenticated`, ou seja, dentro da definer.
  - Na `apply_list_ops`, toda alteração do dono tira a marca. Isso vale mesmo que
    alguém ligasse os dois marcadores à mão (teste).
  - Escrita direta continua barrada pelo `list_guard`.
- **Apelido (XSS):**
  - é texto puro, até 30 caracteres;
  - o servidor tira marcas invisíveis de direção e formatação, inclusive U+061C
    desde a 0018 (evita falsificar "alterado por …" com U+202E), caracteres de
    controle e, na Edge Function, surrogate solto;
  - o front **precisa** exibir o apelido como texto (React escapa), nunca como
    HTML.
- **Nomes (0018, QA-39):** nome de lista, sublista, item e mercado perde as marcas
  de direção (U+200E, U+200F, U+061C, U+202A–U+202E, U+2066–U+2069) no
  `app_private.lo_name`, o mesmo validador da `apply_list_ops` (dono) e da
  `apply_shared_ops` (comprador). Assim, um `Arroz` + U+202E escrito pelo link não
  inverte o texto que a tela mostra depois dele. O front também isola nome e
  apelido (`<bdi>`, card do Dev App). A `item_key` (0016) já ignorava essas marcas,
  então as chaves de preço não mudam.
- **Texto que o `jsonb` recusa (0018, QA-40):** a função `share` percorre as ops
  antes do banco (sem recursão, valores e chaves) e recusa `\u0000` ou surrogate
  solto com `invalid_input` e o `opIndex` da op. Sem isso, o PostgREST respondia
  400 fora do envelope, a função devolvia `internal` 500 sem `opIndex`, e a fila do
  comprador reenviaria a op para sempre. No `open`, o surrogate solto sai do
  apelido.
- **Dono:**
  - lê os próprios links e sessões (RLS `owner_id = auth.uid() and
    is_active_user()`), sem as colunas de hash;
  - escreve nos links só pela `apply_list_ops` (marcador do `list_guard`, trigger
    `share_guard`);
  - não tem DELETE em links nem acesso de escrita a sessões.
- **Admin (D12):** nenhuma política usa `is_admin()`. O admin não vê links,
  sessões nem a lista compartilhada (teste).

### 7.5 Limites (D10)

| o quê | onde | limite |
|---|---|---|
| abrir o link | Edge (`rate_limit_hit`, IP em hash) | 20 / 10 min por IP |
| `read`/`ops`/`leave` | Edge, IP em hash | 600 / 10 min por IP |
| lotes de ops | banco, por sessão | 60 / min |
| leituras | banco, por sessão | 60 / min |
| gerar link | banco, ponte `share_create_rate_hit` (como a 0013) | 20 / dia por conta |
| aparelhos | banco | 5 por link |

- A função `share` aceita corpo de até 128 KB (lote de 200 ops); as outras, 16 KB.
- Não há freio global de códigos inválidos (saiu na 0018, QA-37; ver §7.1).

### 7.6 Retenção e LGPD (D11)

- Rotina diária `job_purge_share_links` (pg_cron 04:17 UTC):
  - marca como `expired` o link vencido;
  - tira `shopper_nickname` dos itens (a flag `shopper_marked` fica);
  - apaga links e sessões **24 h depois** de cancelados ou expirados.
- `account.export` traz os links (validade, situação e quantas sessões) e as
  marcas, sem hash e sem token (teste).
- Excluir a conta apaga links e sessões (cascata pelas FKs compostas
  `share_links → shopping_lists/profiles` e `share_sessions → share_links`; teste).
  `share.leave` apaga a sessão na hora.
- Os limites guardam só o hash do IP ou o id da sessão (`rate_limits`, limpos em 2
  dias pela `job_purge_audit`).

### 7.7 Testes

`supabase/tests/share-links.test.mjs` (banco) cobre:
- o código e o token nunca gravados (só o hash);
- um link ativo por lista;
- `share.create` sozinha e o limite de 20 por dia;
- `share.cancel` idempotente e `share_status`;
- a 6ª sessão;
- a mesma resposta para cada caso inválido;
- o apelido;
- só as ops do D4, uma a uma;
- ids de outra lista;
- os tetos;
- a sessão depois de cancelar, gerar outro, vencer, finalizar (as duas formas) e
  mandar para a lixeira;
- os preços do comprador no finalize;
- as marcas (forja e remoção);
- os limites por sessão e a ausência de freio global (300 códigos inválidos não
  impedem o código certo; QA-37);
- a conta do dono (QA-38): senha provisória, desativar e reativar, rotina de
  inatividade, troca de senha em `auth.users`, e a conferência mesmo sem os
  triggers;
- as marcas de direção nos nomes, pelo link e pelo dono, e o U+061C no apelido
  (QA-39);
- isolamento de admin, outra conta, anon e `service_role`;
- o `share_guard`, a retenção, a exportação e a exclusão.

`supabase/tests/edge-share.test.mjs` (Edge, HTTP) cobre:
- o fluxo completo sem JWT;
- o envelope com `opIndex`;
- corpo de 128 KB;
- CORS;
- 18+ e aceite;
- mesmo status e corpo para código inválido;
- o limite por IP (em hash);
- `share_full`;
- código, token e IP fora das requisições ao banco e do log;
- token malformado;
- 2 IPs com códigos inválidos não impedem um terceiro (QA-37);
- `admin.temp_password`, `deactivate`/`activate` e `account.change_password`
  cancelam o link (QA-38);
- `\u0000` e surrogate solto nas ops (`invalid_input` + `opIndex`, sem chamar o
  banco) e no apelido, no PGlite e com um PostgREST simulado que responde 400
  (QA-40);
- export e delete pela `account`.

### 7.8 Pendências para o QA Segurança (revisão pesada)

- Atacar:
  - força bruta do código (o freio global saiu na 0018: QA-37);
  - troca de lista e ops proibidas;
  - sessão depois de cancelar;
  - XSS pelo apelido (front);
  - vazamento pelo `Referer` (front);
  - corrida entre o cancelamento do dono e um lote do comprador.
- O IP do comprador vem do mesmo `clientIp` da Parte 1 (§4.2). Conferir no projeto
  hospedado.
- Os inventários do QA (`qa/tests/adversarial-lists.test.mjs` LST-2,
  `adversarial-markets.test.mjs` MKT-6, `adversarial-p3-final.test.mjs` FIN-1)
  foram atualizados pelo Dev Banco para as funções e os campos novos da 0017. O QA
  deve revisar.
- Revisão do QA: `docs/reviews/p4.md`. QA-37 a QA-40 foram corrigidos na 0018 e na
  função `share`; os testes `[QA-37]`..`[QA-40]` de
  `qa/tests/adversarial-share.test.mjs` passaram de achado a teste. Os inventários
  (LST-2, MKT-6, SHR-9) receberam a definer nova
  `app_private.share_cancel_owner_links` e as funções dos triggers.

## 8. Chaves de API do servidor e desligamento das chaves legadas

> Código: `supabase/functions/_shared/keys.js` (usado por `http.js`, `backend.js` e
> `scripts/create-admin.mjs`). Testes: `supabase/tests/edge-keys.test.mjs`,
> `create-admin.test.mjs` e a suíte inteira com `EQ_TEST_KEYS=new`.

### 8.1 De onde vem a chave

| uso | secret (primeiro que existir) | conteúdo |
|---|---|---|
| serviço (`service_role`) | `EQ_SERVICE_KEY` → `SUPABASE_SERVICE_ROLE_KEY` | secret key nova `sb_secret_…`; a segunda é a JWT legada que o runtime injeta |
| pública (`anon`) | `EQ_ANON_KEY` → `SUPABASE_ANON_KEY` | publishable key `sb_publishable_…` (a mesma do front); a segunda é a anon legada |

- O prefixo `SUPABASE_` é reservado aos secrets que o Supabase injeta. Por isso os
  secrets próprios usam `EQ_`.
- Sem nenhuma chave de serviço, a função responde `internal` e o log diz
  `configuração ausente/inválida: SUPABASE_URL, EQ_SERVICE_KEY (ou
  SUPABASE_SERVICE_ROLE_KEY) ou IP_HASH_SALT (>= 32 chars)`.
- O `scripts/create-admin.mjs` segue a mesma ordem. Para cada nome, o ambiente
  sobrepõe o `.env`; entre os nomes, `EQ_SERVICE_KEY` vence.

### 8.2 Como a chave vai no HTTP

Pela documentação do Supabase
([API keys](https://supabase.com/docs/guides/api/api-keys),
[migração](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys)),
as chaves novas **não são JWT**:
- vão **só** no header `apikey`;
- o gateway não aceita uma chave nova no `Authorization: Bearer`;
- a secret key resolve para o papel `service_role`, e a publishable para `anon`.

| chamada | chave nova | chave legada (fallback) |
|---|---|---|
| PostgREST (`/rest/v1`) e GoTrue admin (`/auth/v1/admin/*`) | `apikey: sb_secret_…`, sem `Authorization` | `apikey` + `Bearer` da service_role |
| login (`/auth/v1/token`) | `apikey: sb_publishable_…`, sem `Authorization` | `apikey` + `Bearer` da anon |
| confirmar a senha de quem está logado (com CAPTCHA ligado) | `apikey: sb_secret_…`, sem `Authorization` | `apikey` + `Bearer` da service_role |
| quem é o usuário (`/auth/v1/user`) | `apikey: sb_publishable_…` + `Bearer` com o **JWT do usuário** | `apikey` anon + `Bearer` com o JWT do usuário |

- A escolha é só pelo prefixo (`sb_secret_`/`sb_publishable_`). **Nenhum código
  decodifica a chave de serviço.**
- O `decodeJwtPayload` só lê o token de quem chama. Com a publishable no Bearer
  (front sem sessão), ele devolve `null` sem ir ao GoTrue.
- **Cada chamada leva só a sua credencial**, sem mesclar com a de serviço. Numa
  configuração mista (publishable nova + service legada), o login nunca leva o
  Bearer da service_role (teste).
- Todas as funções já têm `verify_jwt = false` (§2.1), então o gateway não exige
  JWT no `Authorization` de quem chama.
- A secret key não funciona em navegador (o Supabase confere o `User-Agent`). Ela
  só é usada nas Edge Functions (Deno) e no script (Node).

### 8.3 Passo a passo para desligar as chaves legadas (líder/dono, no painel)

Nada disso é feito pelo código nem pelos testes. A ordem segue o guia do Supabase
para chave vazada
([rotate-leaked-api-keys](https://supabase.com/docs/guides/security/rotate-leaked-api-keys)):

1. **Painel > Project Settings > API Keys:** confira se existem a publishable e uma
   secret key. Se a chave legada **vazou**, crie uma secret key nova.
2. **Secrets das funções:** `EQ_SERVICE_KEY=sb_secret_…` e
   `EQ_ANON_KEY=sb_publishable_…` (`supabase secrets set`, digitando ou por um
   arquivo fora do repositório). Nunca em arquivo commitado.
3. **Deploy das 6 funções** (`register`, `login`, `admin`, `account`, `contact`,
   `share`), para que todas carreguem o código que lê `EQ_*`.
4. **Conferir em produção, ainda com as legadas ligadas.** A documentação não
   detalha o comportamento por endpoint, então é preciso testar de verdade:
   - cadastro, login, aprovar, desativar e senha provisória pelo painel do admin
     (`/auth/v1/admin/*` com a secret key só no `apikey`);
   - troca de senha, exportar e excluir conta;
   - abrir e editar uma lista por link;
   - nenhum log `configuração ausente`.
5. **Front:** `VITE_SUPABASE_ANON_KEY` já tem a publishable. **Script do admin:**
   `EQ_SERVICE_KEY` no `.env` local. Não há `pg_net`, webhooks nem CI usando
   chaves (conferido).
6. **Desligar as chaves legadas** em Settings > API Keys (anon e service_role).
   - É reversível, mas **não reative** para consertar um cliente esquecido: isso
     traz de volta a chave vazada. Corrija o cliente.
   - Depois disso, `SUPABASE_SERVICE_ROLE_KEY`/`SUPABASE_ANON_KEY` do runtime
     param de valer, e as funções dependem de `EQ_*`.
7. **Se a service_role legada vazou, também revogue o segredo JWT legado.** As
   chaves legadas são JWT assinados por ele, e o guia do Supabase manda revogá-lo,
   porque quem ainda confia nesse segredo aceita a chave vazada.
   - Antes, migre para as JWT signing keys (Settings > JWT Keys), como manda a
     página
     [signing keys](https://supabase.com/docs/guides/auth/signing-keys).
   - Os tokens dos usuários hoje são assinados por esse segredo. Revogar na hora
     **encerra as sessões**: todo mundo entra de novo.
   - O guia sugere esperar o tempo de vida do token (1 h, `jwt_expiry = 3600`) mais
     uma folga. Num vazamento ativo, ele recomenda revogar já.
   - O código não verifica JWT com o segredo: a Edge pergunta ao GoTrue
     (`/auth/v1/user`), e o front usa o supabase-js. Nada no código precisa mudar.
8. Depois de tudo, se quiser, apague `SUPABASE_SERVICE_ROLE_KEY` do `.env` local.

### 8.4 Testes

`supabase/tests/edge-keys.test.mjs`:
- ordem de preferência e fallback, inclusive valor vazio;
- headers de cada tipo de chave, sem decodificar nada;
- configuração ausente com a mensagem nova;
- só `EQ_SERVICE_KEY` já basta;
- os headers no fio de cada pedido ao Supabase falso, num fluxo real (cadastro,
  aprovação, login, export, troca de senha com CAPTCHA, senha provisória, link
  compartilhado), com as chaves novas e com o fallback legado;
- a publishable no Bearer vira visitante sem ir ao GoTrue;
- o projeto falso recusa as legadas e uma chave nova no Bearer;
- configuração mista, sem vazamento do Bearer da service_role.

Outros testes:
- `create-admin.test.mjs`: a secret key só no `apikey` e a preferência de
  `EQ_SERVICE_KEY`.
- `EQ_TEST_KEYS=new npm --prefix supabase test` roda **toda** a suíte com as
  legadas desligadas no projeto falso. O Supabase falso imita o gateway.

## 9. Grupos automáticos (migration 0019)

> Tabela `public.item_category_memory`, trigger `list_items_learn_category`, RPC
> `public.item_categories()`. Contrato em [`api.md`](api.md) ("Grupos
> automáticos"). Testes: `supabase/tests/item-categories.test.mjs` e
> `edge-lists.test.mjs` (export e exclusão).

- **Leitura:** RLS `owner_id = auth.uid() and is_active_user()`. Nenhuma política
  usa `is_admin()`: o admin não vê a memória dos outros (teste).
  - `authenticated` e `service_role` só têm SELECT; o `service_role` lê para a
    exportação.
  - `anon` não tem grant.
  - `item_categories()` é SECURITY INVOKER, `search_path=''`, só leitura, EXECUTE
    só para `authenticated`. Conta inativa → 42501.
- **Escrita:** nenhum papel do PostgREST tem INSERT/UPDATE/DELETE (teste). Só o
  trigger `public.list_items_learn_category()` escreve:
  - é SECURITY DEFINER, `search_path=''`, EXECUTE para ninguém;
  - dispara depois de INSERT ou de UPDATE de `section_id` em `list_items`;
  - só age com o marcador `equilibrio.list_ops` ligado e `equilibrio.shared_ops`
    desligado, ou seja, na `apply_list_ops` do dono e nunca na `apply_shared_ops`
    do link compartilhado;
  - grava para `new.owner_id` (a linha já passou pelo RLS de `list_items`, então é
    sempre a conta de quem chama);
  - lê o nome da sublista no banco, conferindo que é da mesma conta e da mesma
    lista;
  - não recebe texto do cliente.
- **Abuso:** em SQL cru, um usuário pode ligar o marcador da `apply_list_ops`
  (§5.7). No máximo, ele ensina a **própria** memória, como faria pela interface.
  - O teto de 2000 linhas por conta limita o tamanho.
  - O lote da `apply_list_ops` (200 ops, 60 lotes/min) limita o ritmo.
  - Um lote de 200 itens novos numa conta cheia mantém 2000 (teste).
- **Nomes:** CHECKs `group_name`/`subgroup_name` = `app_private.category_name(...)`
  (a mesma limpeza do `lo_name` da 0018: sem marcas de direção, espaços juntados,
  pontas aparadas) e 1 a 40 caracteres. Valem até para o superusuário (teste).
  `item_key` 1–200, sem controles.
- **Desempenho:** o trigger faz um upsert por item e só conta as linhas quando a
  chave é nova (no máximo 2000 por conta). Os testes de listas levaram o mesmo
  tempo com e sem o trigger (39 s × 40 s).
- **LGPD:** é dado da própria conta, derivado das listas; nada novo é coletado.
  Entra no `account.export` (`itemCategories`) e sai na exclusão da conta
  (cascata). Não tem rotina de retenção própria: vive enquanto a conta existir,
  como as listas. O teto de 2000 limita o volume.
- **Para o QA revisar:**
  - os inventários `schema.test.mjs`, LST-2, MKT-6 e FIN-1 (export comparado sem
    `itemCategories`) foram atualizados pelo Dev Banco;
  - a definer nova (`list_items_learn_category`) fica no `public`, como as
    funções de trigger da 0018, sem EXECUTE para ninguém.

