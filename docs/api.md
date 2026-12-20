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
    "lists": [{ "id", "name", "limitCents", "marketId", "position", "deletedAt", "createdAt", "updatedAt",
                "sections": [{ "id", "name", "position", "deletedAt", "createdAt", "updatedAt" }],
                "items": [{ "id", "sectionId", "name", "quantity", "unit", "priceCents", "checked",
                            "position", "deletedAt", "createdAt", "updatedAt" }] }],
    "purchases": [{ "id", "listName", "finishedAt", "totalCents", "limitCents", "marketId", "marketName",
                    "items": [{ "name", "section", "quantity", "unit", "price_cents", "line_cents" }] }],
    "markets": [{ "id", "name", "note", "position", "createdAt", "updatedAt" }],
    "pricePoints": [{ "id", "purchaseId", "marketId", "marketName", "name", "unit", "baseUnit",
                      "quantity", "unitPriceCents", "boughtAt" }] }
  ```
  Parte 2: `lists` traz também as listas, sublistas e itens da lixeira
  (`deletedAt` preenchido); `purchases` vem da mais nova para a mais antiga. Os
  itens da compra mantêm o formato do retrato gravado (snake_case). A versão do
  formato continua `1` (só campos novos). Parte 3 (0015): `markets`, `pricePoints`
  (do mais novo para o mais antigo), `lists[].marketId` e
  `purchases[].marketId/marketName`; ainda formato `1`. Desde a 0016 (QA-30),
  `pricePoints[].marketId` vem da compra (`purchases.market_id`); o campo e o
  formato continuam iguais.
- `delete`: confere a senha e apaga **definitivamente** o usuário (conta, profile,
  mensagens, sessões, listas, sublistas, itens, compras, mercados e preços pagos). Fica só o evento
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
| `name` | texto; controles e espaços Unicode (a mesma lista fixa da `item_key`, desde a 0016: NBSP e U+2003 incluídos) viram um espaço, pontas aparadas; lista/sublista 1–60, item 1–80 (caracteres Unicode) |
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

## Mercados e preços (Parte 3)

> Fonte: [`docs/plano-parte-3.md`](plano-parte-3.md) (D1–D9). Implementado na
> migration `0015_markets_prices.sql`. Mesmas regras da Parte 2: PostgREST
> direto com a sessão do usuário, RLS só do próprio dono com conta ativa, escrita
> só por `apply_list_ops`. O admin não vê mercados nem preços de ninguém.

### Leitura direta

| tabela | colunas |
|---|---|
| `markets` | `id, owner_id, name, note, position, created_at, updated_at` |
| `price_points` | `id, owner_id, purchase_id, market_name, name, name_key, unit, base_unit, quantity, unit_price_cents, bought_at, created_at, updated_at` (sem `market_id` desde a 0016: o mercado é o da compra, `purchases.market_id`) |
| `shopping_lists` | + `market_id` (ou `null`) |
| `purchases` | + `market_id` (ou `null`) e `market_name` (retrato: fica mesmo se o mercado for apagado) |

- `price_points` é só leitura e imutável: nasce no `list.finalize` e some com a
  compra (`purchase.delete` ou o teto de 500).
- `unit_price_cents` é o preço por **unidade-base** (`base_unit`), em `bigint`:
  `g` → R$/kg (×1000), `ml` → R$/L (×1000); as outras unidades ficam como estão.
  Como `price_cents` é inteiro por unidade, a conversão é exata.
- `purchases.market_id` fica `null` quando a compra foi sem mercado ou o mercado
  foi apagado; o `market_name` da compra e dos preços continua com o nome da época.
- **0016 (QA-30):** o preço pago não guarda mais o id do mercado; ele vem da
  compra. Apagar um mercado mexe em no máximo 100 listas e 500 compras, nunca nos
  preços. Para o front nada muda: `price_summary` devolve os mesmos campos.

### Ops novas em `apply_list_ops`

| op | campos | efeito |
|---|---|---|
| `market.create` | `id, name, note?, position?` | cria; id já existente do mesmo dono → nada; 31º mercado → `limit_reached` "Você chegou ao limite de 30 mercados." |
| `market.update` | `id, name?, note?, position?` | muda só o que veio; `note: null` (ou só espaços) limpa; não existe → `not_found` "Mercado não encontrado." |
| `market.delete` | `id` | apaga **de vez** (sem lixeira); listas e compras que apontavam para ele ficam com `market_id = null` (o `market_name` das compras e dos preços fica); os preços não são reescritos; inexistente → nada |
| `list.create` | + `marketId?` | mercado inexistente ou de outra pessoa → `not_found` "Mercado não encontrado." |
| `list.update` | + `marketId?` | `marketId: null` tira o mercado; inexistente ou de outra pessoa → `not_found` |
| `list.finalize` | + `marketId?` | ausente → usa o mercado da lista; `null` → compra sem mercado; um id → usa esse só na compra (a lista não muda). Grava `purchases.market_id/market_name` e **um preço pago por item marcado com `price_cents`** (vivo). Item marcado sem preço não gera preço. Refinalizar o mesmo `purchaseId` não duplica nada |

- Campos: `name` do mercado 1–40, `note` até 80 (mesma normalização dos nomes:
  controles e espaços Unicode viram um espaço, pontas aparadas).
- Teto: **30 mercados por conta** (sem lixeira; apagar libera a vaga).
- Orçamento de 3000 linhas: `market.*` = 1; `list.finalize` = 1 (compra) **+ 1
  por preço pago** + os desmarcados/1 da lista (como antes) + a compra mais
  antiga que sair **e os preços dela**; `purchase.delete` = 1 + os preços da
  compra. `market.delete` = 1 + as listas e compras que apontavam para ele
  (zeradas pela FK; no máximo 100 + 500, desde a 0016). Num lote cheio, o front
  recebe `batch_too_large` e reenvia a op em outro lote, como nas outras.

### Chave do produto (`item_key`, D9)

Dois itens são o mesmo produto quando têm a mesma chave. O banco calcula
`app_private.item_key(name)` e o front **espelha a mesma regra** em `itemKey()`:

1. remove as marcas combinantes U+0300–U+036F (acento em NFD) e os invisíveis
   U+00AD, U+180E, U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069,
   U+FEFF (marcas de direção e formatação; os da 0016 vieram do QA-31);
2. troca A–Z e a tabela `ÁÀÂÃÄ ÉÈÊË ÍÌÎÏ ÓÒÔÕÖ ÚÙÛÜ Ç Ñ` (maiúsculas e
   minúsculas) por minúsculas sem acento. **Outras letras ficam como estão**
   (`Ýogurte` → `Ýogurte`, `Straße` → `straße`);
3. troca cada sequência de controles e espaços Unicode (U+0001–U+0020,
   U+007F–U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000)
   por **um** espaço;
4. tira das pontas espaço e a pontuação ``!"#$%&'()*+,-./:;<=>?@[\]^_`{|}~«»“”‘’„‚‹›‐‑‒–—…¡¿·•``
   (`„‚‹›` e os hífens U+2010–U+2012 desde a 0016);
