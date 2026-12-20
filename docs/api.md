# API — Edge Functions (Parte 1) e listas (Parte 2)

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
    "securityEvents": [{ "event", "createdAt" }],
    "lists": [{ "id", "name", "limitCents", "position", "deletedAt", "createdAt", "updatedAt",
                "sections": [{ "id", "name", "position", "deletedAt", "createdAt", "updatedAt" }],
                "items": [{ "id", "sectionId", "name", "quantity", "unit", "priceCents", "checked",
                            "position", "deletedAt", "createdAt", "updatedAt" }] }],
    "purchases": [{ "id", "listName", "finishedAt", "totalCents", "limitCents",
                    "items": [{ "name", "section", "quantity", "unit", "price_cents", "line_cents" }] }] }
  ```
  Parte 2: `lists` traz também as listas, sublistas e itens da lixeira
  (`deletedAt` preenchido); `purchases` vem da mais nova para a mais antiga. Os
  itens da compra mantêm o formato do retrato gravado (snake_case). A versão do
  formato continua `1` (só campos novos). Parte 3+ acrescenta mercados e links.
- `delete`: confere a senha e apaga **definitivamente** o usuário (conta, profile,
  mensagens, sessões, listas, sublistas, itens e compras; Parte 3+: mercados, links). Fica só o evento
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

## Listas (Parte 2)

> Fonte: [`docs/plano-parte-2.md`](plano-parte-2.md). Implementado nas migrations
> `0010`–`0012`. As listas **não** passam por Edge Function: o front usa o
> PostgREST direto, com a sessão do usuário (`supabase-js`), e o RLS decide.

### Leitura: `select` direto nas 4 tabelas

O RLS devolve só as linhas do próprio usuário com conta ativa e sem senha
provisória. Conta inativa recebe 0 linhas (não é erro). Colunas em snake_case:

| tabela | colunas |
|---|---|
| `shopping_lists` | `id, owner_id, name, limit_cents, position, deleted_at, created_at, updated_at` |
| `list_sections` | `id, owner_id, list_id, name, position, deleted_at, created_at, updated_at` |
| `list_items` | `id, owner_id, list_id, section_id, name, quantity, unit, price_cents, checked, position, deleted_at, created_at, updated_at` |
| `purchases` | `id, owner_id, list_name, finished_at, total_cents, limit_cents, items, created_at, updated_at` |

- `quantity` é `numeric(10,3)`: pode chegar como número (`1.5`) ou texto
  (`"1.500"`), conforme o cliente; converta com `Number(...)`.
- `total_cents` é `bigint` (pode passar de 2³¹; cabe no inteiro seguro do JS).
- `purchases.items` é um array:
  `[{ "name", "section" (nome da sublista ou null), "quantity", "unit", "price_cents" (ou null), "line_cents" (ou null) }]`,
  na ordem: itens sem sublista, depois por sublista (`position`), depois por item (`position`).
- Lixeira: `deleted_at` preenchido. Para a tela da lixeira:
  - listas com `deleted_at`;
  - sublistas com `deleted_at` de listas vivas;
  - itens com `deleted_at` de listas vivas. Os itens que têm o **mesmo**
    `deleted_at` da sua sublista foram apagados junto com ela e voltam com
    `section.restore`.
- A lista na lixeira esconde tudo o que tem dentro: os filhos dela continuam com
  `deleted_at = null`.
- Exemplos:
  ```js
  supabase.from('shopping_lists').select('*').order('position')
  supabase.from('list_items').select('*').eq('list_id', id).order('position')
  supabase.from('purchases').select('id, list_name, finished_at, total_cents, limit_cents').order('finished_at', { ascending: false })
  ```

### Escrita: `apply_list_ops` (única porta)

```js
const { data, error } = await supabase.rpc('apply_list_ops', { ops: [ /* 1..200 */ ] });
// HTTP: POST /rest/v1/rpc/apply_list_ops  corpo: { "ops": [ … ] }
```

- **Sempre HTTP 200** com um destes corpos (`error` do supabase-js só aparece em
  falha de rede/servidor, que o front trata como "tentar de novo"):
  - `{ "ok": true, "applied": n }`
  - `{ "ok": false, "error": { "code", "message", "opIndex" } }`
- As ops rodam **em ordem numa única transação**. Qualquer erro desfaz o lote
  inteiro; `opIndex` (a partir de 0) aponta a op que falhou, ou `null` quando o
  problema é o lote todo (conta inativa, limite de lotes, `ops` não é lista,
  menos de 1 ou mais de 200 ops).
- Todas as ops são **idempotentes**: reenviar o mesmo lote não repete efeitos.
- Campo fora da lista da op → `invalid_input` (pega erro de digitação como
  `limit_cents` no lugar de `limitCents`).
- Um lote por usuário de cada vez (dois aparelhos esperam a vez).
- **No máximo 60 lotes por minuto por conta** (QA-18, migration 0013). Acima
  disso: `{ok:false, error:{code:'rate_limited', message:'Muitas alterações
  seguidas. Aguarde um minuto.', opIndex:null}}`, e nada é aplicado. Todo lote
  de conta ativa conta, mesmo os recusados por erro. A fila do front deve
  **guardar** as ops e tentar de novo depois (não é erro da op).
- **Orçamento de 3000 linhas por lote** (QA-18): o banco soma as linhas que cada
  op insere, altera ou apaga. A op que passar de 3000 recebe **`batch_too_large`**
  "Alterações demais de uma vez. Tente de novo em partes.", com o `opIndex`
  dela, e o lote inteiro é desfeito (código próprio desde a 0014; antes era
  `limit_reached`). A op é válida: o front divide o lote no `opIndex` e reenvia
  dessa op em diante em outro lote, **sem descartar**.
  - Quanto cada op gasta: criar, atualizar, apagar ou restaurar lista, item ou
    compra = 1; `section.delete`/`section.restore` = 1 + os itens que vão junto
    (até 301); `list.finalize` = 1 (compra) + itens desmarcados (`reuse: true`, até
    300) ou 1 (`reuse: false`; os filhos saem por cascata) + 1 se a compra mais
    antiga sair do histórico.
  - **Exceção: `trash.empty` não entra na soma.** Ele é limitado pelos tetos da
    conta, repetir no mesmo lote não apaga mais nada, e é o que a mensagem do teto
    manda fazer ("Esvazie a lixeira"). Esvaziar 5000 itens de uma vez funciona.
  - Uso normal fica muito abaixo: 200 criações ou marcações = 200; finalizar com
    300 itens marcados = 302.

| código | quando |
|---|---|
| `invalid_input` | op desconhecida, campo desconhecido, tipo errado, valor fora da faixa |
| `forbidden` | conta pendente/desativada/com senha provisória (`opIndex: null`); id que já existe e é de outra pessoa |
| `not_found` | lista/sublista/item que não existe, é de outra pessoa ou está numa lista que está na lixeira |
| `limit_reached` | passaria de um teto (listas, sublistas, itens). A op não cabe: o front descarta com aviso |
| `batch_too_large` | o lote passou de 3000 linhas (orçamento). `opIndex` = a op que estourou; nada aplicado. A op é válida: dividir o lote no `opIndex` e reenviar, sem descartar |
| `nothing_checked` | `list.finalize` sem nenhum item marcado |
| `rate_limited` | mais de 60 lotes no minuto (`opIndex: null`; nada aplicado; tentar de novo depois) |
| `internal` | erro inesperado; mensagem genérica, sem detalhes |

As mensagens estão em pt-BR e podem ser exibidas como vieram. Exemplos:
"O nome precisa ter de 1 a 60 caracteres.", "Nessa unidade a quantidade precisa
ser um número inteiro.", "Esta lista chegou ao limite de 300 itens (contando a
lixeira).", "Marque pelo menos um item antes de finalizar a compra."

#### Campos e faixas

| campo | regra |
|---|---|
| `id`, `listId`, `sectionId`, `purchaseId` | texto uuid (gerado no cliente) |
| `name` | texto; caracteres de controle viram espaço, espaços repetidos viram um, pontas aparadas; lista/sublista 1–60, item 1–80 (caracteres Unicode) |
| `limitCents` | inteiro 0–999 999 999 ou `null` (sem limite) |
| `priceCents` | inteiro 0–99 999 999 (preço **por unidade**) ou `null` (sem preço) |
| `quantity` | número > 0 e ≤ 9999, até 3 casas decimais (mais casas → `invalid_input`, não arredonda) |
| `unit` | `un`, `kg`, `g`, `L`, `ml`, `pacote`, `caixa`, `duzia`, `bandeja`; fora de `kg/g/L/ml` a quantidade precisa ser inteira |
| `checked`, `reuse` | booleano |
| `position` | inteiro de 32 bits (pode ser negativo). Omitido na criação: maior `position` dos irmãos + 1 (vai para o fim). Não pode ser `null` no update |

#### Ops

| op | campos | efeito |
|---|---|---|
| `list.create` | `id, name, limitCents?, position?` | cria; id já existente do mesmo dono → nada |
| `list.update` | `id, name?, limitCents?, position?` | muda só o que veio; `limitCents: null` limpa; não existe → `not_found`. Funciona também com a lista na lixeira |
| `list.delete` | `id` | lixeira (`deleted_at`); os filhos não são marcados; já apagada ou inexistente → nada |
| `list.restore` | `id` | tira da lixeira; passaria de 50 listas → `limit_reached`; não existe → `not_found`; já viva → nada |
| `section.create` | `id, listId, name, position?` | cria; lista inexistente/na lixeira → `not_found` |
| `section.update` | `id, name?, position?` | não existe ou lista na lixeira → `not_found` |
| `section.delete` | `id` | sublista **e os itens vivos dela** vão para a lixeira com o **mesmo** `deleted_at`; inexistente/já apagada → nada; lista na lixeira → `not_found` |
| `section.restore` | `id` | volta a sublista e os itens com o mesmo `deleted_at` (os apagados antes ficam na lixeira); lista na lixeira ou inexistente → `not_found` |
| `item.create` | `id, listId, sectionId?, name, quantity, unit, priceCents?, position?` | `sectionId` precisa ser sublista viva da mesma lista, senão `not_found` |
| `item.update` | `id, sectionId?, name?, quantity?, unit?, priceCents?, checked?, position?` | `sectionId: null` tira da sublista; `priceCents: null` limpa o preço; a regra de unidade vale para o resultado (trocar só `unit` de `kg` 0,5 para `un` → `invalid_input`) |
| `item.delete` | `id` | lixeira; inexistente/já apagado → nada; lista na lixeira → `not_found` |
| `item.restore` | `id` | tira da lixeira; se a sublista estiver na lixeira, volta **sem sublista** (`section_id = null`) |
| `list.finalize` | `id, purchaseId, reuse` | grava o retrato em `purchases`; `purchaseId` já gravado → nada (idempotente, mesmo se a lista já sumiu). Sem item marcado vivo → `nothing_checked`. `reuse: true`: todos os itens da lista ficam desmarcados e sem preço (sublistas e itens ficam). `reuse: false`: a lista é apagada **de vez**, sem lixeira |
| `purchase.delete` | `id` | apaga a compra; inexistente → nada |
| `trash.empty` | — | apaga de vez tudo o que está na lixeira do usuário |

Com a lista na lixeira, **toda** op de sublista/item dela, inclusive restore,
responde `not_found`: restaure a lista primeiro.

#### Retrato da compra (`list.finalize`)

- Entram os itens **marcados** e não apagados da lista.
- `line_cents = round(quantity × price_cents)`, meio para cima (`null` sem preço).
  `total_cents` = soma das linhas com preço. `limit_cents` = limite da lista.
- `finished_at` = hora do servidor.
- Teto de 500 compras: a mais antiga sai.

#### Tetos

| teto | conta |
|---|---|
| 50 listas por usuário | só as não apagadas (`list.create` e `list.restore`) |
| **100 listas por conta** | vivas **+ lixeira** (`list.create`; `list.restore` recusa se a conta tiver mais de 100). Mensagem: "Você chegou a 100 listas, contando a lixeira. Esvazie a lixeira para criar mais." |
| 30 sublistas por lista | inclusive as da lixeira |
| 300 itens por lista | inclusive os da lixeira |
| **5000 itens por conta** | somando todas as listas, inclusive a lixeira e os itens de listas na lixeira (`item.create`). Mensagem: "Você chegou a 5000 itens, contando a lixeira. Esvazie a lixeira para adicionar mais." |
| 500 compras | a mais antiga sai ao finalizar a 501ª |

Quando duas regras valem ao mesmo tempo, a primeira a ser conferida é a da
tabela, de cima para baixo (ex.: 50 vivas antes de 100 no total; 300 na lista
antes de 5000 na conta). Os tetos valem dentro do mesmo lote: um `item.delete`
não libera vaga (o item vai para a lixeira e ainda conta), mas `trash.empty`
libera.

Recriar um id existente (idempotência) nunca esbarra num teto.

#### Arredondamento (front e banco iguais)

Para não errar com ponto flutuante, calcule em inteiros:

```js
const milli = Math.round(quantity * 1000);              // quantidade em milésimos (até 3 casas)
const line = Math.floor((milli * priceCents + 500) / 1000); // meio para cima
```

Casos conferidos no teste: 0,333 kg × 1299 = **433**; 1,5 × 199 = **299**;
0,005 × 100 = **1**; 0,004 × 100 = **0**; 1,25 × 2 = **3**.

#### Lixeira

- A rotina diária `equilibrio_purge_list_trash` apaga de vez o que está na
  lixeira há mais de **30 dias**.
- `trash.empty` apaga na hora.
