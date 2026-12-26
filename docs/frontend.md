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

Só no app (`npm --prefix app run <script>`): `dev`, `build`, `build:e2e`, `preview`, `typecheck`,
`test:e2e` (Playwright: smoke no build de produção + fluxos e axe no build simulado),
`screenshots` (gera `docs/design/exemplo-*.png` e `docs/design/p1/*.png`), `icons`.

> Builds e E2E na máquina compartilhada: `orkestrai heavy -- node "<npm-cli.js>" --prefix app run test:e2e`.

O E2E sobe dois `vite preview` e nunca reaproveita um servidor já aberto (a 4173 padrão do Vite
pode estar ocupada por outro app da máquina):

| Porta | Build | Projetos Playwright |
| --- | --- | --- |
| **4391** (`E2E_PORT`) | produção (`dist/`) | `smoke`, `screenshots` |
| **4392** (`E2E_MOCK_PORT`) | `vite build --mode e2e` + `VITE_API_MOCK=true` (`dist-e2e/`, ignorado no git) | `flows`, `a11y`, `screenshots-p1` |

Os dois aplicam `public/_headers` (CSP inclusive). O `a11y` roda o axe (WCAG 2.1 A/AA) nas telas
principais, claro e escuro, e falha com qualquer violação séria ou crítica.

## Versão do sistema

Fonte única: campo `version` do `package.json` da **raiz**. O Vite injeta `__APP_VERSION__` no build
e o rodapé de crédito mostra "V 0.1.0" em todas as telas. Diário: `CHANGELOG.md` (atualizado pelo líder).

## Atualização do app (aviso "Nova versão disponível")

O PWA usa `registerType: 'prompt'`: uma versão nova só entra depois do OK da pessoa. O registro do
service worker fica no próprio app (`useRegisterSW` em `components/UpdateProvider.tsx`, montado no
`main.tsx`), sem script inline (CSP). O `injectRegister` está desligado, então não existe mais
`registerSW.js`. O `clientsClaim` fica ligado: na primeira visita o SW assume a página na hora e o
app funciona offline desde o início. Nas atualizações não há `skipWaiting` automático.

- **Detecção:**
  - SW novo esperando (`onNeedRefresh`);
  - rede de segurança: `/version.json` mais novo que a versão embutida no JS. O arquivo é gerado
    no build com a versão da raiz (`build/version-file-plugin.ts`) e fica fora do precache. Pega
    o cliente com JS antigo mesmo se o SW falhar.
- **Quando checa** (`registration.update()` mais `/version.json`): ao abrir, a cada 30 min, quando
  a aba volta a ficar visível, no `pageshow` (o app instalado fica suspenso, não fechado) e ao
  reconectar. Há um intervalo mínimo de 10 s para não checar duas vezes seguidas.
- **Modal** (`components/UpdateDialog.tsx`): `alertdialog` com o título "Nova versão disponível",
  o texto "O equilibrio.merk foi atualizado para a versão X.Y.Z. Toque em OK para carregar as
  novidades." e os botões [OK, atualizar] e "Depois". Fica fora do `#root`, que vira `inert`; o
  foco começa no OK e fica preso no modal; Esc = "Depois".
- **OK** (`applyUpdate` em `lib/pwa/update.ts`), o equivalente ao Ctrl+F5:
  1. se há alterações na fila offline e há internet, envia antes ("Enviando suas alterações…"),
     com prazo de 10 s. As filas se registram em `lib/pwa/pending.ts` (`ListsStore.start/stop`).
     O que sobrar continua no localStorage e vai depois (as ops são idempotentes);
  2. `updateServiceWorker(true)` (skipWaiting) e espera o SW novo assumir (`controllerchange`, 5 s);
  3. limpa o Cache Storage:
     - com SW novo ativo, apaga tudo menos o precache dele. Apagar o precache novo deixaria o app
       sem abrir offline até a próxima versão;
     - sem SW novo e com internet (rede de segurança), apaga todos os caches e desregistra o SW;
       o reload busca tudo da rede e registra de novo;
  4. `location.reload()`.

  Caches com o prefixo `equilibrio-merk-data` nunca são apagados (reservado; hoje não há nenhum).
  **Nunca** toca no localStorage nem no IndexedDB: a sessão e a fila sobrevivem. Se um passo
  falhar, o reload acontece mesmo assim.
- **"Depois":** o modal some e volta depois de 30 min, ou na próxima abertura do app. A escolha
  não é guardada no aparelho, de propósito: quem está no meio da compra adia, mas não fica numa
  versão velha para sempre. Ao fechar todas as abas, o SW novo assume sozinho na próxima abertura.
- **Outra aba atualizou:** quando o SW novo assume, esta aba recarrega (`onNeedReload`).
- **"Verificar atualizações" e "Recarregar o app"** (`components/UpdateTools.tsx`). Servem para o app
  instalado em tela cheia, onde não há Ctrl+F5. Ficam na tela Minha conta (seção "Atualizações") e
  na entrada (links discretos, perto do rodapé).
  - **Verificar** checa na hora. Com versão nova, abre o mesmo modal, mesmo depois de "Depois". Sem
    versão nova, mostra "Você já está na versão X.Y.Z". Sem internet, avisa que não deu para
    verificar.
  - **Recarregar o app** faz a mesma limpeza do OK e recarrega.
- **Cache HTTP** (`public/_headers`): `/`, `/index.html`, `/version.json`, `/sw.js` e o manifest vão
  com `Cache-Control: no-cache`. `/assets/*` continua imutável (nomes com hash).
- **Transição a partir da v1.2.0:** quem está na v1.2.0 (`autoUpdate`, sem o aviso) recebe esta versão
  quando o app é fechado de vez e aberto de novo, porque o SW novo espera. Daí em diante o aviso
  funciona.
- **Testes:**
  - Vitest: `lib/pwa/update.test.ts` (ordem do OK, fila, offline, falhas, localStorage, registro das
    filas), `components/update-provider.test.tsx` (modal, OK, "Depois" com 30 min, Esc, rede de
    segurança, checagens periódicas, visibilitychange, pageshow e online, Verificar, Recarregar e
    telas) e `lib/pwa/build-files.test.ts` (`_headers`, `version.json` e configuração do PWA);
  - E2E `smoke`, no build de produção com o SW real: `version.json`; "Verificar atualizações";
    rede de segurança com OK (caches limpos, SW desregistrado, localStorage intacto, precache
    refeito); SW novo publicado com o app aberto (aviso, OK, o SW novo controla a página, sem
    desregistrar, precache preservado). O SW novo é simulado registrando `/sw.js?v=2`, porque o
    Playwright não intercepta o download do `sw.js` feito pelo `registration.update()`;
  - `a11y`: modal e entrada, claro e escuro.

## Estrutura

