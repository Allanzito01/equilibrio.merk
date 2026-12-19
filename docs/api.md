# API — Edge Functions (contrato final da Parte 1)

> Fonte: nota "Contrato técnico — Partes 0 e 1". Este arquivo descreve o que
> **está implementado** em `supabase/functions/`. Mudanças de contrato só via líder.
> Tipos do front: `app/src/lib/api-types.ts`.

## Regras comuns

- `POST {SUPABASE_URL}/functions/v1/<nome>`, `Content-Type: application/json`,
  corpo até **16 KB**.
- Cabeçalhos do front: `apikey: <anon/publishable key>` e
  `Authorization: Bearer <access_token da sessão | anon key>`.
- Resposta **sempre** no envelope:
  - sucesso: `{ "ok": true, "data": <...> }` (HTTP 200; `data` pode ser `null`);
  - falha: `{ "ok": false, "error": { "code": "<código>", "message": "<pt-BR, segura para exibir>" } }`.
- O status HTTP acompanha o código (o front lê só o corpo):

| code | HTTP | mensagem padrão |
|---|---|---|
| `invalid_input` | 400 | Dados inválidos. Confira os campos e tente de novo. (ou motivo específico) |
| `weak_password` | 400 | motivo específico (curta, comum, repetitiva, sequência, contém o usuário, > 72 bytes) |
| `invalid_credentials` | 401 | Usuário ou senha incorretos. |
| `forbidden` | 403 | Você não tem permissão para fazer isso. / Sua sessão expirou. Entre de novo. |
| `pending_approval` | 403 | Cadastro aguardando aprovação do administrador. |
| `account_disabled` | 403 | Conta desativada. Fale com o administrador. |
| `must_change_password` | 403 | Troque sua senha provisória antes de continuar. |
| `username_taken` | 409 | Esse nome de usuário já está em uso. Escolha outro. |
| `locked` | 429 | Muitas tentativas erradas. Aguarde 15 minutos e tente de novo. |
| `rate_limited` | 429 | Muitas solicitações… (motivo específico) |
| `internal` | 500 | Algo deu errado. Tente de novo em instantes. |

- CORS: só as origens de `ALLOWED_ORIGINS`; requisição de navegador vinda de
  outra origem recebe `forbidden`.
- Username: minúsculo, 3–30, `^[a-z0-9_-]+(\.[a-z0-9_-]+)*$`. O servidor apara e
  converte para minúsculas.

## register

```json
{ "username": "maria.silva", "password": "…", "confirmAge": true,
  "confirmResponsibility": true, "acceptTerms": true, "termsVersion": "1.0", "website": "" }
```

→ `{ "status": "pending" }`

- `termsVersion` precisa ser a vigente (hoje `"1.0"`, igual a `docs/legal/*.md`).
  Outra versão → `invalid_input` ("Os Termos foram atualizados…").
- As três caixas precisam ser exatamente `true` → senão `invalid_input`.
- Senha: ≥ 10 caracteres, ≤ 72 bytes, fora da lista de senhas comuns, ≥ 4
  caracteres diferentes, não ser sequência, não conter o username → `weak_password`.
- `website` (honeypot) preenchido → responde sucesso **sem criar nada**.
- Limites: 5 cadastros/hora por IP e 30/hora no total (todas as conexões); com
  20 contas pendentes, novos cadastros aguardam → `rate_limited`. Nome em uso →
  `username_taken`.
- Cadastro pendente **não aprovado em 30 dias** é excluído pela rotina diária.
- `captchaToken?` (string): **[NOVO, DESLIGADO]** só é lido com o secret
  `CAPTCHA_ENABLED=true`; aí é obrigatório e ausente/recusado → `invalid_input`
  ("Confirme que você não é um robô…"). Desligado (padrão), é ignorado.

## login

```json
{ "username": "maria.silva", "password": "…" }
```

→ `{ "session": { "access_token", "refresh_token", "expires_at" }, "profile": { "username", "role", "status", "mustChangePassword" } }`

- Front: `supabase.auth.setSession({ access_token, refresh_token })`.
- `mustChangePassword: true` → levar à troca obrigatória (só `account.change_password` funciona).
- Falha de senha **ou** usuário inexistente → sempre `invalid_credentials`, com o
  mesmo corpo e tempo mínimo de resposta (~700–800 ms).
- `pending_approval` / `account_disabled` só aparecem **com a senha certa**.
- 5 falhas no mesmo username em 15 min, ou 20 falhas do mesmo IP → `locked` por 15 min.
  Conta de **admin**: 5 falhas por username **+ IP** (outro IP continua entrando) e
  50 no username somando todos os IPs.
