# Decisões + Contrato técnico — Parte 3 (mercados, último preço e comparação)

> Plano do líder (Maestro), 20/12/2026. Em 19/12 o dono delegou as decisões ("faça tudo na sua sugestão…
> me pergunte apenas coisas muito importantes") e, em 20/12, confirmou: "não precisa me perguntar, é só iniciar".
> A Parte 3 segue os padrões da Parte 2 ([`plano-parte-2.md`](plano-parte-2.md), [`api.md`](api.md#listas-parte-2),
> [`security.md`](security.md#5-listas-parte-2)). Mudanças de contrato só passam pelo líder.
> Os textos legais (Termos e Política) já citam mercados, último preço pago e comparação feitos **só com o histórico
> da própria pessoa, sem inteligência artificial externa**. Esta parte não pode sair desse limite.

## Decisões (do líder, delegadas)
- **D1, mercados:**
  - Cada pessoa cadastra os **próprios** mercados: nome de 1 a 40 caracteres e observação opcional de até 80 (ex.: bairro).
  - No máximo 30 mercados por conta.
  - Apagar um mercado é definitivo, sem lixeira. Listas que o usavam ficam sem mercado. As compras do histórico guardam o nome do mercado no retrato.
  - Não há mercados globais nem dados de outras pessoas.
- **D2, mercado da lista:**
  - Cada lista pode ter um mercado ("Onde vou comprar"), opcional e editável.
  - Na hora de **Finalizar**, o app confirma o mercado; dá para trocar ou deixar sem.
- **D3, histórico de preços:**
  - Ao finalizar, cada item **marcado com preço** vira um "preço pago": nome, unidade, preço, quantidade, mercado e data.
  - Os preços pagos nascem e morrem com a compra do histórico: apagar a compra apaga os preços dela. O teto de 500 compras já limita o volume.
  - O preço do item na lista **não** é preenchido sozinho. O cliente vê o último preço e toca em **"Usar"**, para não confundir o total do carrinho com um chute.
- **D4, "último preço":**
  - No editor do item (e, discreto, na linha do item) aparece "Último: R$ 8,99 / kg · Mercado X · 12/12".
  - Prioridade: o último preço **no mercado da lista**; se não houver, o último em qualquer mercado (com o nome do mercado).
- **D5, estimativa:**
  - A estimativa da lista passa a usar o preço do item ou, sem ele, o último preço conhecido. Aparece o aviso "inclui N preços do histórico".
  - O **total do carrinho** continua só com os preços digitados dos itens marcados.
- **D6, comparar mercados:**
  - Tela "Comparar mercados" da lista. Para cada mercado com algum preço conhecido, mostra a soma de quantidade × último preço naquele mercado e a cobertura ("12 de 15 itens").
  - Ordem: maior cobertura primeiro, depois menor total. O mais barato só ganha o destaque "Mais barato" entre os de cobertura completa; se nenhum tiver, o aviso é "faltam preços".
  - Abaixo, por item, mostra o mercado mais barato.
  - É só referência ("confira no caixa"), como dizem os Termos.
- **D7, sugestões ao digitar:**
  - Ao adicionar um item, o app sugere até 8 nomes já comprados que começam com o texto digitado, na ordem dos mais frequentes e recentes.
  - Escolher uma sugestão preenche o nome e a última unidade usada. A quantidade fica como estiver.
  - Precisa de internet; sem internet, a lista de sugestões simplesmente não aparece.
- **D8, unidades na comparação:**
  - O preço é comparado por unidade-base: kg e g viram R$/kg, L e ml viram R$/L. As outras unidades só se comparam com a mesma unidade.
  - Itens de unidades incompatíveis não se comparam e contam como "sem preço" naquele mercado.
- **D9, nome igual:**
  - Dois itens são "o mesmo produto" quando têm a mesma **chave**: minúsculas, sem acento, sem espaços extras e sem pontuação nas pontas.
  - O banco e o front usam a **mesma** tabela de acentos, com vetores de teste em comum.
  - Exemplos: "Café  Pilão" = "cafe pilão" = "CAFÉ PILÃO".

## Modelo de dados (migration 0015+)
Os ids são uuid gerados no cliente, o dinheiro é sempre em centavos, e todas as tabelas têm `owner_id … on delete cascade`, `created_at`, `updated_at` e RLS `owner_id = auth.uid() and is_active_user()`. **Nenhuma** política usa `is_admin()`.
- `markets`: id, owner_id, name (1–40, trim, sem controle), note (null ou 1–80), position int.
- `shopping_lists.market_id uuid null → markets on delete set null`. O guard garante que o mercado é do mesmo dono.
- `purchases.market_id uuid null → markets on delete set null` e `purchases.market_name text null` (retrato, imutável como o resto da compra).
- `price_points` (só leitura para o cliente; quem escreve é o `list.finalize` dentro da RPC):
  - colunas: id uuid default gen_random_uuid(), owner_id, purchase_id → purchases **on delete cascade**, market_id null → markets on delete set null, market_name text null, name text (como foi comprado), name_key text, unit, base_unit (`kg`/`L`/a própria unidade), quantity numeric(10,3), unit_price_cents int (preço por unidade **base**: g×1000→kg, ml×1000→L, arredondado meio-para-cima), bought_at timestamptz;
  - índices: (owner_id, name_key, base_unit, bought_at desc) e (owner_id, market_id, name_key).
- `app_private.item_key(text)`: `lower` + `translate` com a tabela fixa de acentos do português (áàâãä éèêë íìîï óòôõö úùûü ç ñ, maiúsculas incluídas) + colapso de espaços + `btrim` de espaço/pontuação. É `immutable` e não usa a extensão `unaccent`, para funcionar igual no PGlite. O front espelha em `itemKey()`, com os mesmos vetores de teste.

## Escrita: ops novas na mesma RPC `apply_list_ops`
- `market.create {id, name, note?, position?}` · `market.update {id, name?, note? (null limpa), position?}` · `market.delete {id}` (definitivo).
- `list.create`/`list.update` aceitam `marketId?` (null limpa). Mercado inexistente ou de outro dono → `not_found`.
- `list.finalize {id, purchaseId, reuse, marketId?}`: com `marketId` ausente, usa o da lista; com null, fica sem mercado. Grava `purchases.market_id/market_name` e um `price_points` por item marcado com `price_cents`. A idempotência por `purchaseId` continua: refinalizar não duplica preços.
- Teto: 30 mercados (`limit_reached`). As linhas de price_points entram no orçamento de 3000 linhas por lote.
- O `list_guard` (ou um guard equivalente) recusa INSERT/UPDATE/DELETE direto em `markets` e `price_points` fora da RPC. Em `price_points` não há UPDATE nem pela RPC.

## Leitura: RPCs novas, SECURITY INVOKER, `search_path=''`, só `authenticated`
- `price_summary(keys text[])`: no máximo 300 chaves; chave inválida é ignorada. Devolve, por `name_key` + `base_unit`:
  - o **último preço geral**: `unit_price_cents`, `market_id`, `market_name`, `bought_at`, `unit`;
  - o **último preço por mercado**: array de `{market_id, market_name, unit_price_cents, bought_at}`.
  - Tudo só do próprio dono, pela RLS.
- `item_suggestions(prefix text)`: prefixo de 1 a 40 caracteres, normalizado com `item_key`. Devolve até 8 `{name, unit, times, last_bought_at}` ordenados por vezes comprado desc e depois recência. `name` é a grafia mais recente.
- Ambas ficam limitadas pelo `statement_timeout` do papel e pelos índices acima. Teste de desempenho com 150 mil price_points: < 200 ms no PGlite como referência.

## Conta e retenção
- `account.export` inclui `markets` e `price_points` (formato 1, só campos novos).
- `account.delete`/`admin.delete_user` apagam tudo por cascade (testar).
- Política de Privacidade: os textos já cobrem isso. Se algo mudar, o líder avisa e o dono decide.

## Front (Parte 3)
- **Menu:** "Meus mercados" (criar, renomear, observação, apagar com confirmação).
- **Ajustes da lista:** escolher o mercado (select + "Novo mercado").
- **Finalizar:** confirmar ou trocar o mercado.
- **Editor do item:** "Último preço", com o botão "Usar". A linha do item mostra o último preço em texto pequeno, quando não houver preço digitado.
- **"Adicionar item":** sugestões (combobox acessível, padrão ARIA 1.2).
- **Tela da lista:** botão "Comparar mercados" → tela nova `/listas/:id/comparar`.
- **Sem internet:**
  - ops de mercado entram na fila como as outras;
  - o resumo de preços fica em cache por lista e é atualizado ao abrir com internet;
  - comparação e último preço usam o cache e avisam "preços de <data>";
  - as sugestões somem.
- O **mock** implementa as mesmas regras (ops, RPCs, item_key).
- Padrão AA, mobile-first, uma mão, modo escuro, o mesmo design system.

## Ordem
1. **Banco** (Dev Banco): 0015 + testes em `supabase/tests`, `docs/api.md` e `docs/security.md` §6.
2. **App** (Dev App): começa assim que o banco estiver integrado, mais o ajuste de quantidade no "Adicionar item".
3. **QA Segurança**: revisão adversarial da Parte 3 (isolamento, injeção pela chave, abuso das RPCs de leitura, vazamento de mercado/preço entre contas, mock ≡ banco).
4. Correções, re-verificação e versão 0.8.0 (Parte 3 concluída).
