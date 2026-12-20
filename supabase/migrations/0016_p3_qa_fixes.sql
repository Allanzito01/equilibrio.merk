-- 0016 · Correções da revisão de QA da Parte 3 (docs/reviews/p3.md): QA-30, QA-31, QA-32
--
-- QA-30 (baixa): apagar um mercado muito usado reescrevia todos os preços pagos dele (a FK
--   on delete set null passava por até 150 mil linhas, 17,5 s no PGlite, fora do orçamento).
--   Agora price_points NÃO tem market_id: o mercado vem da compra (purchases.market_id) e o
--   market_name do retrato fica. market.delete atualiza no máximo 100 listas + 500 compras,
--   e essas linhas passam a contar no orçamento de 3000. A saída de price_summary não muda.
-- QA-31 (baixa): item_key remove também as marcas invisíveis de direção e formatação
--   (U+200E, U+200F, U+202A–202E, U+2061–2064, U+2066–2069, U+180E) e tira das pontas
--   U+2010–2012 e „‚‹›. As chaves já gravadas são recalculadas.
-- QA-32 (info): lo_name (0011) e lo_note (0015) usam a mesma lista fixa de espaços da
--   item_key, em vez de \s (que depende do locale do servidor).

-- ---------------------------------------------------------------------------
-- 1. QA-31: item_key com os invisíveis e a pontuação novos
-- ---------------------------------------------------------------------------
create or replace function app_private.item_key(p_name text)
returns text
language sql
immutable
strict
parallel safe
set search_path = ''
as $$
  select nullif(
    btrim(
      regexp_replace(
        translate(
          regexp_replace(p_name, '[\u0300-\u036f\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]', '', 'g'),
          'ABCDEFGHIJKLMNOPQRSTUVWXYZÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ',
          'abcdefghijklmnopqrstuvwxyzaaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn'
        ),
        '[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'
      ),
      ' !"#$%&''()*+,-./:;<=>?@[\]^_`{|}~«»“”‘’„‚‹›‐‑‒–—…¡¿·•'
    ),
    ''
  );
$$;

comment on function app_private.item_key(text) is
  'Chave do produto (D9), igual no banco e no front (itemKey). Vetores: supabase/tests/fixtures/item-key-vectors.json. 0016: + invisíveis de direção/formatação (QA-31).';

revoke all on function app_private.item_key(text) from public, anon, authenticated, service_role;
grant execute on function app_private.item_key(text) to authenticated;

-- Chaves já gravadas: recalcula (o list_guard deixa price_points imutável até para o
-- postgres; a correção é feita aqui com o trigger desligado só nesta transação).
-- Um preço cujo nome deixa de gerar chave (só invisíveis e pontuação) sai: sem chave ele
-- não aparece em lugar nenhum (D9).
alter table public.price_points disable trigger price_points_guard;
delete from public.price_points where app_private.item_key(name) is null;
update public.price_points set name_key = app_private.item_key(name)
 where name_key is distinct from app_private.item_key(name);
alter table public.price_points enable trigger price_points_guard;

