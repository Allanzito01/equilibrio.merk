-- =============================================================================
-- 0020 · Itens "em falta" ("Não tem no mercado")
--
-- Pedido do dono: na lista, arrastar o item para a esquerda mostra a lixeira e
-- "Não tem no mercado". Decisões do líder:
--  - Em falta é um ESTADO do item (list_items.unavailable): continua na lista, não
--    é pego, não entra no total e pode ser desmarcado.
--  - Em falta e pego se excluem: marcar em falta desmarca o pego; marcar pego
--    (item.update checked=true) limpa o em falta. A CHECK
--    list_items_unavailable_check garante isso em qualquer caminho.
--  - Op nova item.set_unavailable {id, value} na apply_list_ops (dono) e na
--    apply_shared_ops (comprador do link, com as marcas do D6). Mesmos list_guard,
--    tetos, orçamento e limite de lotes.
--  - list.finalize: o retrato da compra (purchases.items) traz também os itens em
--    falta, com "unavailable": true e sem preço (price_cents/line_cents null). O
--    total, o "nothing_checked" e os price_points só contam os pegos. Os itens
--    pegos levam "unavailable": false; compras antigas não têm o campo (= false).
--  - Reaproveitar (finalize reuse=true): o em falta é zerado junto com o pego e o
--    preço.
--  - share.read e account.export trazem items[].unavailable.
--
-- As funções abaixo são as da 0017 (apply_list_ops, apply_shared_ops, share_read)
-- e da 0019 (export_lists), copiadas por script; só os trechos marcados "0020"
-- mudaram. Grants iguais aos de antes (revogados de PUBLIC explicitamente).
-- Contrato: docs/api.md ("Item em falta").
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Coluna e invariante
-- ---------------------------------------------------------------------------
alter table public.list_items
  add column unavailable boolean not null default false,
  add constraint list_items_unavailable_check check (not (checked and unavailable));

comment on column public.list_items.unavailable is
  '0020: "Não tem no mercado". Fica na lista, não é pego (CHECK) e não entra no total; zera ao reaproveitar.';