```
app/
  build/            utilidades do build (lê _headers, lê a versão da raiz)
  e2e/              Playwright: smoke, flows, a11y, screenshots, screens-p1, screens-p2 (+ support/helpers.ts)
  public/           _headers (segurança), _redirects (SPA), ícones, favicon
  src/lib/          router, supabase.ts, api.ts (+ api-mock.ts/mock-store.ts), auth-backend/auth-context,
                    access (guardas), errors (códigos → pt-BR), markdown + legal (docs/legal), validation…
  src/lib/lists/    Parte 2: money (centavos), ops (regras da RPC), backend (select + RPC), store (cache
                    + fila offline), selectors, context
  src/components/   AuthProvider, CookieNotice, Markdown, Tabs, CopyButton, Badge, TextArea, Field…
  src/pages/        auth/ (entrar, registrar, aguardando, trocar senha), AccountPage, ContactPage,
                    LegalPage, admin/ (usuários, segurança, mensagens), Home (Minhas listas), 404, exemplo/,
                    lists/ (lista, lixeira, histórico e compra)
  src/test/         render.tsx (App com sessão falsa), contrast.ts, paths.ts
  src/styles/       tokens.css (design tokens), base, components, pages, screens, lists, credit-footer
```

**Rodapé e "Instalar app":**
- **Rodapé (`CreditFooter`):** ao lado de "AllanZito" (link do LinkedIn) ficam três ícones SVG próprios, sem CDN por causa da CSP: WhatsApp (`wa.me`), GitHub e LinkedIn. Cada um abre em nova aba (`noopener noreferrer`), tem `aria-label` "… do desenvolvedor (abre em nova aba)", usa a cor AA do link e tem alvo de 44 px no celular.
- **Instalar app (`lib/pwa/install.ts` + `InstallButton`):**
  - O `main.tsx` importa o módulo cedo para guardar o `beforeinstallprompt`.
  - Com o evento (Chrome, Edge, Android), o botão chama `prompt()` e some quando a pessoa aceita ou quando chega o `appinstalled`.
  - No iPhone e no iPad, o botão abre a ajuda "Toque em Compartilhar ⬆️ e depois em Adicionar à Tela de Início."
  - Com o app já instalado (`display-mode: standalone` ou `navigator.standalone`), não aparece nada.
  - O botão fica no login, abaixo do formulário, e discreto no fim do menu da tela inicial.

**Logo (B2, sacola com o "e"):** a fonte é `app/src/assets/logo-b2.svg` (igual a
`docs/design/logo/opcao-b2.svg`). O `npm run icons` gera os PNG do PWA a partir dele: 192 e 512 com
cantos arredondados, e o maskable 512 e o apple-touch com fundo cheio, com o símbolo dentro da zona
segura. O `public/favicon.svg` é uma versão simplificada (sacola maior, sem os furos, "e" mais aberto)
para ler a 16 e 32 px. Na tela, o logo é o `<BrandLogo>` (SVG inline, `aria-hidden`) dentro do
`BrandBlock`.

## Roteamento