5. se não sobrar nada, não há chave (`null`): o item não gera preço nem sugestão.

- **Não use `toLowerCase()`, `normalize()` nem `\s`** no front: dependem do
  locale/da versão do Unicode e dariam chaves diferentes das do banco. O banco
  também não usa `lower()` nem `\s` pelo mesmo motivo (no Postgres eles dependem
  do locale do servidor), nem a extensão `unaccent`.
- O `\u0000` é recusado antes: o Postgres não aceita o caractere em texto nem em
  jsonb (a chamada falha com erro).
- Vetores comuns: [`supabase/tests/fixtures/item-key-vectors.json`](../supabase/tests/fixtures/item-key-vectors.json)
  (`{input, key, note}`; `key: null` = sem chave). Referência JS que passa em
  todos: [`supabase/tests/support/item-key.mjs`](../supabase/tests/support/item-key.mjs).
- Exemplos: `"Café  Pilão"`, `"cafe pilão"` e `"CAFÉ PILÃO"` → `"cafe pilao"`;
  `"...Leite!!!"` → `"leite"`; `"\"Arroz\" (5kg)"` → `"arroz\" (5kg"` (só as pontas).

### RPCs de leitura

Ambas são `SECURITY INVOKER` (o RLS decide), `search_path` vazio, EXECUTE só
para `authenticated`. Conta inativa (ou com senha provisória) e admin recebem
`[]`. Os erros de entrada vêm do PostgREST como **HTTP 400** (SQLSTATE `22023`,
mensagem em pt-BR no `message`); essas leituras não passam pela fila offline.
Ficam limitadas pelo `statement_timeout` do papel `authenticated` (8 s no
Supabase) e pelos índices.

