-- 0013 · Correções da revisão de QA da Parte 2 (docs/reviews/p2.md)
-- QA-21: funções novas não nascem executáveis por PUBLIC (padrão GLOBAL).
-- QA-18: orçamento de 3000 linhas por lote e no máximo 60 lotes por minuto por conta.
-- QA-19: tetos por conta somando a lixeira: 100 listas e 5000 itens.

-- ---------------------------------------------------------------------------
-- QA-21 · Padrão global de privilégios das funções
-- O "alter default privileges IN SCHEMA public revoke execute … from public" da
-- 0001 não tem efeito: padrões por schema só SOMAM aos globais, e o padrão
-- global do Postgres dá EXECUTE a PUBLIC em toda função nova. Aqui o padrão
-- global é revogado para quem cria as funções:
--  - postgres: o papel das migrations (supabase db push / supabase start) e do
--    SQL Editor do painel no Supabase hospedado;
--  - o papel que está rodando esta migration, se for outro.
-- Os revokes explícitos de cada função continuam (defesa em profundidade).
-- Funções criadas por outros papéis do Supabase (supabase_admin, extensões)
-- não são alcançáveis daqui: não há permissão para mudar os padrões deles.
-- ---------------------------------------------------------------------------
alter default privileges for role postgres revoke execute on functions from public;

do $$
begin
  if current_user <> 'postgres' then
    execute format('alter default privileges for role %I revoke execute on functions from public', current_user);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- QA-18 · Limite de lotes por conta (60 por minuto)
-- Usa o rate_limit_hit da 0007 (só service_role executa). A RPC roda como o
-- usuário (invoker), então precisa desta ponte SECURITY DEFINER, estreita:
--  - sem parâmetros: só conta e confere a PRÓPRIA conta (auth.uid());
--  - não lê nem escreve listas, não chama set_config;
--  - fica no app_private, que o PostgREST não expõe; EXECUTE só para authenticated
--    (a RPC chama); search_path vazio.
-- ---------------------------------------------------------------------------
create function app_private.list_ops_rate_hit()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return false;
  end if;
  return public.rate_limit_hit('list_ops', v_uid::text, 60, 60);
end;
$$;

comment on function app_private.list_ops_rate_hit() is
  'QA-18: conta 1 lote de apply_list_ops para a própria conta; false acima de 60 por minuto. Única SECURITY DEFINER do app_private.';

revoke all on function app_private.list_ops_rate_hit() from public, anon, authenticated, service_role;
grant execute on function app_private.list_ops_rate_hit() to authenticated;