Roteador próprio, mínimo (`src/lib/router.tsx` + `navigation.ts`): o react-router 6 tem alertas
"high" sem correção na v6. Só aceita caminhos internos (recusa `//host`, `https:`, `\`, controles).
Rotas em `src/routes.ts`; o id vai na query (`useSearchParam`), exceto `/listas/:id/comparar` (Parte 3, como no plano), que fica em `PATTERN_ROUTES` (`findRoute`; o id sai do caminho por `compareIdFrom`). Cloudflare Pages: `public/_redirects` manda tudo para `index.html`.

| Caminho | Tela | Acesso |
| --- | --- | --- |
| `/entrar`, `/registrar` | Entrar, Registre-se | só visitante (logado vai ao início) |
| `/aguardando`, `/fale-conosco`, `/termos`, `/politica`, `/exemplo` | — | público |
| `/`, `/conta`, `/trocar-senha` | Início (Minhas listas), Minha conta, Trocar senha | logado |
| `/lista?id=…`, `/lixeira`, `/historico`, `/compra?id=…` | Lista, Lixeira, Histórico de compras, Extrato da compra (cupom) | logado |
| `/mercados`, `/listas/:id/comparar` | Meus mercados, Comparar mercados (Parte 3) | logado |
| `/compartilhada#c=…` | Lista compartilhada — tela de quem recebe o link (Parte 4) | público (sem login) |
| `/admin` | Painel do administrador (ativar, desativar, senha provisória, recusar cadastro / excluir conta) | só papel `admin` |

Guardas (`src/lib/access.ts`, testadas em `access.test.ts`): sem login → `/entrar`;
`mustChangePassword` → `/trocar-senha` antes de qualquer tela interna; conta com status diferente
de `active` é desconectada com aviso (`AuthProvider`); `/admin` para não-admin → início. As guardas
são só conforto: quem decide é o servidor (RLS + Edge Functions conferem papel e status a cada chamada).

## Sessão

`AuthProvider` guarda a sessão devolvida por `login` (`supabase.auth.setSession`) e lê o próprio
perfil em `profiles`. Erros vindos de qualquer tela: `account_disabled`/`pending_approval` → sai
com aviso; `must_change_password` → relê o perfil (a guarda leva à troca); `forbidden` sem sessão
válida → sai ("Sua sessão terminou"). Sem uso por 30 dias no aparelho → sai.

## Modo simulado (desenvolvimento e E2E)

`VITE_API_MOCK=true` fora do modo `production`: a API e a sessão rodam no navegador
(`localStorage`, chave `equilibrio-merk-mock-db`). Contas de teste — **só existem no seu navegador**:
`ana` (ativa), `pendente`, `desativado`, `trocar` (senha provisória), senha `senha-de-teste-123`;
`admin`, senha `senha-admin-de-teste-123`. A `ana` já tem listas de exemplo ("Compra do mês" com
sublistas e limite, "Feira de sábado") e uma compra no histórico. A RPC simulada
(`mockApplyListOps`) e a leitura (`mockListsFetch`) aplicam as mesmas regras do banco; sem
internet (`navigator.onLine` falso) elas falham como rede, para o E2E offline valer.

- **Registros de exemplo:** o histórico de segurança já vem com 3 registros semeados (inclusive uma
  "senha errada" na conta admin). No banco simulado eles têm `sample: true` e aparecem com o selo
  **Exemplo**; não contam como alerta da conta admin. O campo existe só no modo simulado
  (`MockAuditEntry` em `mock-store.ts`): não faz parte do contrato (`docs/api.md`) e `isSampleEntry`
  é sempre falso fora do modo simulado. Eventos gerados durante o teste são normais (sem selo).
- **Zerar dados de teste:** Entrar e Criar conta mostram o aviso discreto "Modo de teste" com o botão
  **Zerar dados de teste**, que chama `resetMockDb()` (apaga o banco e a sessão simulados) e recarrega
  a página; resolve, por exemplo, a senha do admin "errada" por dados antigos no navegador. As telas só
  renderizam `MockModeNotice` com `isMockEnabled()`, que é constante falsa no modo `production`:
  o aviso nem entra no pacote de produção (o texto "Zerar dados de teste" não aparece em `dist/`).

## Listas (Parte 2)

Contrato: `docs/plano-parte-2.md` e `docs/api.md` ("Listas (Parte 2)").

- **Leitura:** `select` direto nas 4 tabelas (`shopping_lists`, `list_sections`, `list_items`,
  `purchases`), com RLS, em páginas ordenadas por id. O PostgREST corta cada select em `max_rows`
  (500 no `supabase/config.toml`; o painel do hospedado vem com 1000), então o tamanho pedido NÃO
  serve de sinal de fim: o front avança pelo que veio (`from += linhas recebidas`) e só para numa
  página vazia (QA-16).
  Colunas em snake_case viram camelCase (`lists/backend.ts`); `quantity` pode chegar como texto.
- **Escrita:** só `supabase.rpc('apply_list_ops', { ops })`. Ids uuid gerados no aparelho
  (`newId`). A resposta é sempre o envelope `{ ok, applied }` ou `{ ok:false, error:{ code, message, opIndex } }`.
- **Dinheiro:** inteiro em centavos. Valor da linha = `Math.floor((Math.round(q*1000)*preço + 500)/1000)`
  (meio-para-cima, só inteiros), igual ao banco (`lists/money.ts`, testado com 0,333 kg × R$ 12,99 = R$ 4,33).
  Total do carrinho = itens marcados com preço; estimativa = todos os itens com preço; a barra do
  limite usa o carrinho (verde < 80%, amarelo 80–99%, vermelho ≥ 100%, sempre com texto e ícone).
- **Regras no aparelho:** `lists/ops.ts` reproduz a RPC (validação, tetos, idempotência, lixeira,
  finalizar). A tela recusa na hora o que o servidor recusaria, mesmo sem internet. O modo simulado
  usa o mesmo código como "servidor", em transação (tudo ou nada).
  - Tetos: 50 listas vivas e **100 contando a lixeira**; 30 sublistas e 300 itens por lista e
    **5000 itens por conta**, contando a lixeira (QA-19); 500 compras.
  - Nomes como o banco (QA-22): controles `\u0000-\u001f` e `\u007f-\u009f` viram espaço; só
    espaço/tab/quebra ASCII são juntados; o tamanho conta caracteres (`[...s].length`, emoji = 1).
    O `maxLength` dos campos é o dobro do teto, para não cortar emoji. Sublista na lixeira não
    recebe item (`not_found`) e não aparece nas opções da tela.
  - O simulado também recusa lote que alteraria mais de 3000 linhas (`batch_too_large`,
    "Alterações demais de uma vez") — `trash.empty` não conta — e devolve `internal`/`forbidden` com `opIndex: null`.
- **Sem internet (`lists/store.ts`):** o último retrato do servidor e a fila ficam no `localStorage`
  (`equilibrio-merk-lists-cache`, `equilibrio-merk-lists-queue`, formato `{ v: 2, owner, keptAt?,
  data }`). O dono é a **conta** (`user.id`, o `sub` do JWT — QA-25), não o username; a chave antiga
  (dono = username, sem `v`) é migrada para o mesmo usuário. O que for de outra conta é apagado ao
  abrir. A tela mostra o retrato com a fila aplicada por cima. Toda op entra na fila com o nome já
  limpo (`cleanName`, que também tira `\u0000` e surrogates soltos — QA-26).
  - **Ritmo (QA-27):** as alterações são juntadas — o envio sai 700 ms depois do último toque, no
    máximo 1 s depois da primeira pendente, e nunca mais de 1 vez por segundo. Também sai no
    evento `online` e ao voltar para a aba (`visibilitychange`); enquanto falhar, depois de 5 s,
    15 s, 60 s e então a cada 5 min. Lotes de até **50 ops**; reenviar é seguro (idempotente).
  - **Só sai da fila** a op que o servidor apontou: `ok:false` com `opIndex` numérico e código
    `invalid_input`, `not_found`, `limit_reached` ou `nothing_checked` — com aviso; as outras são
    reenviadas (QA-17). `limit_reached` é só teto (listas, itens, sublistas).
  - **`batch_too_large`** (o lote passaria de 3000 linhas alteradas — QA-18) com `opIndex` = k > 0:
    reenvia `ops[0..k-1]` num lote e continua da op k em outro, sem descartar nada. Com k = 0 (uma
    op sozinha estoura), descarta essa op com aviso.
  - **HTTP 400/413/422 fora do envelope** (o PostgREST recusou o corpo antes da RPC, ex.: `\u0000`
    no jsonb — QA-26): lote > 1 → envia a metade da frente até isolar. A op isolada só sai (com o
    aviso de op inválida) se o servidor estiver respondendo: já aceitou algo neste envio, ou
    aceita a **próxima op mandada sozinha**. Se a próxima também levar 400/413/422, é erro do
    servidor (QA-28): nada sai, vale a espera crescente e o aviso normal depois de 10 falhas.
  - **`rate_limited`** (60 lotes/min): a fila fica e o próximo envio espera a janela de 60 s
    acabar; não conta como falha (sem aviso de envio atrasado — QA-27).
  - **Todo o resto mantém a fila** e tenta de novo: sem rede (status 0), 403/408/429/5xx do
    gateway, `internal`, `forbidden` sem `opIndex`, resposta fora do envelope (com `console.warn`
    em dev).
  - **401:** `auth.refreshSession()` e reenvia. Se o refresh for recusado (sessão acabou de vez),
    o app sai guardando a fila e avisa na tela de entrada.
  - Depois de 10 falhas seguidas (com nova tentativa agendada): "Não foi possível enviar X
    alterações. Elas continuam guardadas neste aparelho. O envio é tentado de novo sozinho." Nada
    é apagado.
  - Indicador: "Sem internet — X alterações aguardando envio".
  - **Finalizar exige internet:** primeiro envia a fila; só então manda `list.finalize`. O
    `purchaseId` da tentativa é reusado até dar certo (resposta perdida não grava outra compra).
  - **Sair da conta** (início, Minha conta, Trocar senha): com fila, primeiro tenta enviar já
    (`sendPendingNow`, até 3 s, por cima da espera do agrupamento; o botão mostra "Enviando…" —
    QA-29). Na espera do `rate_limited` não força. Só se ainda sobrar algo pede confirmação
    ("Sair mesmo assim"); "(sem internet)" só aparece com `navigator.onLine` falso. Depois o
    `AuthProvider` apaga cache e fila (`clearListsStorage`).
  - **Sessão que acaba sozinha** (restore sem sessão, conta desativada, 401 sem refresh — QA-20):
    apaga o cache; a fila só fica se tiver alterações pendentes, até a MESMA conta entrar (aí é
    enviada), por no máximo **30 dias** (`keptAt`; depois é apagada ao abrir o app — QA-25). Ao
    entrar outra conta, o que for de outro dono é apagado; o aviso na tela de entrada diz isso.
- **Telas:** Minhas listas (criar, renomear, limite, apagar → lixeira; "X de 50"); Lista (adicionar
  rápido no topo com nome + Quantidade (padrão 1, `inputmode="decimal"`) + Unidade (padrão `un`,
  fica a última usada) + Adicionar; a validação é a mesma do editor, `quantityInputProblem` em
  `money.ts`; abaixo de 375 px o botão desce para a própria linha; sublistas recolhíveis, caixa de marcar de 48 × 48 px, quantidade/unidade/preço,
  rodapé fixo com carrinho, limite e estimativa, finalizar com reaproveitar/encerrar); Lixeira
  (restaurar, dias restantes, esvaziar com confirmação); Histórico (lista + "Ver extrato", apagar com
  confirmação; o extrato é descrito em "Extrato da compra"). Capturas 390 px: `docs/design/p2/` (`npm run screenshots`).
- **Testes:** `lists/money|ops|store.test.ts`, `pages/lists/lists-pages.test.tsx`; E2E `flows`
  (fluxo completo e modo offline com `context.setOffline`) e `a11y` (telas das listas, claro e escuro).

## Mercados, último preço e comparação (Parte 3)

Contrato: [`plano-parte-3.md`](plano-parte-3.md) (D1–D9) e [`api.md`](api.md#mercados-e-preços-parte-3).

- **Dados:** `ListsSnapshot` ganha `markets`; `ShoppingList.marketId`, `Purchase.marketId/marketName`.
  Os preços pagos (`price_points`) **não** são baixados: o app usa as RPCs de leitura
  `price_summary(keys)` e `item_suggestions(prefix)` (`ListsBackend.priceSummary/itemSuggestions`,
  `ReadResult`: `ok` | `network` | `unavailable`). Qualquer falha, inclusive o HTTP 400 (22023)
  de entrada inválida, vira "sem dados" e a tela segue. Cache antigo (sem `markets`) é completado
  com `withDefaults`.
- **Escrita:** `market.create/update/delete`, `marketId` em `list.create/update` e
  `list.finalize.marketId` vão pela mesma fila offline (`apply_list_ops`). `ops.ts` espelha o banco:
  nome 1–40 e observação até 80 (só espaços = null), teto de 30 (`limit_reached` "Você chegou ao
  limite de 30 mercados."), `not_found` "Mercado não encontrado.", `market.delete` definitivo
  (lista/compra/preço ficam sem o mercado, o nome do retrato fica; conta 1 linha no orçamento),
  finalizar grava um preço pago por item marcado com preço e com chave.
- **`lib/lists/prices.ts`:**
  - `itemKey()` espelha **exatamente** `app_private.item_key` (sem `toLowerCase`/`normalize`/`\s`).
    `prices.test.ts` roda os vetores de `supabase/tests/fixtures/item-key-vectors.json` e compara
    com a referência `supabase/tests/support/item-key.mjs`.
  - Unidade-base: g → kg e ml → L (×1000). `lineFromBase` usa BigInt, porque o preço-base pode
    passar de 2³¹; `unit_price_cents` vira `number`, exato até 2⁵³ (`mapPriceRow` recusa acima disso).
  - `priceSummaryFrom`/`suggestionsFrom` são as RPCs calculadas para o modo simulado e os testes.
  - `lastPriceFor` (D4: mercado da lista, senão qualquer um), `estimateWithHistory` (D5) e
    `compareMarkets` (D6: cobertura desc, total asc; "Mais barato" só com cobertura completa).
- **Cache de preços (`store.ts`):** `loadPrices(listId, keys)` (até 300 chaves únicas) guarda o
  resumo por lista em `equilibrio-merk-lists-prices`, com o mesmo dono (`v: 2`, user.id), no
  máximo 50 listas. Ao reabrir, o cache vem com `fresh: false`, e a tela mostra "Preços de <data>".
  O cache sai com `clearListsStorage` e quando outra conta entra. `useListPrices` pede o resumo
  400 ms depois de mudarem os nomes (e ao abrir), só com internet.
- **Telas:**
  - **Meus mercados** (`/mercados`, link no início): cadastrar, editar nome e observação, apagar
    com confirmação, mostrando "X de 30".
  - **Ajustes da lista:** "Onde vou comprar" (select). "Novo mercado…" cria o mercado e liga à
    lista no mesmo lote. O card mostra "Onde vou comprar: X".
  - **Finalizar:** "Mercado desta compra" vem com o mercado da lista e dá para trocar ou deixar
    sem. Vai na op, só nesta compra.
  - **Item sem preço:** a linha mostra "último R$ 8,99 / kg".
  - **Editor:** caixa "Último: R$ 8,99 / kg · Mercado · 12/12" com **Usar**. O preço nunca é
    preenchido sozinho. **QA-35** (`lastPriceUse`): "Usar" nunca preenche um preço diferente do
    lido, nem 0 a partir de um preço > 0. Em kg/L/un… preenche sempre; em g/ml, só se o preço por
    kg/L for múltiplo de 1000 (cabe exato em ¢/g). Senão o botão vira **"Usar em kg"** (ou L):
    troca a unidade e converte a quantidade (300 g → 0,3 kg, só se couber em 3 casas) e avisa
    "Unidade trocada para kg (300 g = 0,3 kg)." num `role=status`. Se não couber, não há botão,
    só a dica "Para usar este preço, troque a unidade para kg".
  - **Rodapé:** a estimativa usa o último preço nos itens sem preço e mostra "(inclui N preços do
    histórico)". O carrinho não muda.
  - **Comparar mercados** (`/listas/:id/comparar`): mostra cobertura e total por mercado, o
    destaque "Mais barato" (texto e ícone, não só cor), "Faltam preços" quando nenhum mercado tem
    todos os itens, o mais barato por item e "confira no caixa".
  - **Sugestões:** `ItemNameCombobox` segue o padrão combobox do ARIA 1.2: `role=combobox`,
    `aria-expanded`, `aria-controls` e `aria-activedescendant`; setas, Enter escolhe a ativa, Esc
    fecha; a contagem é anunciada em `role=status`. Mostra até 8 itens, 250 ms depois da última
    tecla. Escolher preenche o nome e a unidade, e a quantidade fica. Sem internet ou com falha,
    não aparece nada.
  - **Histórico:** mostra o mercado da compra.
- **Mock:** `api-mock` usa `mockPriceSummary`/`mockItemSuggestions` (como no banco, QA-36: só
  conta não ativa ou com senha provisória recebe `[]`; o admin ativo lê os próprios preços; a
  senha provisória não grava, `forbidden`; sugestões empatadas saem pela chave; `position` na
  faixa do int4), a leitura não traz `pricePoints`, e o export traz `markets` e `pricePoints` sem a
  chave interna. A "ana" tem 3 mercados de exemplo e 3 compras com preços pagos (a comparação
  funciona logo de cara). Banco salvo antes da Parte 3 ganha `markets: []`.
- **Testes:** `lists/prices|ops-markets|store-prices|backend-prices.test.ts`,
  `pages/lists/p3-pages.test.tsx`; E2E `flows` (último preço → comparar → Usar → sugestão →
  finalizar em outro mercado → Meus mercados) e `a11y` (mercados, sugestões, editor, finalizar e
  comparar, claro e escuro). Capturas 390 px: `docs/design/p3/` (`screenshots-p3`).

## Lista compartilhada por link (Parte 4)

Contrato: `docs/api.md` ("Link compartilhado (Parte 4)"); decisões em `docs/plano-parte-4.md`.

- **Dono** (`pages/lists/SharePanel.tsx`, cartão "Compartilhar a lista" na tela da lista): gerar link
  (só com internet; com alterações na fila, a fila é enviada antes), **Copiar link**, **Enviar…**
  (`navigator.share`, só onde existe), validade, **Gerar outro link** e **Cancelar link** (com
  confirmação), aparelhos que abriram (`share_status`: apelido, quando abriu, último acesso; até 5) e o
  aviso "Quem tiver o link pode ver e alterar esta lista". As operações `share.create`/`share.cancel`
  vão sozinhas para `apply_list_ops` (`ListsStore.createShare/cancelShare`), **fora da fila offline**.
- **O código aparece uma vez só:** fica no estado do painel (memória) e some ao fechar; nunca vai para
  `localStorage`, cache do store, log ou URL de navegação (um teste confere o `localStorage`).
- **Marcas:** itens com `shopper_marked` mostram "alterado por <apelido>" / "alterado pelo comprador"
  (`lib/share/owner.ts`). Qualquer alteração do dono no item limpa a marca (mesma regra no banco e no
  simulado, `stampItems` em `ops.ts`).
- **Atualização a cada 10 s** (`useSharePolling`): só com link ativo, tela aberta, aba visível e
  internet; relê a lista (`store.refresh`) e o `share_status`. Do lado de quem recebe, o mesmo intervalo
  com `share.read` (limite do servidor: 60/min por sessão).
- **Quem recebe** (`pages/shared/SharedListPage.tsx`, rota pública `/compartilhada`): `main.tsx`
  chama `captureShareCode()` antes de renderizar — lê `#c=`, guarda o código **só em memória** e apaga
  o fragmento com `history.replaceState` (código malformado vira "link inválido"). Mostra o
  `aviso-comprador-link` (texto exato de `docs/legal/avisos.md` §5), apelido opcional (≤ 30),
  confirmação de 18+, links para Termos/Política e "Fale com o administrador". Depois, `share.open`
  devolve o token da sessão (guardado em `equilibrio-merk-shared-session`; o código não).
- **Tela enxuta:** reaproveita `ListScreen` em `mode="shopper"` — marcar, preço, quantidade/unidade,
  incluir e mandar para a lixeira; sem histórico, mercados, último preço, sublistas novas, ajustes da
  lista ou finalizar. Aviso "avise quem enviou a lista para finalizar a compra", mercado e validade.
- **Fila offline própria:** um `ListsStore` com chaves próprias (`SHOPPER_KEYS`:
  `equilibrio-merk-shared-cache|queue|prices`) e backend `lib/share/backend.ts` (`share.ops`/`read`),
  então valem as mesmas regras QA-17/26/28 (descarta só a operação apontada, bisseção do 400, lotes
  grandes divididos). `share_expired`/sessão inválida → a fila é apagada e a tela diz "Este link não
  vale mais", com quantas alterações não foram enviadas. **Sair desta lista** chama `share.leave` e
  apaga tudo do aparelho.
- **Cliente:** `lib/share/client.ts` chama a função `share` só com a chave pública (sem JWT de
  usuário), `credentials: 'omit'`, `cache: 'no-store'`, `referrerPolicy: 'no-referrer'`.
  `Referrer-Policy: no-referrer` já é global (`public/_headers` + `<meta name="referrer">` no
  `index.html`), então vale também nesta rota.
- **Modo simulado:** `share.*` em `mockApplyListOps`, `mockShareStatus` e `mockShareCall` com as
  mesmas regras (20 links/dia, 5 aparelhos, gerar de novo cancela o anterior, finalizar expira, apagar
  cancela, só `item.create/update/delete` sem `position`). O código fica em texto no banco simulado
  (só no modo simulado). A "ana" já tem um link ativo na "Compra do mês" com a "Maria" e duas marcas;
  o aviso "Modo de teste" tem o botão **Abrir o link de exemplo do comprador** (import dinâmico, fora
  do pacote de produção).
- **Nomes isolados (QA-39):** nome de item, sublista, lista, mercado e apelido aparecem em `<bdi>` em
  todas as telas (inclusive "alterado por <apelido>"); dentro de frases (avisos de status,
  confirmações) vão entre FSI/PDI com `isolate()` de `ops.ts`. Assim uma marca de direção no nome
  (U+202E etc.) não vira o texto ao lado. O apelido sai do aparelho já sem essas marcas (`BIDI_MARKS`).
- **Nomes limpos na fila do comprador (QA-40):** a fila de quem recebe usa o mesmo `ListsStore.mutate`
  do dono, então toda op entra com `withCleanNames` (`\u0000` e surrogate solto viram espaço); um
  400/413/422 fora do envelope segue as regras QA-26/28 (`bad_request` → bisseção).
- **Correções da revisão das telas (QA-42..44):** a captura do `#c=` compara o caminho normalizado
  (`/compartilhada/` e `/compartilhada/?x=1` também tiram o código da barra; a busca `?x=1` fica).
  Ao abrir um link novo, a fila do link anterior é enviada antes (`sendPendingNow`, com prazo); o
  que sobrar é avisado com o número ("Alterações não enviadas"). Sessão que venceu com o app
  fechado: a fila é contada antes de apagar e a tela diz quantas foram descartadas. No simulado:
  sublista de outra lista → `not_found`; apelido com o mesmo filtro do banco (U+00AD, U+180E,
  U+200B–200F, U+202A–202E, U+2060–2064, U+2066–2069, U+FEFF, U+061C); `share.cancel` de lista de
  outra conta → `ok` sem mudar nada.
- **Testes:** `lib/share/share-mock|session.test.ts`, `pages/shared/p4-pages.test.tsx`; E2E `flows`
  (dono gera → comprador abre e marca → dono vê a marca → dono cancela → comprador vê "não vale mais")
  e `a11y` (painel, aviso, lista e saída, claro e escuro). Capturas 390 px: `docs/design/p4/`
  (`screenshots-p4`).

## Extrato da compra (cupom térmico)

`/compra?id=…` mostra a compra finalizada como **cupom de impressora térmica**. É a tela aberta
logo depois de "Finalizar compra" e pelo "Ver extrato" de cada compra do Histórico. Usa só o retrato
guardado em `purchases`, sem RPC nova nem mudança no banco.

- **Modelo único:** `lib/receipt/model.ts` (`buildReceipt`) agrupa os itens por sublista, na ordem
  em que foram finalizados. O modelo alimenta três saídas:
  - a tela (`components/Receipt.tsx`);
  - o texto de 32 colunas (`lib/receipt/text.ts`), com valores alinhados à direita. Nomes longos
    quebram por palavra; uma palavra maior que a linha é cortada. Caracteres de controle e de
    direção são retirados;
  - o PNG (`lib/receipt/image.ts`), desenhado em `<canvas>` próprio com as mesmas linhas do texto.
- **Conteúdo:** marca, "EXTRATO DA COMPRA", mercado, lista, data e hora, e os itens (nome, depois
  "qtd unidade × preço" e o valor). Com sublistas, mostra o nome de cada grupo; o subtotal aparece só
  com 2 ou mais grupos. Depois vêm o TOTAL, o nº de itens, o limite (e "passou do limite"),
  "Obrigado pela preferência!" e "Não é documento fiscal".
- **Visual (`styles/receipt.css`):** papel creme `#fffdf5` e tinta `#1c1b18`, fixos, então o cupom
  continua claro no tema escuro. Fonte monoespaçada do sistema (a CSP não permite fonte externa),
  largura de até 380 px e picote em cima e embaixo feito com `conic-gradient`. O contraste AA é
  testado em `styles/receipt.test.ts`.
- **Acessibilidade:** `article` com título ("Extrato da compra · equilibrio.merk"), `dl` para
  mercado, lista e data, e listas "Itens da compra" (uma por sublista). Os tracejados ficam com
  `aria-hidden`.
- **Compartilhar (`components/ReceiptShare.tsx`, `lib/receipt/share.ts`):**
  1. Com `navigator.share` e `canShare({ files })`, envia o PNG do cupom mais o texto. O PNG é gerado
     ao abrir a tela, para o toque chamar `share` na hora (o Safari exige isso).
  2. Com `navigator.share` sem suporte a arquivos, envia só o texto.
  3. Sem `navigator.share`, mostra "Copiar texto" e o link "Enviar pelo WhatsApp". O link é
     `https://wa.me/?text=` com o texto entre ```, para o WhatsApp usar fonte monoespaçada.

  Cancelar (`AbortError`) não mostra nada. Outra falha mostra um aviso e as opções do caminho 3.
- **Testes:**
  - `lib/receipt/receipt.test.ts`: formato BRL, alinhamento e quebra;
  - `lib/receipt/share.test.ts`: os 3 caminhos, cancelar e falha;
  - `pages/lists/receipt-page.test.tsx`: a tela;
  - E2E `flows` "extrato de compra antiga": PNG real do canvas, cópia e WhatsApp;
  - `a11y` na tela "compra";
  - captura claro e escuro em `docs/design/extrato-termico.png` (`screenshots-extrato`).

## Itens em falta: arrastar para a esquerda (Excluir · Não tem no mercado)

Contrato do banco: `item.set_unavailable` e o campo `unavailable` (migração 0020, `docs/api.md`).
O aplicador local (`lib/lists/ops.ts`), o modo simulado (`api-mock`) e o link compartilhado seguem as
mesmas regras: `true` tira o "pego"; marcar pego (`item.update checked:true`) limpa o "em falta";
repetir o valor não grava nada; `list.finalize` leva pegos **e** em falta no retrato (em falta sem
preço, `unavailable: true`), total e preços pagos só dos pegos; reaproveitar zera tudo.

- **Gesto** (`components/lists/SwipeRow.tsx`, pointer events, sem biblioteca): arrastar a linha para
  a esquerda revela **"Não tem no mercado"** e **🗑️ Excluir**. Abre ao soltar depois de 30% da
  largura; antes disso volta. Arrastar até o fim só revela (nunca executa). Só vira arraste se o
  movimento é mais horizontal que vertical (`touch-action: pan-y` deixa a rolagem com o navegador).
  Tocar fora, tocar na própria linha, Esc ou o foco saindo da linha fecham. Uma linha aberta por vez.
  Sem transição com `prefers-reduced-motion`.
- **Teclado e leitor de tela:** o botão **⋯ "Mais ações para <item>"** abre as mesmas ações, com o
  foco na primeira; Esc fecha e devolve o foco ao ⋯. Fechadas, as ações ficam `inert` e
  `aria-hidden`. Cada mudança é anunciada na linha de status da lista (`role="status"`).
- **Não tem no mercado:** o item fica apagado, com o nome riscado e a etiqueta **"Em falta"**; vai
  para o fim da sublista, depois dos pegos (`shoppingOrder`: a pegar → pegos → em falta); sai do
  carrinho, da estimativa (com e sem histórico) e do resumo da sublista ("· 1 em falta"). Arrastando
  de novo aparece **"Tem sim"**, que desfaz. Marcar o item como pego também limpa.
- **Excluir:** sem confirmação. Aviso **"Item excluído · Desfazer"** por 5 s, acima do total
  (`UndoToast` + `lib/lists/use-delete-undo.ts`). Dono: `item.delete` na hora (lixeira de 30 dias)
  e "Desfazer" manda `item.restore`. Quem recebeu o link não tem `item.restore`: o item some da
  tela e o `item.delete` só é enviado quando o aviso some (ou a tela fecha); "Desfazer" não envia nada.
  Se a exclusão veio do teclado, o foco vai para o "Desfazer".
- **Link compartilhado:** a tela é a mesma (`ListScreen`), então o gesto também vale lá;
  `item.set_unavailable` é permitido pelo link (fica a marca "alterado por …").
- **Extrato:** seção **NÃO ENCONTRADOS** depois do total, com nome e quantidade, sem valor — na
  tela, no texto compartilhado e no PNG. Compras de antes da 0020 não têm o campo (= nada em falta).
- **Ordem de publicação:** o select de `list_items` passa a pedir a coluna `unavailable`; a migração
  0020 precisa estar no banco antes deste front.

## Lista por voz (Parte 5)

Contrato: `docs/plano-parte-5.md` (D1–D9); textos legais: Termos §8, Política §2.6, Avisos §4
(`aviso-microfone`, texto exato lido de `docs/legal/avisos.md`).

- **Só front (D1):** usa a Web Speech API do navegador (`lib/voice/speech.ts`, `lang = 'pt-BR'`,
  `interimResults` só na tela). **Sem `MediaRecorder` e sem `getUserMedia` próprio**; o app não grava
  nem recebe áudio. O texto reconhecido vira `item.create`/`item.update` comuns, que passam pela fila,
  pela RPC (dono) ou pela função `share` (quem recebeu o link) e por todas as regras das Partes 2–4.
- **Botão (D2):** microfone ao lado de "Adicionar item" (`components/lists/Voice.tsx`), na tela do dono
  e na de quem recebeu o link (a mesma `QuickAdd`). Toque para começar e para parar; para sozinho
  com 8 s sem fala nova ou 60 s no total. "Ouvindo…" em `aria-live`. Sem suporte (Firefox), o botão
  some e aparece "Seu navegador não reconhece voz; digite o item."
- **Primeiro uso (D3):** o `aviso-microfone` aparece antes de ligar; "Agora não" não liga nada (o aviso
  volta no próximo toque); "Usar a voz" guarda `equilibrio-merk-voz:<dono>` = `1` no aparelho, por
  conta (user id) ou por sessão de quem recebeu o link (`shopper:<id local>`). Só depois disso o
  navegador pede a permissão.
- **Parser (D4, `lib/voice/parse.ts`, funções puras):** separa por vírgula, " e ", " mais ",
  "depois", "também", pausa (cada resultado final) e linha nova; números por extenso (1–20, dezenas,
  centenas, "vinte e cinco", "duzentos e cinquenta"), "meio/meia", "um e meio", "dois quilos e meio",
  dígitos com vírgula ou ponto e "500g"; unidades kg/g/L/ml/pacote/caixa/dúzia/bandeja/un. Decimal só
  em kg/g/L/ml (até 3 casas); fora disso inteiro, mínimo 1, teto 9999. "Meia dúzia" vira 6 un. Tira
  ruído ("eu quero", "coloca", "hum", "por favor") e artigos/preposições soltos; primeira letra
  maiúscula; `cleanName` e limite de 80. Duplicados da mesma fala somam pela `itemKey` + unidade.
  Bateria com mais de 100 frases em `parse.test.ts`.
  - **Milhar e "mil" (QA-48):** "1.500"/"2.000" são milhar (ponto entre grupos de 3); "1,5" é decimal;
    ".5" é 0,5; "mil" multiplica ("dois mil", "mil e quinhentos", "mil duzentos"); "dúzia e meia" = 18 un.
  - **Pedaço só com quantidade (QA-48/QA-54):** (1) se o pedaço anterior tem nome e nenhuma
    quantidade dita, a quantidade é dele: "arroz" [pausa] "dois quilos" → Arroz 2 kg; (2) senão,
    ligado por **"e" na mesma fala** a um pedaço que começa com quantidade de unidade que combina
    (kg↔g, L↔ml, ou a mesma), soma na unidade menor: "um quilo e 500 gramas de carne" → Carne 1500 g.
    Pausa ou vírgula não junta com o seguinte; (3) senão vira linha **sem nome** no resumo, marcada
    com "Diga ou digite o nome do item." — nunca some calado.
  - **Número dentro do nome (QA-55):** o número falado por extenso guarda a palavra original e só vale
    na posição de quantidade: "café três corações", "pão sete grãos", "torta mil folhas".
  - **Fechamento (QA-52):** pedaço que é só "pronto", "é isso (aí)", "só isso", "mais nada", "acabou",
    "tchau", "obrigad[oa]" é ruído; "por favor" no começo também. "Pôr" é comparado com acento.
    "pronto" e "nada" só são ruído como pedaço inteiro ("feijão pronto" fica, QA-56).
- **Duplicado na lista (D4):** item **não marcado** da mesma lista com a mesma `itemKey` e unidade
  soma a quantidade (`item.update`); o resto entra na sublista escolhida no "Adicionar item".
- **Conferir (D5):** "Entendi: Arroz 2 kg · Café 1 pacote · Leites 3 un" e um resumo editável (nome,
  quantidade, unidade, "Tirar"), no máximo 50 itens por fala. Nada entra sem "Adicionar". O erro fica
  no campo certo (`Field` com `aria-invalid` e `aria-describedby`); nome com `maxLength` 80 e
  conferido no "Adicionar" (QA-51).
- **Desfazer (D6):** "N itens adicionados · Desfazer" por 10 s; manda `item.delete` dos criados e,
  nos somados, **subtrai da quantidade atual o que a voz somou** (`resolveVoiceUndo`, QA-49), pela
  fila (funciona sem internet). Se o item mudou de unidade, sumiu ou ficaria abaixo do mínimo, não
  mexe nele e avisa "O <nome> foi alterado depois; confira a quantidade."
- **Foco (QA-50/QA-57):** ao fechar o aviso ("Usar a voz" ou "Agora não") ou o resumo e depois do
  "Desfazer", o foco volta ao botão do microfone (sem suporte, ao campo "Adicionar item"), sem roubar o
  foco de quem já está em outro lugar. Quando o "Desfazer" some sozinho (10 s), só devolve o foco se
  ele estava no próprio "Desfazer".
- **Privacidade (D7):** o texto falado fica só no estado da tela até confirmar; nunca vai para
  `localStorage`, log ou terceiros nossos (teste confere aparelho, console, `getUserMedia` e
  `MediaRecorder`). Nada para a CSP liberar; `Permissions-Policy: microphone=(self)` já vale.
- **Testes:** `lib/voice/parse.test.ts`, `pages/lists/p5-voice.test.tsx` (Web Speech simulada em
  `test/fake-speech.ts`); E2E `flows` (aviso → fala → resumo → adicionar → Desfazer no dono e em quem
  recebeu o link, que o dono vê) e `a11y` (aviso, ouvindo, resumo e desfazer, claro e escuro), com a
  API simulada por `installFakeSpeech`/`say` (`e2e/support/helpers.ts`). Capturas 390 px:
  `docs/design/p5/` (`screenshots-p5`).

## API (Edge Functions)

`src/lib/api.ts` segue o contrato (POST JSON, `{ ok, data } | { ok, error: { code, message } }`).
Respostas fora do formato e falhas de rede viram mensagens genéricas (não vazam detalhes).
Com `VITE_API_MOCK=true` usa `api-mock.ts` — **nunca** em build de produção (o código simulado nem
entra no bundle). Username: mesma regra do banco/GoTrue (`src/lib/validation.ts`).
Contrato final: `docs/api.md`. Códigos de erro → textos simples em `src/lib/errors.ts` (para
`invalid_input`, `weak_password`, `forbidden` e `rate_limited` vale o motivo específico do servidor;
`invalid_credentials` é sempre a mesma frase, para não revelar se o usuário existe).

## Segurança no front

- `public/_headers` é o **modelo** dos cabeçalhos: CSP estrita (`script-src 'self'`, `style-src 'self'`,
  sem inline/eval, `connect-src 'self'`), HSTS, nosniff, `Referrer-Policy: no-referrer`,
  `frame-ancestors 'none'`, Permissions-Policy (microfone só `self`), COOP/CORP.
- **CSP com o host exato (QA-07):** o build (`build/security-headers-plugin.ts`) gera `dist/_headers`
  acrescentando em `connect-src` só `https://<projeto>.supabase.co` e `wss://<projeto>.supabase.co`,
  lidos de `VITE_SUPABASE_URL`. Nunca há curinga. **O build de produção falha** sem
  `VITE_SUPABASE_URL` válida (https) ou sem `VITE_SUPABASE_ANON_KEY`: configure o `app/.env` (ou as
  variáveis do Cloudflare Pages) antes de `npm run build`. O build `e2e` (simulado) não exige.
- O `vite preview` aplica o `_headers` **gerado**, então o E2E prova a CSP real (o smoke confere o host).
- Service worker não guarda respostas da API em cache (só os arquivos do app).
- ESLint bloqueia `dangerouslySetInnerHTML`, `eval`, `target="_blank"` sem `rel`.
- Termos/Política/avisos: `docs/legal/*.md` entram no build como texto e são desenhados por um
  leitor de Markdown próprio que só gera elementos React (nunca HTML cru): HTML no texto aparece como
  texto; links só `https:`, `mailto:` e rotas internas (o resto vira texto); comentários
  `<!-- -->` (notas para o dono) são removidos. `termsVersion` do cadastro = "**Versão:**" de
  `termos-uso.md` (um teste garante).
- Honeypot (`website`) no cadastro e no contato: fora da tela, `aria-hidden` e `tabindex=-1`.
- Senha provisória: mostrada uma vez e some ao confirmar; nunca vai para `localStorage`.
- **Captcha Cloudflare Turnstile (QA-01) — preparado e DESLIGADO.** Só liga com
  `VITE_CAPTCHA_SITE_KEY` (chave pública). Sem ela: nada aparece em Entrar/Criar conta, nenhum script
  de terceiros é carregado e a CSP não libera a Cloudflare. Com ela: o script oficial é carregado como
  arquivo (`challenges.cloudflare.com/turnstile/v0/api.js`), a CSP do build libera esse host só em
  `script-src` e `frame-src`, o envio exige a verificação e o token vai como `captchaToken` em
  `login`/`register` (renovado a cada tentativa, pois vale uma vez). Para ligar (decisão do dono):
  chave pública no build, segredo no Supabase (Auth > Captcha) e `CAPTCHA_ENABLED=true` nas Edge
  Functions. Ao ligar, conferir a tela no celular e o console (CSP) com a chave real.

## Compra no mercado: editar o item

- **Editar** abre uma folha (`components/Sheet.tsx`, `role="dialog"`) que cabe a partir de 320×568. Ela usa `max-height: 100dvh`, ou a altura do `visualViewport` quando o teclado abre (`--sheet-vh`). O conteúdo rola por dentro e **Salvar/Apagar** ficam num rodapé fixo. O campo que recebe foco rola para a vista (`scrollIntoView`). O foco fica preso na folha, e Esc ou o fundo fecham sem salvar.
- O campo de **preço** abre com foco e com o valor selecionado (`inputmode="decimal"`).
- **🎤 no preço** (`components/lists/PriceMic.tsx`) usa `lib/voice/speech.ts` com `stopOnFinal` e o mesmo aviso de primeiro uso da lista por voz. A fala passa por `parsePriceBRL` (`lib/voice/price.ts`, função pura) e só preenche o campo: nada é salvo nem gravado. Sem suporte a voz, o botão não aparece. Erro de permissão mostra uma mensagem amigável.
- Ao salvar um preço novo num item **não pego**, aparece "Marcar *Arroz* como pego?" (`PickDialog`, `role="alertdialog"`), com foco em **Sim, marcar**. Esc vale como **Agora não**, e o foco volta para a caixa do item. Item já pego não pergunta.
- **Ordem:** em cada sublista e na parte sem sublista, os não pegos ficam em cima e os pegos embaixo, cada bloco na ordem original. Ao marcar, o item muda de lugar, a mudança é anunciada no `role="status"` e o foco continua na caixa dele. Vale também para quem recebeu o link, porque a tela é a mesma (`ListScreen`).

## Grupos automáticos

- **Dicionário embutido** (`app/src/lib/categories/dictionary.ts`): cerca de 370 itens comuns → grupo › subgrupo, em 12 grupos (Hortifrúti, Padaria, Frios e Laticínios, Açougue e Peixaria, Mercearia, Bebidas, Limpeza, Higiene e Beleza, Congelados, Bebê, Pet, Utilidades).
  - A chave é a do banco (`itemKey`).
  - A busca vai por níveis, do nome inteiro até a primeira palavra ("sabão em pó Omo 1 kg" → "sabão em pó"). Cada nível tenta também o plural simples (limões → limão, pães → pão).
- **Prioridade** (`lib/categories/group.ts`, `resolveGroup`): em cada nível, a memória da conta (`item_categories()`, lida ao abrir a lista e guardada no aparelho com a chave `equilibrio-merk-lists-categories`, ligada à conta) vem antes do dicionário. O nome mais específico ganha: "leite condensado" vai para Mercearia mesmo que a conta tenha ensinado "leite".
- **Ao adicionar** (digitado ou por voz) com "Sem sublista": `autoGroup` põe o item na sublista com o nome do grupo (sem diferença de maiúsculas/acentos) e acrescenta um `section.create` no mesmo lote se ela faltar.
  - Também funciona sem internet.
  - Se a lista já tem 30 sublistas, o item entra sem agrupar.
  - Sublista escolhida em "Em qual sublista" manda.
  - Quem usa o link compartilhado não agrupa.
- **Aviso** (`components/lists/GroupToast.tsx`): aparece logo abaixo do campo, com "Adicionado em Limpeza · Trocar".
  - "Trocar" abre a escolha da sublista e move o item.
  - Se a sublista foi criada só para ele e ficou vazia, ela vai para a lixeira.
  - O aviso some depois de 8 s, se ninguém estiver nele.
  - No Desfazer da voz, as sublistas criadas que ficaram vazias saem junto.
- **Aprender:** o banco aprende nas ops (0019). O app atualiza o cache na hora, em `ListsStore.mutate`, com as mesmas regras do trigger (`learnFromOps`).
- **Desligar:** "Agrupar automaticamente", no cartão de ajustes da lista. Fica ligado por padrão e é guardado no aparelho (`equilibrio-merk-agrupar`).
- **Modo simulado:** a memória fica no banco simulado (localStorage), com o mesmo contrato:
  - a semente vem dos itens em sublistas;
  - aprende nas ops do dono;
  - tem teto de 2000;
  - entra na exportação e sai na exclusão da conta.


## Tema claro/escuro (Minha conta › Aparência)

- **Escolha:** Automático (igual ao celular, padrão) · Claro · Escuro. Ela fica no card "Aparência" de Minha conta e num link discreto "Aparência: …" na tela de entrada, que funciona sem login. O controle usa radios nativos com cara de seletor segmentado (`components/ThemePicker.tsx`, `styles/theme.css`).
- **Onde fica salvo:** `localStorage['eq.theme']` = `light` | `dark`. No Automático a chave é apagada. Não vai para o servidor e não é dado pessoal.
- **Como aplica** (`lib/theme.ts`):
  - O `<html>` recebe `data-theme="light|dark"` (o tema em uso) e `data-theme-mode` (a escolha).
  - Os tokens escuros e o cabeçalho escuro respondem a `:root[data-theme='dark']`.
  - No Automático, `startTheme()` (chamado no `main.tsx`) acompanha `prefers-color-scheme` pelo `matchMedia` e as outras abas pelo evento `storage`.
  - `<meta name="theme-color">` e `<meta name="color-scheme">` acompanham. Num tema forçado, as duas metas de theme-color ficam com a cor escolhida.
- **Sem piscar:** `public/theme-boot.js` é um script clássico, bloqueante e pequeno no `<head>` do `index.html`, e aplica o tema antes da 1ª pintura.
  - É servido pelo próprio site, então a CSP continua `script-src 'self'`, sem inline, sem hash e sem `'unsafe-inline'`. As regras do QA (nenhum script inline) continuam valendo.
  - O SW o guarda junto do app (offline) e o `_headers` o serve com `no-cache`.
  - O hash na CSP para um script inline foi descartado: um script inline exigiria afrouxar a regra do QA, e qualquer edição exigiria trocar o hash.
  - Aplicar só no módulo do app também foi descartado: ele roda depois do CSS pintar, e o app piscaria.
  - Se o arquivo falhar, o `main.tsx` aplica o mesmo tema antes do primeiro render. `src/theme-boot.test.ts` testa o script.
- **O extrato (cupom) continua claro** em qualquer tema: ele usa cores fixas.
- **Testes:**
  - Vitest: `lib/theme.test.tsx` e `theme-boot.test.ts`.
  - E2E: `e2e/theme.a11y.spec.ts` (Escuro → recarregar continua escuro, tema no `<html>` antes do app montar, sem violação de CSP, axe com cada tema forçado e o celular no oposto).
  - Capturas: `npx playwright test --project=screenshots-tema` → `docs/design/tema/`.
