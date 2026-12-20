# Decisões do dono + Contrato técnico — Parte 2 (listas)

> Cópia durável da nota do Canvas "Decisões do dono — Parte 2 (listas)" (copiada em 19/12/2026, com os adendos do líder).
> A nota original "Plano da estrutura" se perdeu. Esta nota é a fonte da Parte 2. Mudanças de contrato só passam pelo líder (Maestro).
> Em 19/12/2026 o dono delegou: "faça tudo na sua sugestão… me pergunte apenas coisas muito importantes".
> O contrato detalhado da RPC, como foi implementado, está em [`docs/api.md`](api.md#listas-parte-2); a segurança, em [`docs/security.md`](security.md#5-listas-parte-2).

## Decisões do dono
- **P1, escopo (A):**
  - listas e sublistas
  - itens com quantidade, unidade e preço
  - marcar o que já pegou
  - total automático
  - limite de gasto
  - lixeira
  - "Finalizar compra" → histórico
  - o admin não vê listas

  Partes 3 (mercados, último preço e comparação), 4 (link compartilhado) e 5 (voz) **ficam fora**.
- **P2, unidades (A):** lista fixa `un, kg, g, L, ml, pacote, caixa, duzia, bandeja`. Quantidade decimal (até 3 casas) só em kg/g/L/ml; nas demais, só inteiros.
- **P3, sublistas (A):** só 1 nível (lista → sublistas → itens). O item pode ficar sem sublista.
- **P4, limite (A):** opcional, por lista (inclui as sublistas), editável. Barra: verde < 80%, amarelo 80–99%, vermelho ≥ 100%. Sem limite, sem barra.
- **P5, lixeira/finalizar (sugestão do líder, delegada):**
  - Lixeira de 30 dias para itens, sublistas e listas. Depois disso, uma rotina diária apaga de vez.
  - "Finalizar compra" grava um retrato imutável no histórico (data, nome da lista, itens marcados com qtd/unid/preço, total, limite).
  - Depois, a pessoa escolhe: **reaproveitar** (itens voltam desmarcados e sem preço; sublistas e itens ficam) ou **encerrar** (a lista é apagada de vez, sem lixeira, porque o retrato fica no histórico).
  - Compras do histórico podem ser apagadas pelo usuário.
- **P6, sem internet (sugestão do líder):**
  - Listas, sublistas e itens ficam em cache no aparelho.
  - Criar, editar, marcar, apagar e restaurar funcionam offline e entram numa fila que é enviada quando a conexão volta.
  - Finalizar exige internet (o botão avisa).
  - Conflito: a última alteração que chega ao servidor vence, campo a campo.
  - Ao sair da conta, o cache e a fila são apagados (só depois de avisar se houver alterações não enviadas).
- **Total do carrinho** = soma de (qtd × preço) dos itens **marcados** que têm preço. **Estimativa** = mesma soma para todos os itens com preço. A barra do limite usa o total do carrinho.

## Modelo de dados (migration 0010+)
Todos os ids são uuid **gerados no cliente**, para permitir criação offline. Dinheiro é sempre inteiro em **centavos**. `owner_id uuid not null references profiles(id) on delete cascade` em todas as tabelas. Todas têm `created_at` e `updated_at` (trigger).
- `shopping_lists`: id, owner_id, name (1–60, trim), limit_cents int null (0–999 999 999), position int, deleted_at timestamptz null.
- `list_sections`: id, owner_id, list_id → shopping_lists on delete cascade, name (1–60), position, deleted_at.
- `list_items`: id, owner_id, list_id → shopping_lists cascade, section_id → list_sections **on delete set null**, name (1–80), quantity numeric(10,3) > 0 e ≤ 9999, unit (enum/check da lista P2; inteiro quando a unidade não for de peso/volume), price_cents int null (0–99 999 999, preço **por unidade**), checked bool default false, position, deleted_at.
- `purchases`: id, owner_id, list_name, finished_at, total_cents, limit_cents null, items jsonb (retrato: name, section, quantity, unit, price_cents, line_cents). Imutável: sem UPDATE.
- Valor da linha = round(quantity × price_cents), arredondamento meio-para-cima, em centavos. Banco e front calculam igual; o teste confere casos como 0,333 kg × 1299.
- Tetos por usuário: 50 listas não apagadas, 30 sublistas por lista, 300 itens por lista (contando os que estão na lixeira), 500 compras no histórico (a mais antiga sai quando passar disso). **Desde a 0013 (QA-19):** também 100 listas e 5000 itens por conta, somando a lixeira.

## Segurança (obrigatório)
- RLS ligado e padrão negar. Políticas: `owner_id = auth.uid() and is_active_user()`. **Nenhuma** política usa `is_admin()`: o admin não lê nem escreve listas. Testar explicitamente que o admin ativo recebe 0 linhas.
- **Escrita:** o cliente nunca faz INSERT/UPDATE/DELETE direto. Só existe uma RPC, `apply_list_ops(ops jsonb)`, `SECURITY INVOKER` (roda com o RLS do usuário), `search_path` vazio, EXECUTE só para `authenticated`. `authenticated` recebe SELECT nas 4 tabelas, mais os grants mínimos que a RPC invoker precisar, sempre filtrados por RLS. Se o especialista preferir SECURITY DEFINER com `auth.uid()` checado em cada op, deve justificar em `docs/security.md`; o padrão é invoker.
- O trigger-guarda impede mudar `owner_id` e impede que `list_id`/`section_id` apontem para lista de outro dono (ou que a sublista seja de outra lista).
- Retenção: a rotina diária (pg_cron, como as da 0005/0006) apaga de vez o que está em `deleted_at < now() - 30 days`.
- Conta: `account.export` inclui listas, sublistas, itens (inclusive os da lixeira) e compras. `account.delete` e `admin.delete_user` apagam tudo (o cascade cobre). Testar.

## Contrato da RPC `apply_list_ops`
Entrada: `{ "ops": [ … ] }`, de 1 a 200 ops, aplicadas **em ordem numa única transação**. Cada op tem `op` e os campos abaixo. Todas são **idempotentes**: criar um id que já existe com o mesmo dono = nada; apagar algo já apagado = nada.
- `list.create {id, name, limitCents?, position?}` · `list.update {id, name?, limitCents? (null limpa), position?}` · `list.delete {id}` (lixeira) · `list.restore {id}`
- `section.create {id, listId, name, position?}` · `section.update {id, name?, position?}` · `section.delete {id}` · `section.restore {id}`
- `item.create {id, listId, sectionId?, name, quantity, unit, priceCents?, position?}` · `item.update {id, sectionId?, name?, quantity?, unit?, priceCents?, checked?, position?}` · `item.delete {id}` · `item.restore {id}` (se a sublista estiver na lixeira, o item volta sem sublista)
- `list.finalize {id, purchaseId, reuse: boolean}`: precisa de pelo menos 1 item marcado; grava `purchases`. Com `reuse`: desmarca e zera os preços. Sem `reuse`: apaga a lista de vez.
- `purchase.delete {id}`
- `trash.empty {}`: apaga de vez tudo o que estiver na lixeira do usuário.

Saída: `{ "ok": true, "applied": n }` ou o erro `{ "ok": false, "error": { "code", "message", "opIndex" } }`. Em caso de erro, nada da transação é aplicado. Códigos: `invalid_input`, `forbidden`, `not_found`, `limit_reached`, `nothing_checked` (e, desde a 0013, `rate_limited`; desde a 0014, `batch_too_large`). Mensagens em pt-BR, seguras para exibir.
- **Adendo (líder, 19/12):**
  - A RPC SEMPRE devolve jsonb com HTTP 200; o erro de op é capturado com BEGIN/EXCEPTION e desfaz o lote; nunca RAISE para o cliente; exceção inesperada vira `internal`, sem detalhes.
  - Leituras em snake_case; `quantity` pode chegar como number ou string; `purchases.items` traz `name, section, quantity, unit, price_cents, line_cents`.
  - `limitCents: null` limpa o limite; `item.update.sectionId: null` tira o item da sublista.
  - Fila do front: com ok:false, descarta só a op do `opIndex` (com aviso) e reenvia as outras.
- **Adendo 2 (lixeira):**
  - `section.delete` marca a sublista e os itens vivos com o MESMO deleted_at; `section.restore` devolve a sublista e os itens com esse deleted_at (os apagados antes ficam na lixeira).
  - `item.restore` com a sublista na lixeira → item sem sublista.
  - `list.delete` não marca os filhos; com a lista na lixeira, toda op de section/item dela (inclusive restore) → `not_found`.
  - Tetos: 50 listas (só as não apagadas; `list.restore` acima disso → `limit_reached`); 30 sublistas e 300 itens por lista contam também a lixeira.
- **Adendo 3 (correções de QA, 0013 — docs/reviews/p2.md):**
  - QA-18: orçamento de **3000 linhas por lote** (soma do ROW_COUNT de cada INSERT/UPDATE/DELETE da RPC). Passou → `batch_too_large` (código próprio desde a 0014; na 0013 era `limit_reached`) "Alterações demais de uma vez. Tente de novo em partes.", com o `opIndex` da op que estourou, desfazendo o lote. O front divide o lote no `opIndex` e reenvia, sem descartar; `limit_reached` fica só para os tetos. `trash.empty` não entra na soma (aprovado pelo líder: é limitado pelos tetos e é o que o QA-19 manda fazer).
  - QA-18: no máximo **60 lotes por minuto por conta** → `{ok:false, error:{code:'rate_limited', message:'Muitas alterações seguidas. Aguarde um minuto.', opIndex:null}}`, sem aplicar nada. Ponte `app_private.list_ops_rate_hit()` (SECURITY DEFINER, sem parâmetros, fora do PostgREST) sobre o `rate_limit_hit` da 0007.
  - QA-19: teto por conta somando a lixeira: **100 listas** (também no `list.restore`) e **5000 itens**. Mensagens: "Você chegou a 100 listas, contando a lixeira. Esvazie a lixeira para criar mais." e "Você chegou a 5000 itens, contando a lixeira. Esvazie a lixeira para adicionar mais." Os tetos anteriores continuam.
  - QA-21: `alter default privileges for role postgres revoke execute on functions from public` (global).
- Leitura pelo front: `select` direto nas 4 tabelas, com RLS.
- Fila offline: se um lote falhar, o front tenta de novo, sem repetir efeitos (as ops são idempotentes). A op inválida (erro diferente de rede) é descartada e o usuário recebe um aviso.

## Front (Parte 2)
- Tela inicial: troca o "Suas listas chegam em breve" pelas **Minhas listas**: criar, renomear, apagar e limite.
- Tela da lista: sublistas recolhíveis; itens com caixa grande para marcar (≥ 48px); qtd/unid/preço; total do carrinho fixo no rodapé com barra de limite e estimativa; adicionar item rápido no topo.
- Lixeira (restaurar / esvaziar), Histórico de compras (lista + detalhe, apagar) e Finalizar compra (confirmação + escolha reaproveitar/encerrar).
- Indicador "Sem internet — X alterações aguardando envio".
- Modo simulado (`api-mock`/`mock-store`) implementa a mesma RPC e as mesmas regras, com dados de exemplo para a conta `ana`. Valores em R$ no formato pt-BR.
- A11y AA, mobile-first, uma mão, modo escuro; mesmo design system da Parte 1.

## Definição de pronto
- Testes automáticos passando (comando e saída no card), lint limpo, `npm audit` sem high, docs atualizados (`docs/api.md`, `docs/security.md`, `docs/frontend.md`), card concluído com task done.
- Legal: a Política ganha a linha "Lixeira: apagada de vez 30 dias depois" e "Histórico de compras: enquanto a conta existir; você pode apagar". O `qa/tests/legal-consistency` confere a frase contra o SQL. Se a mudança só esclarece, o líder decide a versão.