-- ---------------------------------------------------------------------------
-- A RPC, com o orçamento de linhas (QA-18), o limite de lotes (QA-18) e os
-- tetos por conta (QA-19). O resto é igual à 0011.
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
  c_budget constant integer := 3000;
  -- QA-19: tetos por conta, somando a lixeira.
  c_max_lists_total constant integer := 100;
  c_max_items_total constant integer := 5000;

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
        perform app_private.lo_check_keys(v_op, array['id', 'name', 'limitCents', 'position']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_name := app_private.lo_name(v_op, 'name', 60);
        v_lim := app_private.lo_int(v_op, 'limitCents', 0, 999999999, c_msg_limit);
        v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
        if not exists (select 1 from public.shopping_lists l where l.id = v_id) then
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
          insert into public.shopping_lists (id, owner_id, name, limit_cents, position)
          values (v_id, v_uid, v_name, v_lim, v_pos);
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;
        end if;

      when 'list.update' then
        perform app_private.lo_check_keys(v_op, array['id', 'name', 'limitCents', 'position']);
        v_id := app_private.lo_uuid(v_op, 'id');
        if v_op ? 'name' then v_name := app_private.lo_name(v_op, 'name', 60); end if;
        if v_op ? 'limitCents' then v_lim := app_private.lo_int(v_op, 'limitCents', 0, 999999999, c_msg_limit); end if;
        if v_op ? 'position' then
          v_pos := app_private.lo_int(v_op, 'position', c_min_pos, c_max_pos, c_msg_pos);
          if v_pos is null then perform app_private.lo_raise('invalid_input', c_msg_pos); end if;
        end if;
        update public.shopping_lists l
           set name = case when v_op ? 'name' then v_name else l.name end,
               limit_cents = case when v_op ? 'limitCents' then v_lim else l.limit_cents end,
               position = case when v_op ? 'position' then v_pos else l.position end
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
               position = case when v_op ? 'position' then v_pos else i.position end
         where i.id = v_id;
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
        perform app_private.lo_check_keys(v_op, array['id', 'purchaseId', 'reuse']);
        v_id := app_private.lo_uuid(v_op, 'id');
        v_purchase := app_private.lo_uuid(v_op, 'purchaseId');
        v_reuse := app_private.lo_bool(v_op, 'reuse', 'Escolha se a lista será reaproveitada (reuse true ou false).');
        -- Idempotência: a compra já foi gravada => nada.
        if not exists (select 1 from public.purchases p where p.id = v_purchase) then
          select l.name, l.limit_cents into v_name, v_lim
            from public.shopping_lists l where l.id = v_id and l.deleted_at is null
            for update;
          if not found then
            perform app_private.lo_raise('not_found', 'Lista não encontrada.');
          end if;

          select coalesce(jsonb_agg(jsonb_build_object(
                   'name', x.name,
                   'section', x.section,
                   'quantity', x.quantity,
                   'unit', x.unit,
                   'price_cents', x.price_cents,
                   'line_cents', x.line_cents
                 ) order by x.sec_nulls, x.sec_pos, x.sec_id, x.position, x.created_at, x.id), '[]'::jsonb),
                 coalesce(sum(x.line_cents), 0),
                 count(*)
            into v_items, v_total, v_count
            from (
              select i.id, i.name, s.name as section, trim_scale(i.quantity) as quantity, i.unit, i.price_cents,
                     app_private.line_cents(i.quantity, i.price_cents) as line_cents,
                     (s.id is not null) as sec_nulls, s.position as sec_pos, s.id as sec_id,
                     i.position, i.created_at
                from public.list_items i
                left join public.list_sections s on s.id = i.section_id and s.deleted_at is null
               where i.list_id = v_id and i.deleted_at is null and i.checked
            ) x;

          if v_count = 0 then
            perform app_private.lo_raise('nothing_checked', 'Marque pelo menos um item antes de finalizar a compra.');
          end if;

          insert into public.purchases (id, owner_id, list_name, finished_at, total_cents, limit_cents, items)
          values (v_purchase, v_uid, v_name, now(), v_total, v_lim, v_items);
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;

          -- Teto: 500 compras; as mais antigas saem.
          delete from public.purchases p
           where p.id in (
             select p2.id from public.purchases p2
              where p2.owner_id = v_uid
              order by p2.finished_at desc, p2.created_at desc, p2.id desc
              offset 500
           );
          get diagnostics v_rows = row_count;
          v_spent := v_spent + v_rows;

          if v_reuse then
            -- Reaproveitar: itens (e sublistas) ficam, desmarcados e sem preço.
            update public.list_items i set checked = false, price_cents = null
             where i.list_id = v_id and (i.checked or i.price_cents is not null);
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
        delete from public.purchases p where p.id = v_id;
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

      else
        perform app_private.lo_raise('invalid_input', 'Alteração desconhecida.');
      end case;

      if v_spent > c_budget then
        perform app_private.lo_raise('limit_reached', 'Alterações demais de uma vez. Tente de novo em partes.');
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
      when v_state = '23514' then app_private.lo_error('invalid_input',
        case v_constraint
          when 'list_items_unit_integer' then 'Nessa unidade a quantidade precisa ser um número inteiro.'
          when 'list_items_quantity_check' then 'A quantidade precisa ser maior que 0 e no máximo 9999, com até 3 casas decimais.'
          when 'list_items_price_check' then c_msg_price
          when 'shopping_lists_limit_check' then c_msg_limit
          else 'Dados inválidos.'
        end, v_idx)
      when v_state = '23505' then app_private.lo_error('forbidden', 'Este identificador já está em uso.', v_idx)
      when v_state = '23503' then app_private.lo_error('not_found', 'Lista ou sublista não encontrada.', v_idx)
      when v_state = '42501' then app_private.lo_error('forbidden', 'Sem permissão para esta alteração.', v_idx)
      when v_state like '22%' or v_state like '23%' then app_private.lo_error('invalid_input', 'Dados inválidos.', v_idx)
      -- Inesperado: sem detalhes internos.
      else app_private.lo_error('internal', 'Não foi possível salvar agora. Tente de novo.', v_idx)
    end;
  end;

  return jsonb_build_object('ok', true, 'applied', v_n);
end;
$$;

comment on function public.apply_list_ops(jsonb) is
  'Única escrita das listas (Parte 2). SECURITY INVOKER (RLS do usuário). 1–200 ops idempotentes numa transação; até 3000 linhas por lote e 60 lotes/min por conta. Contrato: docs/api.md.';

revoke all on function public.apply_list_ops(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_list_ops(jsonb) to authenticated;