#### `price_summary(keys text[])`

```js
const { data } = await supabase.rpc('price_summary', { keys: ['cafe pilao', 'tomate'] });
```

- No máximo **300** chaves; 301 ou mais → erro 400 "Envie no máximo 300 chaves.".
  `null` ou `[]` → `[]`.
- Chave inválida é **ignorada**: só vale a chave canônica (`item_key(k) = k`,
  1–80 caracteres). Mande a chave já calculada por `itemKey()`, não o nome.
  Chaves repetidas contam uma vez.
- Resposta: um objeto por `name_key` + `base_unit` que tenha algum preço,
  ordenado por chave e unidade:
  ```json
  [{ "name_key": "tomate", "base_unit": "kg",
     "last": { "unit_price_cents": 1000, "market_id": "…", "market_name": "Mercado 2",
               "bought_at": "…", "unit": "g" },
     "markets": [{ "market_id": "…", "market_name": "Mercado 2", "unit_price_cents": 1000, "bought_at": "…" },
                 { "market_id": "…", "market_name": "Mercado 1", "unit_price_cents": 899, "bought_at": "…" }] }]
  ```
  - `last`: o preço pago mais recente, em qualquer mercado ou sem mercado.
    `unit` é a unidade em que foi comprado (`g`, mesmo com `base_unit` `kg`).
  - `markets`: o mais recente **por mercado que ainda existe**, do mais novo para o
    mais antigo. Preços sem mercado (ou de mercado apagado) entram só no `last`.
  - `market_name`: o nome **atual** do mercado; se ele foi apagado, o nome da
    época (retrato).
  - Unidades da mesma família viram linhas iguais (`kg` e `g` → `kg`); `un`,
    `pacote`, etc. ficam em linhas separadas (D8). Empate de data: a de maior `id`.
- Uso (D4–D6): último preço no mercado da lista = entrada de `markets` com o
  `market_id` da lista; senão `last`. Para comparar, converta a quantidade do item
  para a unidade-base (g ÷ 1000, ml ÷ 1000) antes de multiplicar.

#### `item_suggestions(prefix text)`

```js
const { data } = await supabase.rpc('item_suggestions', { prefix: 'caf' });
```

- `prefix` com 1 a 40 caracteres (senão erro 400 "O texto da busca precisa ter
  de 1 a 40 caracteres."). É normalizado com `item_key`; se não sobrar nada (ex.:
  `"..."`) → `[]`. `%` e `_` são texto, não curinga.
- Resposta: até **8** `{ "name", "unit", "times", "last_bought_at" }`, por `times`
  desc, depois `last_bought_at` desc. `name` e `unit` são os da compra mais
  recente com aquela chave.
- `times` = quantos preços pagos têm a chave (na prática, em quantas compras ela
  apareceu; duas linhas iguais na mesma compra contam 2).
- **Limitação conhecida (aprovada pelo líder para esta versão):** a fonte é
  `price_points`, então só aparecem itens comprados **com preço**. Item marcado
  sem preço no finalize não vira sugestão.
- Sem internet, não chame: as sugestões simplesmente não aparecem (D7).

#### Desempenho (referência no PGlite)

Com 150 mil `price_points` numa conta (500 compras × 300 itens, 2000 nomes, 30
mercados): `price_summary` com 300 chaves ≈ 300–450 ms desde a 0016 (era ≈ 200 ms;
o mercado agora vem de um join com `purchases`, e a resposta tem ~1,4 MB com 30
mercados por chave); `item_suggestions` ≈ 20 ms para um prefixo que casa ~100
nomes e ≈ 150 ms no pior caso sintético (~1100 nomes, 83 mil linhas);
`market.delete` de um mercado com 500 compras e 150 mil preços ≈ 40 ms (era
≈ 17,5 s antes da 0016). O teste está em `supabase/tests/markets-prices.test.mjs`.