- Entrada malformada → `invalid_input`.
- `captchaToken?` (string): **[NOVO, DESLIGADO]** com `CAPTCHA_ENABLED=true` é
  obrigatório e vai ao GoTrue em `gotrue_meta_security.captcha_token`; ausente ou
  recusado → `invalid_input` (não conta como senha errada). Desligado (padrão), é
  ignorado. Corpo: `{ "username", "password", "captchaToken"? }`.

## account (exige sessão de conta ativa)

| corpo | resposta |
|---|---|
| `{ "action": "change_password", "currentPassword", "newPassword" }` | `null` |
| `{ "action": "export" }` | JSON dos dados (abaixo) |
| `{ "action": "delete", "password" }` | `null` |

- Sem sessão válida → `forbidden`; conta pending/disabled → `pending_approval`/`account_disabled`.
- `change_password`: confere a senha atual (erro conta para o bloqueio de 5/15 min
  → `invalid_credentials`/`locked`); nova senha ≥ 10 (admin ≥ 14) e diferente da
  atual → senão `weak_password`. **Mantém a sessão atual e encerra todas as outras.**
  Limpa `mustChangePassword`.
- Com senha provisória, `export` e `delete` → `must_change_password`.
- `export` →
  ```json
  { "format": "equilibrio.merk/export", "version": 1, "exportedAt": "…",
    "account": { "username", "role", "status", "createdAt", "lastSeenAt", "termsVersion",
                 "termsAcceptedAt", "ageConfirmedAt", "responsibilityConfirmedAt" },
    "messages": [{ "nickname", "message", "status", "reply", "repliedAt", "createdAt" }],
    "securityEvents": [{ "event", "createdAt" }] }
  ```
  (Parte 2+ acrescenta listas, mercados e links.)
- `delete`: confere a senha e apaga **definitivamente** o usuário (conta, profile,
  mensagens, sessões; Parte 2+: listas, mercados, links). Fica só o evento
  `account_delete` no histórico de segurança (ids pseudônimos + ip_hash, até 6
  meses). Admin → `forbidden` (admin só pelo script). Depois disso o front faz
  `signOut()` local.

## admin (exige sessão de admin ativo; papel lido do banco a cada chamada)

| corpo | resposta |
|---|---|
| `{ "action": "list_users" }` | `[{ id, username, role, status, disabledReason, createdAt, lastSeenAt }]` |
| `{ "action": "activate", "userId" }` | `null` (idempotente) |
| `{ "action": "deactivate", "userId" }` | `null` — derruba todas as sessões do usuário na hora |
| `{ "action": "temp_password", "userId" }` | `{ "tempPassword": "abcd-EFGH-2345-wxyz" }` — exibir UMA vez; obriga troca; derruba sessões |
| `{ "action": "audit", "limit"?, "before"? }` | `[{ id, event, actorId, targetId, createdAt, actorUsername, targetUsername, targetIsAdmin, ipTag }]` |
| `{ "action": "messages" }` | `[{ id, nickname, message, status, reply, repliedAt, createdAt, senderUsername }]` |
| `{ "action": "reply_message", "messageId", "reply" }` | `null` |
| `{ "action": "delete_user", "userId" }` | `null` — **exclui definitivamente** (mesma cascata do `account.delete`); audit `account_delete` com actor = admin |

- Não admin, sem sessão ou token forjado → `forbidden` (antes de ler o corpo).
  Admin com senha provisória → `must_change_password`.
- Contas de **admin** (inclusive a própria) não podem ser ativadas/desativadas,
  receber senha provisória nem ser excluídas pelo painel → `forbidden` (só pelo script).
- `delete_user`: qualquer status (pending, active, disabled). Tela: "Recusar
  cadastro" (pendentes) e "Excluir conta" (demais), ambos com confirmação.
  `userId` inexistente → `invalid_input`.
- `audit`: mais recentes primeiro; `limit` 1–200 (padrão 50); `before` = `id`
  (string numérica) do último item recebido, para a próxima página.
  `targetIsAdmin: true` permite destacar falhas na conta admin. `ipTag` = 8
  primeiros caracteres do hash do IP (agrupa tentativas da mesma conexão sem revelar o IP).
- `reply`: 1–2000 caracteres. Mensagem inexistente → `invalid_input`.

## contact

| corpo | quem | resposta |
|---|---|---|
| `{ "nickname"?, "message", "website": "" }` | qualquer um (logado ou não) | `null` |
| `{ "action": "my_messages" }` | sessão de conta ativa | `[{ id, nickname, message, status, reply, repliedAt, createdAt }]` |

- `message` 1–2000, `nickname` opcional 1–40; caracteres de controle/inversão
  de texto são removidos. Logado e ativo → a mensagem fica ligada à conta (o id
  vem do token, nunca do corpo).
- Limites: 5 mensagens/hora por IP; 10/dia por conta; mensagens **anônimas**: no
  máximo 5 a cada 10 min no total (quem está logado não entra nesse teto) →
  `rate_limited`.
- Honeypot `website` preenchido → sucesso sem gravar.