-- ---------------------------------------------------------------------------
-- 2. QA-32: nomes e observações sem \s (lista fixa de espaços, a mesma da item_key)
--    Controles e espaços Unicode viram UM espaço; pontas aparadas.
-- ---------------------------------------------------------------------------
create or replace function app_private.lo_name(p_op jsonb, p_key text, p_max integer)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v text;
begin
  if jsonb_typeof(p_op -> p_key) is distinct from 'string' then
    perform app_private.lo_raise('invalid_input', format('O nome precisa ter de 1 a %s caracteres.', p_max));
  end if;
  v := btrim(regexp_replace(p_op ->> p_key,
                            '[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));
  if char_length(v) not between 1 and p_max then
    perform app_private.lo_raise('invalid_input', format('O nome precisa ter de 1 a %s caracteres.', p_max));
  end if;
  return v;
end;
$$;

create or replace function app_private.lo_note(p_op jsonb, p_key text, p_max integer)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v text;
begin
  if not (p_op ? p_key) or jsonb_typeof(p_op -> p_key) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_op -> p_key) is distinct from 'string' then
    perform app_private.lo_raise('invalid_input', format('A observação pode ter até %s caracteres.', p_max));
  end if;
  v := btrim(regexp_replace(p_op ->> p_key,
                            '[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));
  if v = '' then
    return null;
  end if;
  if char_length(v) > p_max then
    perform app_private.lo_raise('invalid_input', format('A observação pode ter até %s caracteres.', p_max));
  end if;
  return v;
end;
$$;

revoke all on function app_private.lo_name(jsonb, text, integer) from public, anon, authenticated, service_role;
revoke all on function app_private.lo_note(jsonb, text, integer) from public, anon, authenticated, service_role;
grant execute on function app_private.lo_name(jsonb, text, integer) to authenticated;
grant execute on function app_private.lo_note(jsonb, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. QA-30: price_points sem market_id (o mercado vem da compra)
-- ---------------------------------------------------------------------------
-- (Derruba também a FK composta price_points_market_fkey e o índice
-- price_points_owner_market_idx, que usavam a coluna.)
alter table public.price_points drop column market_id;

comment on column public.price_points.market_name is
  'Retrato do nome do mercado na compra. O id do mercado vem de purchases.market_id (0016, QA-30).';

-- price_points volta a ser imutável sem exceção; a exceção "zerar market_id" fica só
-- para purchases (a FK do mercado apagado).
create or replace function public.list_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated')
     and coalesce(current_setting('equilibrio.list_ops', true), '') <> 'on' then
    raise exception 'listas: escrita direta não permitida (use apply_list_ops)'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if tg_table_name = 'price_points' then
      raise exception 'price_points: os preços pagos são imutáveis'
        using errcode = '42501';
    end if;
    if tg_table_name = 'purchases' then
      -- (IF aninhado: só purchases tem market_id imutável.)
      if not (old.market_id is not null and new.market_id is null
              and (to_jsonb(new) - 'market_id' - 'updated_at') = (to_jsonb(old) - 'market_id' - 'updated_at')) then
        raise exception 'purchases: o histórico de compras é imutável'
          using errcode = '42501';
      end if;
    end if;
    if new.owner_id is distinct from old.owner_id then
      raise exception 'listas: owner_id não pode mudar'
        using errcode = '42501';
    end if;
    new.created_at := old.created_at;
    new.updated_at := now();
  end if;

  return new;
end;
$$;

comment on function public.list_guard() is
  'Guarda das tabelas de listas, mercados e preços: escrita do cliente só via apply_list_ops; owner_id fixo; price_points imutável; purchases imutável (exceto market_id zerado pela FK); updated_at.';

revoke all on function public.list_guard() from public, anon, authenticated, service_role;

-- price_summary/export juntam price_points com purchases pela compra (price_points_purchase_idx
-- e a PK de purchases); purchases por mercado (market.delete, FK) usa este índice.
create index purchases_owner_market_idx on public.purchases (owner_id, market_id) where market_id is not null;
create index shopping_lists_owner_market_idx on public.shopping_lists (owner_id, market_id) where market_id is not null;

-- ---------------------------------------------------------------------------
-- 4. A RPC: o finalize não grava mais market_id no preço; market.delete conta no
--    orçamento as listas e compras que a FK zera. O resto é igual à 0015.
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

  return jsonb_build_object('ok', true, 'applied', v_n);
end;
$$;

comment on function public.apply_list_ops(jsonb) is
  'Única escrita das listas e mercados (Partes 2 e 3). SECURITY INVOKER (RLS do usuário). 1–200 ops idempotentes numa transação; até 3000 linhas por lote (batch_too_large) e 60 lotes/min por conta. Contrato: docs/api.md.';

revoke all on function public.apply_list_ops(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_list_ops(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. price_summary: mesmos campos (inclusive market_id), agora pela compra
-- ---------------------------------------------------------------------------
create or replace function public.price_summary(keys text[])
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if keys is null then
    return '[]'::jsonb;
  end if;
  if cardinality(keys) > 300 then
    raise exception 'Envie no máximo 300 chaves.' using errcode = '22023';
  end if;
  if v_uid is null or not public.is_active_user() then
    return '[]'::jsonb;
  end if;

  return coalesce((
    with k as (
      -- Só chaves canônicas (item_key(k) = k, 1–80); as outras são ignoradas.
      select distinct x.k collate "C" as k
        from unnest(keys) as x(k)
       where x.k is not null and char_length(x.k) between 1 and 80 and app_private.item_key(x.k) = x.k
    ),
    pp as (
      -- 0016 (QA-30): o mercado vem da compra (join pela compra, mesma saída de antes).
      select p.id, p.name_key, p.base_unit, p.unit, pu.market_id, p.market_name, p.unit_price_cents, p.bought_at
        from public.price_points p
        join public.purchases pu on pu.id = p.purchase_id
       where p.owner_id = v_uid and p.name_key in (select k.k from k)
    ),
    -- (materialized: com o join em purchases a estimativa de linhas cai e o planejador
    -- recalculava a agregação por chave a cada linha; 23 s no PGlite. Calcula uma vez só.)
    last as materialized (
      select distinct on (pp.name_key, pp.base_unit) pp.*
        from pp
       order by pp.name_key, pp.base_unit, pp.bought_at desc, pp.id desc
    ),
    per_market as (
      select distinct on (pp.name_key, pp.base_unit, pp.market_id) pp.*
        from pp
       where pp.market_id is not null
       order by pp.name_key, pp.base_unit, pp.market_id, pp.bought_at desc, pp.id desc
    ),
    markets_by_key as materialized (
      -- Agrega por chave UMA vez (nada de subconsulta correlacionada por chave).
      select q.name_key, q.base_unit,
             jsonb_agg(jsonb_build_object(
               'market_id', q.market_id,
               'market_name', coalesce(m2.name, q.market_name),
               'unit_price_cents', q.unit_price_cents,
               'bought_at', q.bought_at
             ) order by q.bought_at desc, q.market_id) as markets
        from per_market q
        left join public.markets m2 on m2.id = q.market_id
       group by q.name_key, q.base_unit
    )
    select jsonb_agg(jsonb_build_object(
             'name_key', l.name_key,
             'base_unit', l.base_unit,
             'last', jsonb_build_object(
               'unit_price_cents', l.unit_price_cents,
               'market_id', l.market_id,
               -- Nome atual do mercado; se ele foi apagado, o retrato da compra.
               'market_name', coalesce(m.name, l.market_name),
               'bought_at', l.bought_at,
               'unit', l.unit
             ),
             'markets', coalesce(a.markets, '[]'::jsonb)
           ) order by l.name_key, l.base_unit)
      from last l
      left join public.markets m on m.id = l.market_id
      left join markets_by_key a on a.name_key = l.name_key and a.base_unit = l.base_unit
  ), '[]'::jsonb);
end;
$$;

comment on function public.price_summary(text[]) is
  'Último preço pago (geral e por mercado) por name_key + base_unit, só do próprio dono. Até 300 chaves canônicas (item_key). Contrato: docs/api.md.';

revoke all on function public.price_summary(text[]) from public, anon, authenticated, service_role;
grant execute on function public.price_summary(text[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Exportação: formato 1; pricePoints[].marketId agora vem da compra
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
                          'position', i.position,
                          'deletedAt', i.deleted_at,
                          'createdAt', i.created_at,
                          'updatedAt', i.updated_at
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
    ), '[]'::jsonb)
  );
$$;

comment on function public.export_lists(uuid) is
  'Exportação LGPD das listas, compras, mercados e preços pagos de um usuário (account.export). Só service_role.';

revoke all on function public.export_lists(uuid) from public, anon, authenticated, service_role;
grant execute on function public.export_lists(uuid) to service_role;