-- ---------------------------------------------------------------------------
-- 2. Dono: apply_list_ops (item.set_unavailable, item.update, list.finalize)
-- ---------------------------------------------------------------------------
create or replace function public.apply_list_ops(ops jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c_msg_pos constant text := 'Posição inválida.';
  c_msg_limit constant text := 'O limite precisa estar entre R$ 0,00 e R$ 9.999.999,99.';
  c_msg_price constant text := 'O preço precisa estar entre R$ 0,00 e R$ 999.999,99.';
  c_max_pos constant bigint := 2147483647;
  c_min_pos constant bigint := -2147483648;
  -- QA-18: orçamento de linhas por lote (soma dos ROW_COUNT de INSERT/UPDATE/DELETE).
  -- Estourou => batch_too_large (0014), não limit_reached: a op é válida e deve ir em outro lote.
  c_budget constant integer := 3000;
  -- QA-19: tetos por conta, somando a lixeira.
  c_max_lists_total constant integer := 100;
  c_max_items_total constant integer := 5000;
  -- Parte 3 (D1): até 30 mercados por conta (sem lixeira).
  c_max_markets constant integer := 30;

  v_uid uuid := auth.uid();
  v_n integer;
  v_idx integer;
  v_op jsonb;
  v_kind text;

  v_id uuid;
  v_list uuid;
  v_section uuid;
  v_name text;
  v_count integer;
  v_pos integer;
  v_ts timestamptz;
  v_deleted timestamptz;
  v_list_deleted timestamptz;
  v_section_deleted timestamptz;
  v_found boolean;
  v_reuse boolean;
  v_purchase uuid;
  v_items jsonb;
  v_total bigint;
  v_lim integer;
  v_rows integer;
  v_spent integer := 0;
  v_items_total integer;
  v_market uuid;
  v_market_name text;
  v_note text;
  v_share_code text;
  v_flag boolean;

  v_state text;
  v_message text;
  v_constraint text;
begin
  if v_uid is null or not public.is_active_user() then
    return app_private.lo_error('forbidden', 'Sua conta não pode alterar listas agora.', null);
  end if;

  -- QA-18: no máximo 60 lotes por minuto por conta. A chamada conta mesmo se o
  -- lote for recusado depois (fica gravada: está fora do bloco que desfaz o lote).
  if not app_private.list_ops_rate_hit() then
    return app_private.lo_error('rate_limited', 'Muitas alterações seguidas. Aguarde um minuto.', null);
  end if;

  if ops is null or jsonb_typeof(ops) <> 'array' then
    return app_private.lo_error('invalid_input', 'Envie as alterações em uma lista "ops".', null);
  end if;
  v_n := jsonb_array_length(ops);
  if v_n < 1 or v_n > 200 then
    return app_private.lo_error('invalid_input', 'Envie de 1 a 200 alterações por vez.', null);
  end if;

  begin
    -- Libera a escrita para o trigger list_guard só dentro desta transação.
    perform pg_catalog.set_config('equilibrio.list_ops', 'on', true);
    -- Um lote por usuário de cada vez.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('equilibrio.lists:' || v_uid::text, 0));

    for i in 0 .. v_n - 1 loop
      v_idx := i;
      v_op := ops -> i;
      if jsonb_typeof(v_op) is distinct from 'object' or jsonb_typeof(v_op -> 'op') is distinct from 'string' then
        perform app_private.lo_raise('invalid_input', 'Alteração inválida.');
      end if;
      v_kind := v_op ->> 'op';

      case v_kind

      -- ===================================================== listas
      when 'list.create' then
        perform app_private.lo_check_keys(v_op, array['id', 'name', 'limitCents', 'position', 'marketId']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_name := app_private.lo_name(v_op, 'name', 60);
        v_lim := app_private.lo_int(v_op, 'limitCents', 0, 999999999, c_msg_limit);
        v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
        v_market := case when app_private.lo_has(v_op, 'marketId') then app_private.lo_uuid(v_op, 'marketId') end;
        if not exists (select 1 from public.shopping_lists l where l.id = v_id) then
          -- Mercado inexistente ou de outro dono (invisível pelo RLS) => not_found.
          if v_market is not null and not exists (select 1 from public.markets m where m.id = v_market) then
            perform app_private.lo_raise('not_found', 'Mercado não encontrado.');
          end if;
          select count(*) into v_count from public.shopping_lists l
           where l.owner_id = v_uid and l.deleted_at is null;
          if v_count >= 50 then
            perform app_private.lo_raise('limit_reached', 'Você chegou ao limite de 50 listas.');
          end if;
          select count(*) into v_count from public.shopping_lists l where l.owner_id = v_uid;
          if v_count >= c_max_lists_total then
            perform app_private.lo_raise('limit_reached', 'Você chegou a 100 listas, contando a lixeira. Esvazie a lixeira para criar mais.');
          end if;
          if v_pos is null then
            select least(coalesce(max(l.position)::bigint + 1, 0), c_max_pos)::integer into v_pos
              from public.shopping_lists l where l.owner_id = v_uid;
          end if;
          insert into public.shopping_lists (id, owner_id, name, limit_cents, position, market_id)
          values (v_id, v_uid, v_name, v_lim, v_pos, v_market);
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;

      when 'list.update' then
        perform app_private.lo_check_keys(v_op, array['id', 'name', 'limitCents', 'position', 'marketId']);
        v_id := app_private.lo_uuid(v_op, 'id');
        if v_op ? 'name' then v_name := app_private.lo_name(v_op, 'name', 60); end if;
        if v_op ? 'limitCents' then v_lim := app_private.lo_int(v_op, 'limitCents', 0, 999999999, c_msg_limit); end if;
        if v_op ? 'position' then
          v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
          if v_pos is null then perform app_private.lo_raise('invalid_input', c_msg_pos); end if;
        end if;
        -- marketId: null limpa; mercado inexistente ou de outro dono => not_found.
        v_market := null;
        if app_private.lo_has(v_op, 'marketId') then
          v_market := app_private.lo_uuid(v_op, 'marketId');
          if not exists (select 1 from public.markets m where m.id = v_market) then
            perform app_private.lo_raise('not_found', 'Mercado não encontrado.');
          end if;
        end if;
        update public.shopping_lists l
           set name = case when v_op ? 'name' then v_name else l.name end,
               limit_cents = case when v_op ? 'limitCents' then v_lim else l.limit_cents end,
               position = case when v_op ? 'position' then v_pos else l.position end,
               market_id = case when v_op ? 'marketId' then v_market else l.market_id end
         where l.id = v_id;
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;
        if not found then
          perform app_private.lo_raise('not_found', 'Lista não encontrada.');
        end if;

      when 'list.delete' then
        perform app_private.lo_check_keys(v_op, array['id']);
        v_id := app_private.lo_uuid(v_op, 'id');
        update public.shopping_lists l set deleted_at = clock_timestamp()
         where l.id = v_id and l.deleted_at is null;
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;
        -- Parte 4: a lista na lixeira cancela o link compartilhado ativo.
        if v_rows > 0 then
          v_spent := v_spent + app_private.share_close(v_id, false);
        end if;

      when 'list.restore' then
        perform app_private.lo_check_keys(v_op, array['id']);
        v_id := app_private.lo_uuid(v_op, 'id');
        select l.deleted_at, true into v_deleted, v_found from public.shopping_lists l where l.id = v_id;
        if v_found is null then
          perform app_private.lo_raise('not_found', 'Lista não encontrada.');
        end if;
        if v_deleted is not null then
          select count(*) into v_count from public.shopping_lists l
           where l.owner_id = v_uid and l.deleted_at is null;
          if v_count >= 50 then
            perform app_private.lo_raise('limit_reached', 'Você chegou ao limite de 50 listas. Apague uma lista para restaurar esta.');
          end if;
          -- Restaurar não cria linha, mas uma conta que já passou de 100 (dados
          -- anteriores à 0013) não traz mais listas da lixeira.
          select count(*) into v_count from public.shopping_lists l where l.owner_id = v_uid;
          if v_count > c_max_lists_total then
            perform app_private.lo_raise('limit_reached', 'Você chegou a 100 listas, contando a lixeira. Esvazie a lixeira para criar mais.');
          end if;
          update public.shopping_lists l set deleted_at = null where l.id = v_id;
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;
        v_found := null;

      -- ===================================================== sublistas
      when 'section.create' then
        perform app_private.lo_check_keys(v_op, array['id', 'listId', 'name', 'position']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_list := app_private.lo_uuid(v_op, 'listId');
        v_name := app_private.lo_name(v_op, 'name', 60);
        v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
        if not exists (select 1 from public.list_sections s where s.id = v_id) then
          if not exists (select 1 from public.shopping_lists l where l.id = v_list and l.deleted_at is null) then
            perform app_private.lo_raise('not_found', 'Lista não encontrada.');
          end if;
          -- 30 por lista, contando as da lixeira.
          select count(*) into v_count from public.list_sections s where s.list_id = v_list;
          if v_count >= 30 then
            perform app_private.lo_raise('limit_reached', 'Esta lista chegou ao limite de 30 sublistas (contando a lixeira).');
          end if;
          if v_pos is null then
            select least(coalesce(max(s.position)::bigint + 1, 0), c_max_pos)::integer into v_pos
              from public.list_sections s where s.list_id = v_list;
          end if;
          insert into public.list_sections (id, owner_id, list_id, name, position)
          values (v_id, v_uid, v_list, v_name, v_pos);
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;

      when 'section.update' then
        perform app_private.lo_check_keys(v_op, array['id', 'name', 'position']);
        v_id := app_private.lo_uuid(v_op, 'id');
        if v_op ? 'name' then v_name := app_private.lo_name(v_op, 'name', 60); end if;
        if v_op ? 'position' then
          v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
          if v_pos is null then perform app_private.lo_raise('invalid_input', c_msg_pos); end if;
        end if;
        update public.list_sections s
           set name = case when v_op ? 'name' then v_name else s.name end,
               position = case when v_op ? 'position' then v_pos else s.position end
          from public.shopping_lists l
         where s.id = v_id and l.id = s.list_id and l.deleted_at is null;
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;
        if not found then
          perform app_private.lo_raise('not_found', 'Sublista não encontrada.');
        end if;

      when 'section.delete' then
        perform app_private.lo_check_keys(v_op, array['id']);
        v_id := app_private.lo_uuid(v_op, 'id');
        select l.deleted_at, s.deleted_at, true into v_list_deleted, v_deleted, v_found
          from public.list_sections s join public.shopping_lists l on l.id = s.list_id
         where s.id = v_id;
        if v_found and v_list_deleted is not null then
          perform app_private.lo_raise('not_found', 'Sublista não encontrada. Restaure a lista primeiro.');
        end if;
        if v_found and v_deleted is null then
          -- A sublista e os itens dela que não estavam apagados: MESMO deleted_at.
          v_ts := clock_timestamp();
          update public.list_sections s set deleted_at = v_ts where s.id = v_id;
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
          update public.list_items i set deleted_at = v_ts
           where i.section_id = v_id and i.deleted_at is null;
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;
        v_found := null;

      when 'section.restore' then
        perform app_private.lo_check_keys(v_op, array['id']);
        v_id := app_private.lo_uuid(v_op, 'id');
        select l.deleted_at, s.deleted_at, true into v_list_deleted, v_deleted, v_found
          from public.list_sections s join public.shopping_lists l on l.id = s.list_id
         where s.id = v_id;
        if v_found is null or v_list_deleted is not null then
          perform app_private.lo_raise('not_found', 'Sublista não encontrada. Se a lista está na lixeira, restaure a lista primeiro.');
        end if;
        if v_deleted is not null then
          update public.list_sections s set deleted_at = null where s.id = v_id;
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
          -- Só os itens apagados JUNTO com a sublista; os apagados antes ficam na lixeira.
          update public.list_items i set deleted_at = null
           where i.section_id = v_id and i.deleted_at = v_deleted;
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;
        v_found := null;

      -- ===================================================== itens
      when 'item.create' then
        perform app_private.lo_check_keys(v_op, array['id', 'listId', 'sectionId', 'name', 'quantity', 'unit', 'priceCents', 'position']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_list := app_private.lo_uuid(v_op, 'listId');
        v_section := case when app_private.lo_has(v_op, 'sectionId') then app_private.lo_uuid(v_op, 'sectionId') end;
        v_name := app_private.lo_name(v_op, 'name', 80);
        v_lim := app_private.lo_int(v_op, 'priceCents', 0, 99999999, c_msg_price); -- preço
        v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
        if not exists (select 1 from public.list_items i where i.id = v_id) then
          if not exists (select 1 from public.shopping_lists l where l.id = v_list and l.deleted_at is null) then
            perform app_private.lo_raise('not_found', 'Lista não encontrada.');
          end if;
          if v_section is not null and not exists (
            select 1 from public.list_sections s
             where s.id = v_section and s.list_id = v_list and s.deleted_at is null
          ) then
            perform app_private.lo_raise('not_found', 'Sublista não encontrada.');
          end if;
          -- 300 por lista, contando os da lixeira.
          select count(*) into v_count from public.list_items i where i.list_id = v_list;
          if v_count >= 300 then
            perform app_private.lo_raise('limit_reached', 'Esta lista chegou ao limite de 300 itens (contando a lixeira).');
          end if;
          -- 5000 por conta, contando a lixeira. Contado uma vez por lote e mantido
          -- a cada inserção (o lock por usuário garante que só este lote mexe).
          if v_items_total is null then
            select count(*) into v_items_total from public.list_items i where i.owner_id = v_uid;
          end if;
          if v_items_total >= c_max_items_total then
            perform app_private.lo_raise('limit_reached', 'Você chegou a 5000 itens, contando a lixeira. Esvazie a lixeira para adicionar mais.');
          end if;
          if v_pos is null then
            select least(coalesce(max(i.position)::bigint + 1, 0), c_max_pos)::integer into v_pos
              from public.list_items i where i.list_id = v_list;
          end if;
          insert into public.list_items (id, owner_id, list_id, section_id, name, quantity, unit, price_cents, position)
          values (v_id, v_uid, v_list, v_section, v_name,
                  app_private.lo_quantity(v_op, 'quantity'), app_private.lo_unit(v_op, 'unit'), v_lim, v_pos);
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
          v_items_total := v_items_total + v_rows;
        end if;

      when 'item.update' then
        perform app_private.lo_check_keys(v_op, array['id', 'sectionId', 'name', 'quantity', 'unit', 'priceCents', 'checked', 'position']);
        v_id := app_private.lo_uuid(v_op, 'id');
        select i.list_id, true into v_list, v_found
          from public.list_items i join public.shopping_lists l on l.id = i.list_id
         where i.id = v_id and l.deleted_at is null;
        if v_found is null then
          perform app_private.lo_raise('not_found', 'Item não encontrado.');
        end if;
        v_found := null;
        if v_op ? 'name' then v_name := app_private.lo_name(v_op, 'name', 80); end if;
        if v_op ? 'priceCents' then v_lim := app_private.lo_int(v_op, 'priceCents', 0, 99999999, c_msg_price); end if;
        if v_op ? 'position' then
          v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
          if v_pos is null then perform app_private.lo_raise('invalid_input', c_msg_pos); end if;
        end if;
        v_section := null;
        if app_private.lo_has(v_op, 'sectionId') then
          v_section := app_private.lo_uuid(v_op, 'sectionId');
          if not exists (
            select 1 from public.list_sections s
             where s.id = v_section and s.list_id = v_list and s.deleted_at is null
          ) then
            perform app_private.lo_raise('not_found', 'Sublista não encontrada.');
          end if;
        end if;
        update public.list_items i
           set section_id = case when v_op ? 'sectionId' then v_section else i.section_id end,
               name = case when v_op ? 'name' then v_name else i.name end,
               quantity = case when v_op ? 'quantity' then app_private.lo_quantity(v_op, 'quantity') else i.quantity end,
               unit = case when v_op ? 'unit' then app_private.lo_unit(v_op, 'unit') else i.unit end,
               price_cents = case when v_op ? 'priceCents' then v_lim else i.price_cents end,
               checked = case when v_op ? 'checked' then app_private.lo_bool(v_op, 'checked', 'Valor de "marcado" inválido.') else i.checked end,
               -- 0020: marcar como pego limpa o "em falta".
               unavailable = case when v_op ? 'checked' and app_private.lo_bool(v_op, 'checked', 'Valor de "marcado" inválido.') then false else i.unavailable end,
               position = case when v_op ? 'position' then v_pos else i.position end
         where i.id = v_id;
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;

      -- 0020: "Não tem no mercado". value true => em falta (e desmarca o pego);
      -- false => volta a pendente. Idempotente: sem mudança, nada é gravado.
      when 'item.set_unavailable' then
        perform app_private.lo_check_keys(v_op, array['id', 'value']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_flag := app_private.lo_bool(v_op, 'value', 'Valor de "em falta" inválido (value true ou false).');
        if not exists (
          select 1 from public.list_items i join public.shopping_lists l on l.id = i.list_id
           where i.id = v_id and l.deleted_at is null
        ) then
          perform app_private.lo_raise('not_found', 'Item não encontrado.');
        end if;
        update public.list_items i
           set unavailable = v_flag,
               checked = case when v_flag then false else i.checked end
         where i.id = v_id and (i.unavailable is distinct from v_flag or (v_flag and i.checked));
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;

      when 'item.delete' then
        perform app_private.lo_check_keys(v_op, array['id']);
        v_id := app_private.lo_uuid(v_op, 'id');
        select l.deleted_at, i.deleted_at, true into v_list_deleted, v_deleted, v_found
          from public.list_items i join public.shopping_lists l on l.id = i.list_id
         where i.id = v_id;
        if v_found and v_list_deleted is not null then
          perform app_private.lo_raise('not_found', 'Item não encontrado. Restaure a lista primeiro.');
        end if;
        if v_found and v_deleted is null then
          update public.list_items i set deleted_at = clock_timestamp() where i.id = v_id;
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;
        v_found := null;

      when 'item.restore' then
        perform app_private.lo_check_keys(v_op, array['id']);
        v_id := app_private.lo_uuid(v_op, 'id');
        select l.deleted_at, i.deleted_at, s.deleted_at, true
          into v_list_deleted, v_deleted, v_section_deleted, v_found
          from public.list_items i
          join public.shopping_lists l on l.id = i.list_id
          left join public.list_sections s on s.id = i.section_id
         where i.id = v_id;
        if v_found is null or v_list_deleted is not null then
          perform app_private.lo_raise('not_found', 'Item não encontrado. Se a lista está na lixeira, restaure a lista primeiro.');
        end if;
        if v_deleted is not null then
          -- Sublista ainda na lixeira: o item volta sem sublista.
          update public.list_items i
             set deleted_at = null,
                 section_id = case when v_section_deleted is not null then null else i.section_id end
           where i.id = v_id;
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;
        v_found := null;

      -- ===================================================== finalizar / histórico
      when 'list.finalize' then
        perform app_private.lo_check_keys(v_op, array['id', 'purchaseId', 'reuse', 'marketId']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_purchase := app_private.lo_uuid(v_op, 'purchaseId');
        v_reuse := app_private.lo_bool(v_op, 'reuse', 'Escolha se a lista será reaproveitada (reuse true ou false).');
        v_market := case when app_private.lo_has(v_op, 'marketId') then app_private.lo_uuid(v_op, 'marketId') end;
        -- Idempotência: a compra já foi gravada => nada (nem preços de novo).
        if not exists (select 1 from public.purchases p where p.id = v_purchase) then
          select l.name, l.limit_cents,
                 case when v_op ? 'marketId' then v_market else l.market_id end
            into v_name, v_lim, v_market
            from public.shopping_lists l where l.id = v_id and l.deleted_at is null
            for update;
          if not found then
            perform app_private.lo_raise('not_found', 'Lista não encontrada.');
          end if;
          -- marketId ausente => o da lista; null => sem mercado. Retrato do nome.
          v_market_name := null;
          if v_market is not null then
            select m.name into v_market_name from public.markets m where m.id = v_market;
            if not found then
              perform app_private.lo_raise('not_found', 'Mercado não encontrado.');
            end if;
          end if;

          select coalesce(jsonb_agg(jsonb_build_object(
                   'name', x.name,
                   'section', x.section,
                   'quantity', x.quantity,
                   'unit', x.unit,
                   'price_cents', x.price_cents,
                   'line_cents', x.line_cents,
                   'unavailable', x.unavailable
                 ) order by x.sec_nulls, x.sec_pos, x.sec_id, x.position, x.created_at, x.id), '[]'::jsonb),
                 coalesce(sum(x.line_cents) filter (where not x.unavailable), 0),
                 count(*) filter (where not x.unavailable)
            into v_items, v_total, v_count
            from (
              -- 0020: item em falta entra sem preço (price_cents e line_cents null).
              select i.id, i.name, s.name as section, trim_scale(i.quantity) as quantity, i.unit,
                     case when i.unavailable then null else i.price_cents end as price_cents,
                     case when i.unavailable then null else app_private.line_cents(i.quantity, i.price_cents) end as line_cents,
                     i.unavailable,
                     (s.id is not null) as sec_nulls, s.position as sec_pos, s.id as sec_id,
                     i.position, i.created_at
                from public.list_items i
                left join public.list_sections s on s.id = i.section_id and s.deleted_at is null
               where i.list_id = v_id and i.deleted_at is null and (i.checked or i.unavailable)
            ) x;

          if v_count = 0 then
            perform app_private.lo_raise('nothing_checked', 'Marque pelo menos um item antes de finalizar a compra.');
          end if;

          insert into public.purchases (id, owner_id, list_name, finished_at, total_cents, limit_cents, items, market_id, market_name)
          values (v_purchase, v_uid, v_name, now(), v_total, v_lim, v_items, v_market, v_market_name);
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;

          -- Parte 3 (D3): um preço pago por item marcado COM preço, no preço por
          -- unidade-base. Item cujo nome não gera chave (só pontuação) fica de fora.
          -- (0016, QA-30: sem market_id; o mercado vem de purchases.market_id.)
          insert into public.price_points (owner_id, purchase_id, market_name, name, name_key,
                                           unit, base_unit, quantity, unit_price_cents, bought_at)
          select v_uid, v_purchase, v_market_name, i.name, app_private.item_key(i.name),
                 i.unit, app_private.base_unit(i.unit), i.quantity,
                 app_private.base_price_cents(i.unit, i.price_cents), now()
            from public.list_items i
           where i.list_id = v_id and i.deleted_at is null and i.checked
             and i.price_cents is not null and app_private.item_key(i.name) is not null;
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;

          -- Teto: 500 compras; as mais antigas saem (e os preços delas, por cascata:
          -- contam no orçamento).
          select count(*) into v_rows from public.price_points pp
           where pp.purchase_id in (
             select p2.id from public.purchases p2
              where p2.owner_id = v_uid
              order by p2.finished_at desc, p2.created_at desc, p2.id desc
              offset 500
           );
          v_spent := v_spent + v_rows;
          delete from public.purchases p
           where p.id in (
             select p2.id from public.purchases p2
              where p2.owner_id = v_uid
              order by p2.finished_at desc, p2.created_at desc, p2.id desc
              offset 500
           );
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;

          -- Parte 4 (D8): finalizar (reaproveitar ou encerrar) expira o link na hora.
          v_spent := v_spent + app_private.share_close(v_id, true);

          if v_reuse then
            -- Reaproveitar: itens (e sublistas) ficam, desmarcados, sem preço e sem "em falta" (0020).
            update public.list_items i set checked = false, price_cents = null, unavailable = false
             where i.list_id = v_id and (i.checked or i.price_cents is not null or i.unavailable);
            get diagnostics v_rows = row_count;
            v_spent := v_spent + v_rows;
          else
            -- Encerrar: a lista sai de vez (sem lixeira); o retrato fica no histórico.
            delete from public.shopping_lists l where l.id = v_id;
            get diagnostics v_rows = row_count;
            v_spent := v_spent + v_rows;
            v_items_total := null; -- os itens saíram por cascata: recontar se precisar
          end if;
        end if;

      when 'purchase.delete' then
        perform app_private.lo_check_keys(v_op, array['id']);
        v_id := app_private.lo_uuid(v_op, 'id');
        -- Os preços pagos da compra saem com ela (cascata) e contam no orçamento.
        select count(*) into v_rows from public.price_points pp where pp.purchase_id = v_id;
        v_spent := v_spent + v_rows;
        delete from public.purchases p where p.id = v_id;
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;

      -- ===================================================== mercados (Parte 3)
      when 'market.create' then
        perform app_private.lo_check_keys(v_op, array['id', 'name', 'note', 'position']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_name := app_private.lo_name(v_op, 'name', 40);
        v_note := app_private.lo_note(v_op, 'note', 80);
        v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
        if not exists (select 1 from public.markets m where m.id = v_id) then
          select count(*) into v_count from public.markets m where m.owner_id = v_uid;
          if v_count >= c_max_markets then
            perform app_private.lo_raise('limit_reached', 'Você chegou ao limite de 30 mercados.');
          end if;
          if v_pos is null then
            select least(coalesce(max(m.position)::bigint + 1, 0), c_max_pos)::integer into v_pos
              from public.markets m where m.owner_id = v_uid;
          end if;
          insert into public.markets (id, owner_id, name, note, position)
          values (v_id, v_uid, v_name, v_note, v_pos);
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;

      when 'market.update' then
        perform app_private.lo_check_keys(v_op, array['id', 'name', 'note', 'position']);
        v_id := app_private.lo_uuid(v_op, 'id');
        if v_op ? 'name' then v_name := app_private.lo_name(v_op, 'name', 40); end if;
        if v_op ? 'note' then v_note := app_private.lo_note(v_op, 'note', 80); end if;
        if v_op ? 'position' then
          v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
          if v_pos is null then perform app_private.lo_raise('invalid_input', c_msg_pos); end if;
        end if;
        update public.markets m
           set name = case when v_op ? 'name' then v_name else m.name end,
               note = case when v_op ? 'note' then v_note else m.note end,
               position = case when v_op ? 'position' then v_pos else m.position end
         where m.id = v_id;
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;
        if not found then
          perform app_private.lo_raise('not_found', 'Mercado não encontrado.');
        end if;

      when 'market.delete' then
        perform app_private.lo_check_keys(v_op, array['id']);
        v_id := app_private.lo_uuid(v_op, 'id');
        -- Definitivo (sem lixeira). Listas e compras que apontavam para ele ficam com
        -- market_id null pela FK (o market_name das compras e dos preços fica). Desde a
        -- 0016 (QA-30) os preços não têm market_id: a FK mexe em no máximo 100 listas
        -- + 500 compras, e essas linhas contam no orçamento.
        select (select count(*) from public.shopping_lists l where l.market_id = v_id)
             + (select count(*) from public.purchases p where p.market_id = v_id)
          into v_rows;
        v_spent := v_spent + v_rows;
        delete from public.markets m where m.id = v_id;
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;

      when 'trash.empty' then
        perform app_private.lo_check_keys(v_op, array[]::text[]);
        delete from public.list_items i where i.owner_id = v_uid and i.deleted_at is not null;
        delete from public.list_sections s where s.owner_id = v_uid and s.deleted_at is not null;
        delete from public.shopping_lists l where l.owner_id = v_uid and l.deleted_at is not null;
        -- Não entra no orçamento: é limitado pelos tetos da conta (no máximo
        -- 5000 itens + 3000 sublistas + 100 listas), repetir no mesmo lote não
        -- apaga mais nada, e é o caminho que o próprio teto manda usar
        -- ("Esvazie a lixeira"). Contar aqui poderia trancar a conta.
        v_items_total := null;

      -- ===================================================== link compartilhado (Parte 4)
      when 'share.create' then
        perform app_private.lo_check_keys(v_op, array['id', 'listId']);
        -- Não é idempotente (cada chamada gera um código novo) e não entra na fila
        -- offline: vai sozinha no lote, e o código volta só nesta resposta.
        if v_n <> 1 then
          perform app_private.lo_raise('invalid_input', 'Gere o link sozinho, sem outras alterações no mesmo envio.');
        end if;
        v_id := app_private.lo_uuid(v_op, 'id');
        v_list := app_private.lo_uuid(v_op, 'listId');
        if not exists (select 1 from public.shopping_lists l where l.id = v_list and l.deleted_at is null) then
          perform app_private.lo_raise('not_found', 'Lista não encontrada.');
        end if;
        if not app_private.share_create_rate_hit() then
          perform app_private.lo_raise('limit_reached', 'Você já gerou 20 links hoje. Tente de novo amanhã.');
        end if;
        -- D1: um link ativo por lista; gerar outro cancela o anterior.
        v_spent := v_spent + app_private.share_close(v_list, false);
        v_share_code := app_private.share_new_code();
        insert into public.share_links (id, owner_id, list_id, token_hash, expires_at)
        values (v_id, v_uid, v_list,
                pg_catalog.sha256(pg_catalog.convert_to(v_share_code, 'UTF8')),
                now() + interval '7 days');
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;

      when 'share.cancel' then
        perform app_private.lo_check_keys(v_op, array['listId']);
        v_list := app_private.lo_uuid(v_op, 'listId');
        -- Idempotente: sem link ativo (ou lista de outra conta) => nada.
        v_spent := v_spent + app_private.share_close(v_list, false);

      else
        perform app_private.lo_raise('invalid_input', 'Alteração desconhecida.');
      end case;

      if v_spent > c_budget then
        perform app_private.lo_raise('batch_too_large', 'Alterações demais de uma vez. Tente de novo em partes.');
      end if;
    end loop;

    perform pg_catalog.set_config('equilibrio.list_ops', 'off', true);
  exception when others then
    -- O bloco desfaz TODO o lote (inclusive o set_config acima).
    get stacked diagnostics v_state = returned_sqlstate,
                            v_message = message_text,
                            v_constraint = constraint_name;
    return case
      when v_state = 'EQ400' then app_private.lo_error('invalid_input', v_message, v_idx)
      when v_state = 'EQ403' then app_private.lo_error('forbidden', v_message, v_idx)
      when v_state = 'EQ404' then app_private.lo_error('not_found', v_message, v_idx)
      when v_state = 'EQ409' then app_private.lo_error('limit_reached', v_message, v_idx)
      when v_state = 'EQ422' then app_private.lo_error('nothing_checked', v_message, v_idx)
      when v_state = 'EQ413' then app_private.lo_error('batch_too_large', v_message, v_idx)
      when v_state = '23514' then app_private.lo_error('invalid_input',
        case v_constraint
          when 'list_items_unit_integer' then 'Nessa unidade a quantidade precisa ser um número inteiro.'
          when 'list_items_quantity_check' then 'A quantidade precisa ser maior que 0 e no máximo 9999, com até 3 casas decimais.'
          when 'list_items_price_check' then c_msg_price
          when 'list_items_unavailable_check' then 'Um item em falta não pode estar marcado como pego.'
          when 'shopping_lists_limit_check' then c_msg_limit
          else 'Dados inválidos.'
        end, v_idx)
      when v_state = '23505' then app_private.lo_error('forbidden', 'Este identificador já está em uso.', v_idx)
      when v_state = '23503' then app_private.lo_error('not_found', 'Lista, sublista ou mercado não encontrado.', v_idx)
      when v_state = '42501' then app_private.lo_error('forbidden', 'Sem permissão para esta alteração.', v_idx)
      when v_state like '22%' or v_state like '23%' then app_private.lo_error('invalid_input', 'Dados inválidos.', v_idx)
      -- Inesperado: sem detalhes internos.
      else app_private.lo_error('internal', 'Não foi possível salvar agora. Tente de novo.', v_idx)
    end;
  end;

  -- Parte 4: o código do link volta UMA vez, só nesta resposta (o banco guarda o hash).
  if v_share_code is not null then
    return jsonb_build_object('ok', true, 'applied', v_n, 'shareCode', v_share_code);
  end if;
  return jsonb_build_object('ok', true, 'applied', v_n);
end;
$$;

comment on function public.apply_list_ops(jsonb) is
  'Única escrita das listas, mercados e links do dono (Partes 2 a 4; item.set_unavailable desde a 0020). SECURITY INVOKER (RLS do usuário). 1–200 ops numa transação (share.create sozinha); até 3000 linhas por lote (batch_too_large) e 60 lotes/min por conta. Contrato: docs/api.md.';

revoke all on function public.apply_list_ops(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_list_ops(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Comprador do link: apply_shared_ops (item.set_unavailable) e share_read
-- ---------------------------------------------------------------------------
create or replace function app_private.apply_shared_ops(p_session_hash text, ops jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_msg_pos constant text := 'Posição inválida.';
  c_msg_price constant text := 'O preço precisa estar entre R$ 0,00 e R$ 999.999,99.';
  c_msg_forbidden constant text := 'Pelo link só dá para incluir itens, alterar itens e mandar itens para a lixeira.';
  c_max_pos constant bigint := 2147483647;
  c_min_pos constant bigint := -2147483648;
  c_budget constant integer := 3000;
  c_max_items_total constant integer := 5000;

  v_s record;
  v_n integer;
  v_idx integer;
  v_op jsonb;
  v_kind text;

  v_id uuid;
  v_list uuid;
  v_section uuid;
  v_name text;
  v_count integer;
  v_pos integer;
  v_price integer;
  v_deleted timestamptz;
  v_found boolean;
  v_rows integer;
  v_spent integer := 0;
  v_items_total integer;
  v_flag boolean;

  v_state text;
  v_message text;
  v_constraint text;
begin
  select * into v_s from app_private.share_session_lookup(p_session_hash);
  if v_s.session_id is null then
    return app_private.lo_error('share_expired', 'Este link não vale mais.', null);
  end if;

  -- 60 lotes por minuto por sessão (fica gravado mesmo se o lote for recusado).
  if not public.rate_limit_hit('share_ops', v_s.session_id::text, 60, 60) then
    return app_private.lo_error('rate_limited', 'Muitas alterações seguidas. Aguarde um minuto.', null);
  end if;

  if ops is null or jsonb_typeof(ops) <> 'array' then
    return app_private.lo_error('invalid_input', 'Envie as alterações em uma lista "ops".', null);
  end if;
  v_n := jsonb_array_length(ops);
  if v_n < 1 or v_n > 200 then
    return app_private.lo_error('invalid_input', 'Envie de 1 a 200 alterações por vez.', null);
  end if;

  begin
    perform pg_catalog.set_config('equilibrio.list_ops', 'on', true);
    perform pg_catalog.set_config('equilibrio.shared_ops', 'on', true);
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('equilibrio.lists:' || v_s.owner_id::text, 0));

    -- Depois do lock: o dono pode ter cancelado, finalizado ou apagado a lista.
    if not exists (select 1 from app_private.share_session_lookup(p_session_hash) x where x.session_id = v_s.session_id) then
      raise exception using errcode = 'EQ410', message = 'Este link não vale mais.';
    end if;

    for i in 0 .. v_n - 1 loop
      v_idx := i;
      v_op := ops -> i;
      if jsonb_typeof(v_op) is distinct from 'object' or jsonb_typeof(v_op -> 'op') is distinct from 'string' then
        perform app_private.lo_raise('invalid_input', 'Alteração inválida.');
      end if;
      v_kind := v_op ->> 'op';

      case v_kind

      when 'item.create' then
        perform app_private.lo_check_keys(v_op, array['id', 'listId', 'sectionId', 'name', 'quantity', 'unit', 'priceCents', 'position']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_list := app_private.lo_uuid(v_op, 'listId');
        v_section := case when app_private.lo_has(v_op, 'sectionId') then app_private.lo_uuid(v_op, 'sectionId') end;
        v_name := app_private.lo_name(v_op, 'name', 80);
        v_price := app_private.lo_int(v_op, 'priceCents', 0, 99999999, c_msg_price);
        v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
        -- Só na lista do link: outra lista (de quem for) responde igual a uma inexistente.
        if v_list is distinct from v_s.list_id then
          perform app_private.lo_raise('not_found', 'Lista não encontrada.');
        end if;
        select i.list_id into v_list from public.list_items i where i.id = v_id;
        if found then
          -- Reenvio da fila: o item já está nesta lista => nada. Em outra lista => recusa.
          if v_list is distinct from v_s.list_id then
            perform app_private.lo_raise('forbidden', 'Este identificador já está em uso.');
          end if;
        else
          if v_section is not null and not exists (
            select 1 from public.list_sections s
             where s.id = v_section and s.list_id = v_s.list_id and s.deleted_at is null
          ) then
            perform app_private.lo_raise('not_found', 'Sublista não encontrada.');
          end if;
          select count(*) into v_count from public.list_items i where i.list_id = v_s.list_id;
          if v_count >= 300 then
            perform app_private.lo_raise('limit_reached', 'Esta lista chegou ao limite de 300 itens (contando a lixeira).');
          end if;
          if v_items_total is null then
            select count(*) into v_items_total from public.list_items i where i.owner_id = v_s.owner_id;
          end if;
          if v_items_total >= c_max_items_total then
            perform app_private.lo_raise('limit_reached', 'Quem enviou a lista chegou ao limite de itens. Peça para essa pessoa esvaziar a lixeira.');
          end if;
          if v_pos is null then
            select least(coalesce(max(i.position)::bigint + 1, 0), c_max_pos)::integer into v_pos
              from public.list_items i where i.list_id = v_s.list_id;
          end if;
          insert into public.list_items (id, owner_id, list_id, section_id, name, quantity, unit, price_cents, position,
                                         shopper_session_id, shopper_nickname, shopper_marked)
          values (v_id, v_s.owner_id, v_s.list_id, v_section, v_name,
                  app_private.lo_quantity(v_op, 'quantity'), app_private.lo_unit(v_op, 'unit'), v_price, v_pos,
                  v_s.session_id, v_s.nickname, true);
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
          v_items_total := v_items_total + v_rows;
        end if;

      when 'item.update' then
        -- D4: sem position (reordenar é do dono).
        perform app_private.lo_check_keys(v_op, array['id', 'sectionId', 'name', 'quantity', 'unit', 'priceCents', 'checked']);
        v_id := app_private.lo_uuid(v_op, 'id');
        -- Só item vivo da lista do link (o da lixeira o comprador não vê).
        if not exists (
          select 1 from public.list_items i
           where i.id = v_id and i.list_id = v_s.list_id and i.deleted_at is null
        ) then
          perform app_private.lo_raise('not_found', 'Item não encontrado.');
        end if;
        if v_op ? 'name' then v_name := app_private.lo_name(v_op, 'name', 80); end if;
        if v_op ? 'priceCents' then v_price := app_private.lo_int(v_op, 'priceCents', 0, 99999999, c_msg_price); end if;
        v_section := null;
        if app_private.lo_has(v_op, 'sectionId') then
          v_section := app_private.lo_uuid(v_op, 'sectionId');
          if not exists (
            select 1 from public.list_sections s
             where s.id = v_section and s.list_id = v_s.list_id and s.deleted_at is null
          ) then
            perform app_private.lo_raise('not_found', 'Sublista não encontrada.');
          end if;
        end if;
        update public.list_items i
           set section_id = case when v_op ? 'sectionId' then v_section else i.section_id end,
               name = case when v_op ? 'name' then v_name else i.name end,
               quantity = case when v_op ? 'quantity' then app_private.lo_quantity(v_op, 'quantity') else i.quantity end,
               unit = case when v_op ? 'unit' then app_private.lo_unit(v_op, 'unit') else i.unit end,
               price_cents = case when v_op ? 'priceCents' then v_price else i.price_cents end,
               checked = case when v_op ? 'checked' then app_private.lo_bool(v_op, 'checked', 'Valor de "marcado" inválido.') else i.checked end,
               -- 0020: marcar como pego limpa o "em falta".
               unavailable = case when v_op ? 'checked' and app_private.lo_bool(v_op, 'checked', 'Valor de "marcado" inválido.') then false else i.unavailable end,
               shopper_session_id = v_s.session_id,
               shopper_nickname = v_s.nickname,
               shopper_marked = true
         where i.id = v_id and i.list_id = v_s.list_id;
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;

      -- 0020: "Não tem no mercado" também pelo link (é uma alteração de item, D4).
      -- Só item vivo da lista do link; grava as marcas do comprador quando muda.
      when 'item.set_unavailable' then
        perform app_private.lo_check_keys(v_op, array['id', 'value']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_flag := app_private.lo_bool(v_op, 'value', 'Valor de "em falta" inválido (value true ou false).');
        if not exists (
          select 1 from public.list_items i
           where i.id = v_id and i.list_id = v_s.list_id and i.deleted_at is null
        ) then
          perform app_private.lo_raise('not_found', 'Item não encontrado.');
        end if;
        update public.list_items i
           set unavailable = v_flag,
               checked = case when v_flag then false else i.checked end,
               shopper_session_id = v_s.session_id,
               shopper_nickname = v_s.nickname,
               shopper_marked = true
         where i.id = v_id and i.list_id = v_s.list_id
           and (i.unavailable is distinct from v_flag or (v_flag and i.checked));
        get diagnostics v_rows = row_count;
        v_spent := v_spent + v_rows;

      when 'item.delete' then
        perform app_private.lo_check_keys(v_op, array['id']);
        v_id := app_private.lo_uuid(v_op, 'id');
        select i.deleted_at, true into v_deleted, v_found
          from public.list_items i where i.id = v_id and i.list_id = v_s.list_id;
        if v_found is null then
          perform app_private.lo_raise('not_found', 'Item não encontrado.');
        end if;
        v_found := null;
        -- Já na lixeira => nada (reenvio da fila).
        if v_deleted is null then
          update public.list_items i
             set deleted_at = clock_timestamp(),
                 shopper_session_id = v_s.session_id,
                 shopper_nickname = v_s.nickname,
                 shopper_marked = true
           where i.id = v_id;
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;

      when 'list.create', 'list.update', 'list.delete', 'list.restore', 'list.finalize',
           'section.create', 'section.update', 'section.delete', 'section.restore',
           'item.restore', 'purchase.delete', 'trash.empty',
           'market.create', 'market.update', 'market.delete',
           'share.create', 'share.cancel' then
        perform app_private.lo_raise('forbidden', c_msg_forbidden);

      else
        perform app_private.lo_raise('invalid_input', 'Alteração desconhecida.');
      end case;

      if v_spent > c_budget then
        perform app_private.lo_raise('batch_too_large', 'Alterações demais de uma vez. Tente de novo em partes.');
      end if;
    end loop;

    update public.share_sessions s set last_seen_at = now()
     where s.id = v_s.session_id and s.last_seen_at < now() - interval '1 minute';

    perform pg_catalog.set_config('equilibrio.shared_ops', 'off', true);
    perform pg_catalog.set_config('equilibrio.list_ops', 'off', true);
  exception when others then
    -- O bloco desfaz TODO o lote (inclusive os set_config acima).
    get stacked diagnostics v_state = returned_sqlstate,
                            v_message = message_text,
                            v_constraint = constraint_name;
    return case
      when v_state = 'EQ410' then app_private.lo_error('share_expired', 'Este link não vale mais.', null)
      when v_state = 'EQ400' then app_private.lo_error('invalid_input', v_message, v_idx)
      when v_state = 'EQ403' then app_private.lo_error('forbidden', v_message, v_idx)
      when v_state = 'EQ404' then app_private.lo_error('not_found', v_message, v_idx)
      when v_state = 'EQ409' then app_private.lo_error('limit_reached', v_message, v_idx)
      when v_state = 'EQ413' then app_private.lo_error('batch_too_large', v_message, v_idx)
      when v_state = '23514' then app_private.lo_error('invalid_input',
        case v_constraint
          when 'list_items_unit_integer' then 'Nessa unidade a quantidade precisa ser um número inteiro.'
          when 'list_items_quantity_check' then 'A quantidade precisa ser maior que 0 e no máximo 9999, com até 3 casas decimais.'
          when 'list_items_price_check' then c_msg_price
          when 'list_items_unavailable_check' then 'Um item em falta não pode estar marcado como pego.'
          else 'Dados inválidos.'
        end, v_idx)
      when v_state = '23505' then app_private.lo_error('forbidden', 'Este identificador já está em uso.', v_idx)
      when v_state = '23503' then app_private.lo_error('not_found', 'Lista ou sublista não encontrada.', v_idx)
      when v_state = '42501' then app_private.lo_error('forbidden', 'Sem permissão para esta alteração.', v_idx)
      when v_state like '22%' or v_state like '23%' then app_private.lo_error('invalid_input', 'Dados inválidos.', v_idx)
      else app_private.lo_error('internal', 'Não foi possível salvar agora. Tente de novo.', v_idx)
    end;
  end;

  return jsonb_build_object('ok', true, 'applied', v_n);
end;
$$;

comment on function app_private.apply_shared_ops(text, jsonb) is
  'Parte 4: ops de quem recebeu o link (só item.create/update/set_unavailable/delete na lista do link), no envelope da apply_list_ops + share_expired. SECURITY DEFINER; só service_role (Edge Function share).';

revoke all on function app_private.apply_shared_ops(text, jsonb) from public, anon, authenticated, service_role;
grant execute on function app_private.apply_shared_ops(text, jsonb) to service_role;

create or replace function app_private.share_read(p_session_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_s record;
begin
  select * into v_s from app_private.share_session_lookup(p_session_hash);
  if v_s.session_id is null then
    return app_private.lo_error('share_expired', 'Este link não vale mais.', null);
  end if;
  if not public.rate_limit_hit('share_read', v_s.session_id::text, 60, 60) then
    return app_private.lo_error('rate_limited', 'Muitas atualizações seguidas. Aguarde um minuto.', null);
  end if;

  update public.share_sessions s set last_seen_at = now()
   where s.id = v_s.session_id and s.last_seen_at < now() - interval '1 minute';

  return jsonb_build_object(
    'ok', true,
    'expiresAt', v_s.expires_at,
    'list', (
      select jsonb_build_object(
               'id', l.id,
               'name', l.name,
               'limitCents', l.limit_cents,
               'marketName', m.name
             )
        from public.shopping_lists l
        left join public.markets m on m.id = l.market_id
       where l.id = v_s.list_id
    ),
    'sections', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id,
               'name', s.name,
               'position', s.position
             ) order by s.position, s.created_at, s.id)
        from public.list_sections s
       where s.list_id = v_s.list_id and s.deleted_at is null
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', i.id,
               'sectionId', i.section_id,
               'name', i.name,
               'quantity', trim_scale(i.quantity),
               'unit', i.unit,
               'priceCents', i.price_cents,
               'checked', i.checked,
               'unavailable', i.unavailable,
               'position', i.position,
               'updatedAt', i.updated_at
             ) order by i.position, i.created_at, i.id)
        from public.list_items i
       where i.list_id = v_s.list_id and i.deleted_at is null
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function app_private.share_read(text) from public, anon, authenticated, service_role;
grant execute on function app_private.share_read(text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Exportação: items[].unavailable
-- ---------------------------------------------------------------------------
create or replace function public.export_lists(p_owner uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'lists', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id,
               'name', l.name,
               'limitCents', l.limit_cents,
               'marketId', l.market_id,
               'position', l.position,
               'deletedAt', l.deleted_at,
               'createdAt', l.created_at,
               'updatedAt', l.updated_at,
               'sections', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'id', s.id,
                          'name', s.name,
                          'position', s.position,
                          'deletedAt', s.deleted_at,
                          'createdAt', s.created_at,
                          'updatedAt', s.updated_at
                        ) order by s.position, s.created_at, s.id)
                   from public.list_sections s where s.list_id = l.id
               ), '[]'::jsonb),
               'items', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'id', i.id,
                          'sectionId', i.section_id,
                          'name', i.name,
                          'quantity', trim_scale(i.quantity),
                          'unit', i.unit,
                          'priceCents', i.price_cents,
                          'checked', i.checked,
                          'unavailable', i.unavailable,
                          'position', i.position,
                          'deletedAt', i.deleted_at,
                          'createdAt', i.created_at,
                          'updatedAt', i.updated_at,
                          -- Parte 4 (D6).
                          'shopperMarked', i.shopper_marked,
                          'shopperNickname', i.shopper_nickname
                        ) order by i.position, i.created_at, i.id)
                   from public.list_items i where i.list_id = l.id
               ), '[]'::jsonb)
             ) order by l.position, l.created_at, l.id)
        from public.shopping_lists l where l.owner_id = p_owner
    ), '[]'::jsonb),
    'purchases', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id,
               'listName', p.list_name,
               'finishedAt', p.finished_at,
               'totalCents', p.total_cents,
               'limitCents', p.limit_cents,
               'marketId', p.market_id,
               'marketName', p.market_name,
               'items', p.items
             ) order by p.finished_at desc, p.id)
        from public.purchases p where p.owner_id = p_owner
    ), '[]'::jsonb),
    'markets', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id,
               'name', m.name,
               'note', m.note,
               'position', m.position,
               'createdAt', m.created_at,
               'updatedAt', m.updated_at
             ) order by m.position, m.created_at, m.id)
        from public.markets m where m.owner_id = p_owner
    ), '[]'::jsonb),
    'pricePoints', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pp.id,
               'purchaseId', pp.purchase_id,
               -- 0016 (QA-30): o id do mercado vem da compra; o nome é o retrato do preço.
               'marketId', pu.market_id,
               'marketName', pp.market_name,
               'name', pp.name,
               'unit', pp.unit,
               'baseUnit', pp.base_unit,
               'quantity', trim_scale(pp.quantity),
               'unitPriceCents', pp.unit_price_cents,
               'boughtAt', pp.bought_at
             ) order by pp.bought_at desc, pp.id)
        from public.price_points pp
        join public.purchases pu on pu.id = pp.purchase_id
       where pp.owner_id = p_owner
    ), '[]'::jsonb),
    -- Parte 4 (D11): os links da conta, sem hash e sem token.
    'shareLinks', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', sl.id,
               'listId', sl.list_id,
               'status', case when sl.status = 'active' and sl.expires_at <= now() then 'expired' else sl.status end,
               'expiresAt', sl.expires_at,
               'createdAt', sl.created_at,
               'cancelledAt', sl.cancelled_at,
               'expiredAt', coalesce(sl.expired_at, case when sl.status = 'active' and sl.expires_at <= now() then sl.expires_at end),
               'sessions', (select count(*) from public.share_sessions ss where ss.link_id = sl.id)
             ) order by sl.created_at desc, sl.id)
        from public.share_links sl where sl.owner_id = p_owner
    ), '[]'::jsonb),
    -- 0019: a memória item → grupo (grupos automáticos).
    'itemCategories', coalesce((
      select jsonb_agg(jsonb_build_object(
               'itemKey', ic.item_key,
               'group', ic.group_name,
               'subgroup', ic.subgroup_name,
               'hits', ic.hits,
               'updatedAt', ic.updated_at
             ) order by ic.hits desc, ic.updated_at desc, ic.item_key)
        from public.item_category_memory ic where ic.owner_id = p_owner
    ), '[]'::jsonb)
  );
$$;

comment on function public.export_lists(uuid) is
  'Exportação LGPD das listas, compras, mercados, preços pagos, links e grupos automáticos de um usuário (account.export). Só service_role.';

revoke all on function public.export_lists(uuid) from public, anon, authenticated, service_role;
grant execute on function public.export_lists(uuid) to service_role;
