-- 0015 · Parte 3: mercados, preços pagos, price_summary e item_suggestions
-- Fonte: docs/plano-parte-3.md (D1–D9). Mesmos padrões da Parte 2 (0010–0014):
--  - RLS padrão negar: owner_id = auth.uid() AND is_active_user(); NENHUMA política
--    usa is_admin() (o admin não vê mercados nem preços de ninguém).
--  - Escrita só pela RPC apply_list_ops (SECURITY INVOKER). O trigger list_guard
--    recusa INSERT/UPDATE/DELETE direto de anon/authenticated em markets e price_points.
--  - price_points é imutável (sem UPDATE nem pela RPC). Única mudança aceita: a FK
--    do mercado apagado zera market_id (on delete set null).
--  - O mercado de uma lista/compra/preço é sempre do MESMO dono: FK composta
--    (market_id, owner_id) → markets (id, owner_id), on delete set null (market_id).
--  - As RPCs de leitura são SECURITY INVOKER, search_path vazio, só authenticated.

-- ---------------------------------------------------------------------------
-- 1. Tabelas e colunas novas
-- ---------------------------------------------------------------------------
create table public.markets (
  id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  note text,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint markets_id_owner_key unique (id, owner_id),
  constraint markets_name_check check (
    char_length(name) between 1 and 40 and name = btrim(name) and name !~ '[[:cntrl:]]'
  ),
  constraint markets_note_check check (
    note is null or (char_length(note) between 1 and 80 and note = btrim(note) and note !~ '[[:cntrl:]]')
  )
);

comment on table public.markets is
  'Mercados da própria pessoa (Parte 3, D1). Até 30 por conta; apagar é definitivo. Escrita só pela RPC apply_list_ops.';

create index markets_owner_idx on public.markets (owner_id);

alter table public.shopping_lists
  add column market_id uuid,
  add constraint shopping_lists_market_fkey foreign key (market_id, owner_id)
    references public.markets (id, owner_id) on delete set null (market_id);

alter table public.purchases
  add column market_id uuid,
  add column market_name text,
  add constraint purchases_id_owner_key unique (id, owner_id),
  add constraint purchases_market_fkey foreign key (market_id, owner_id)
    references public.markets (id, owner_id) on delete set null (market_id),
  add constraint purchases_market_name_check check (market_name is null or char_length(market_name) between 1 and 40);

comment on column public.purchases.market_name is
  'Retrato do nome do mercado na hora de finalizar: fica mesmo se o mercado for apagado.';

-- ---------------------------------------------------------------------------
-- 2. Auxiliares puros (app_private: fora do PostgREST)
-- ---------------------------------------------------------------------------

-- Chave do produto (D9). Igual em qualquer servidor e no front (itemKey()):
-- NÃO usa lower() nem \s, que dependem do locale do servidor, nem a extensão
-- unaccent (não existe no PGlite). Passos, nesta ordem:
--  1. remove marcas combinantes U+0300–U+036F (acento em NFD) e invisíveis
--     (U+00AD, U+200B–U+200D, U+2060, U+FEFF);
--  2. A–Z e a tabela de acentos do português (maiúsculas e minúsculas) viram
--     minúsculas sem acento; letras fora da tabela ficam como estão;
--  3. controles e espaços Unicode (lista fixa) viram UM espaço;
--  4. tira espaços e pontuação (lista fixa) das pontas;
--  5. vazio => null (chave inválida).
-- O \u0000 não chega aqui: o Postgres recusa o caractere antes (texto e jsonb).
-- Vetores compartilhados com o front: supabase/tests/fixtures/item-key-vectors.json.
create function app_private.item_key(p_name text)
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
          regexp_replace(p_name, '[\u0300-\u036f\u00ad\u200b-\u200d\u2060\ufeff]', '', 'g'),
          'ABCDEFGHIJKLMNOPQRSTUVWXYZÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ',
          'abcdefghijklmnopqrstuvwxyzaaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn'
        ),
        '[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'
      ),
      ' !"#$%&''()*+,-./:;<=>?@[\]^_`{|}~«»“”‘’–—…¡¿·•'
    ),
    ''
  );
$$;

-- Unidade-base da comparação (D8): kg e g => kg; L e ml => L; as outras, ela mesma.
create function app_private.base_unit(p_unit text)
returns text
language sql
immutable
strict
parallel safe
set search_path = ''
as $$
  select case p_unit when 'g' then 'kg' when 'ml' then 'L' else p_unit end;
$$;

-- Preço por unidade-BASE, em centavos: g×1000 => R$/kg, ml×1000 => R$/L,
-- arredondado meio para cima. (Como price_cents é inteiro por unidade, ×1000 é
-- exato hoje; o round fica para qualquer fator futuro.) bigint: 99.999.999 × 1000
-- passa de 2³¹.
create function app_private.base_price_cents(p_unit text, p_price_cents integer)
returns bigint
language sql
immutable
strict
parallel safe
set search_path = ''
as $$
  select round(p_price_cents::numeric * case when p_unit in ('g', 'ml') then 1000 else 1 end)::bigint;
$$;

-- Texto opcional: ausente ou JSON null => null; normaliza como lo_name; vazio => null.
create function app_private.lo_note(p_op jsonb, p_key text, p_max integer)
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
  v := btrim(regexp_replace(regexp_replace(p_op ->> p_key, '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  if v = '' then
    return null;
  end if;
  if char_length(v) > p_max then
    perform app_private.lo_raise('invalid_input', format('A observação pode ter até %s caracteres.', p_max));
  end if;
  return v;
end;
$$;

revoke all on function app_private.item_key(text) from public, anon, authenticated, service_role;
revoke all on function app_private.base_unit(text) from public, anon, authenticated, service_role;
revoke all on function app_private.base_price_cents(text, integer) from public, anon, authenticated, service_role;
revoke all on function app_private.lo_note(jsonb, text, integer) from public, anon, authenticated, service_role;
grant execute on function app_private.item_key(text) to authenticated;
grant execute on function app_private.base_unit(text) to authenticated;
grant execute on function app_private.base_price_cents(text, integer) to authenticated;
grant execute on function app_private.lo_note(jsonb, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. price_points: um "preço pago" por item marcado com preço, gravado pelo
--    list.finalize. Nasce e morre com a compra (on delete cascade).
-- ---------------------------------------------------------------------------
create table public.price_points (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  purchase_id uuid not null,
  market_id uuid,
  market_name text,
  name text not null,
  name_key text collate "C" not null,
  unit text not null,
  base_unit text not null,
  quantity numeric(10, 3) not null,
  unit_price_cents bigint not null,
  bought_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint price_points_purchase_fkey foreign key (purchase_id, owner_id)
    references public.purchases (id, owner_id) on delete cascade,
  constraint price_points_market_fkey foreign key (market_id, owner_id)
    references public.markets (id, owner_id) on delete set null (market_id),
  constraint price_points_name_check check (char_length(name) between 1 and 80),
  constraint price_points_name_key_check check (name_key = app_private.item_key(name)),
  constraint price_points_unit_check check (
    unit in ('un', 'kg', 'g', 'L', 'ml', 'pacote', 'caixa', 'duzia', 'bandeja')
  ),
  constraint price_points_base_unit_check check (base_unit = app_private.base_unit(unit)),
  constraint price_points_quantity_check check (quantity > 0 and quantity <= 9999),
  constraint price_points_price_check check (unit_price_cents between 0 and 99999999000),
  constraint price_points_market_name_check check (market_name is null or char_length(market_name) between 1 and 40)
);

comment on table public.price_points is
  'Preços pagos (Parte 3, D3). Só leitura para o cliente; escritos pelo list.finalize; imutáveis; apagados com a compra.';
comment on column public.price_points.unit_price_cents is
  'Preço por unidade-BASE (base_unit): g×1000 => R$/kg, ml×1000 => R$/L; as outras unidades ficam como estão.';

-- name_key em collation "C": igualdade e prefixo byte a byte (item_suggestions usa o índice).
create index price_points_owner_key_idx on public.price_points (owner_id, name_key, base_unit, bought_at desc);
create index price_points_owner_market_idx on public.price_points (owner_id, market_id, name_key);
create index price_points_purchase_idx on public.price_points (purchase_id);

-- ---------------------------------------------------------------------------
-- 4. Guarda: a mesma list_guard das listas, agora com price_points imutável.
--    A FK do mercado apagado (on delete set null, roda como dono da tabela) é a
--    única mudança aceita em purchases e price_points: zerar market_id.
-- ---------------------------------------------------------------------------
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
    if tg_table_name in ('purchases', 'price_points') then
      -- (IF aninhado: só estas duas tabelas têm market_id imutável.)
      if not (old.market_id is not null and new.market_id is null
              and (to_jsonb(new) - 'market_id' - 'updated_at') = (to_jsonb(old) - 'market_id' - 'updated_at')) then
        if tg_table_name = 'purchases' then
          raise exception 'purchases: o histórico de compras é imutável'
            using errcode = '42501';
        end if;
        raise exception 'price_points: os preços pagos são imutáveis'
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
  'Guarda das tabelas de listas, mercados e preços: escrita do cliente só via apply_list_ops; owner_id fixo; purchases e price_points imutáveis (exceto market_id zerado pela FK); updated_at.';

revoke all on function public.list_guard() from public, anon, authenticated, service_role;

create trigger markets_guard before insert or update or delete on public.markets
  for each row execute function public.list_guard();
create trigger price_points_guard before insert or update or delete on public.price_points
  for each row execute function public.list_guard();

-- ---------------------------------------------------------------------------
-- 5. RLS (padrão negar) e grants mínimos
-- ---------------------------------------------------------------------------
alter table public.markets enable row level security;
alter table public.price_points enable row level security;

create policy markets_select_own on public.markets for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy markets_insert_own on public.markets for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy markets_update_own on public.markets for update to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()))
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy markets_delete_own on public.markets for delete to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));

-- price_points: só SELECT e o INSERT que o list.finalize (invoker) faz. Sem UPDATE
-- nem DELETE para o cliente: some com a compra (cascata, como dono da tabela).
create policy price_points_select_own on public.price_points for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy price_points_insert_own on public.price_points for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));

revoke all on public.markets, public.price_points from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.markets to authenticated;
grant select, insert on public.price_points to authenticated;
grant select on public.markets, public.price_points to service_role;

-- ---------------------------------------------------------------------------
-- 6. A RPC: ops market.*, marketId em list.create/update/finalize e os preços
--    pagos no finalize. O resto é igual à 0014.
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
          insert into public.price_points (owner_id, purchase_id, market_id, market_name, name, name_key,
                                           unit, base_unit, quantity, unit_price_cents, bought_at)
          select v_uid, v_purchase, v_market, v_market_name, i.name, app_private.item_key(i.name),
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
        -- Definitivo (sem lixeira). Listas, compras e preços que apontavam para ele
        -- ficam com market_id null pela FK (market_name continua no retrato). Esse
        -- efeito da FK não entra no orçamento: acontece uma vez por mercado (teto
        -- de 30) e contá-lo poderia impedir de apagar um mercado muito usado.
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
-- 7. Leitura: price_summary(keys) — último preço geral e por mercado (D4, D6).
--    SECURITY INVOKER: o RLS de price_points/markets mostra só o próprio dono
--    (conta ativa). Admin ativo e conta inativa recebem [].
-- ---------------------------------------------------------------------------
create function public.price_summary(keys text[])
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
      select p.id, p.name_key, p.base_unit, p.unit, p.market_id, p.market_name, p.unit_price_cents, p.bought_at
        from public.price_points p
       where p.owner_id = v_uid and p.name_key in (select k.k from k)
    ),
    last as (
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
    markets_by_key as (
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

-- ---------------------------------------------------------------------------
-- 8. Leitura: item_suggestions(prefix) — até 8 nomes já comprados (D7).
--    Fonte: price_points (itens comprados COM preço; limitação conhecida).
-- ---------------------------------------------------------------------------
create function public.item_suggestions(prefix text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_key text;
begin
  if prefix is null or char_length(prefix) not between 1 and 40 then
    raise exception 'O texto da busca precisa ter de 1 a 40 caracteres.' using errcode = '22023';
  end if;
  if v_uid is null or not public.is_active_user() then
    return '[]'::jsonb;
  end if;
  v_key := app_private.item_key(prefix);
  if v_key is null then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'name', n.name,
             'unit', n.unit,
             'times', s.times,
             'last_bought_at', s.last_bought_at
           ) order by s.times desc, s.last_bought_at desc, s.name_key)
      from (
        -- times = quantos preços pagos têm a chave (na prática, em quantas compras
        -- ela apareceu; duas linhas iguais na mesma compra contam 2). count(*)
        -- direto custa metade de deduplicar por compra (150 mil linhas no PGlite).
        select p.name_key, count(*)::integer as times, max(p.bought_at) as last_bought_at
          from public.price_points p
         where p.owner_id = v_uid
           -- Prefixo byte a byte (collation "C"): faixa para o índice + starts_with
           -- exato. Sem LIKE: % e _ do texto não viram curinga.
           and p.name_key >= v_key
           and p.name_key < v_key || chr(1114111)
           and starts_with(p.name_key, v_key)
         group by p.name_key
         order by times desc, last_bought_at desc, p.name_key
         limit 8
      ) s
      -- Grafia e unidade da compra mais recente, só para as 8 escolhidas.
      cross join lateral (
        select p.name, p.unit
          from public.price_points p
         where p.owner_id = v_uid and p.name_key = s.name_key
         order by p.bought_at desc, p.id desc
         limit 1
      ) n
  ), '[]'::jsonb);
end;
$$;

comment on function public.item_suggestions(text) is
  'Até 8 nomes já comprados (com preço) que começam com o prefixo (1–40, normalizado por item_key), do próprio dono. Contrato: docs/api.md.';

revoke all on function public.price_summary(text[]) from public, anon, authenticated, service_role;
revoke all on function public.item_suggestions(text) from public, anon, authenticated, service_role;
grant execute on function public.price_summary(text[]) to authenticated;
grant execute on function public.item_suggestions(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. Exportação (account.export): mercados, marketId das listas, mercado das
--    compras e os preços pagos. Formato 1: só campos novos.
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
               'marketId', pp.market_id,
               'marketName', pp.market_name,
               'name', pp.name,
               'unit', pp.unit,
               'baseUnit', pp.base_unit,
               'quantity', trim_scale(pp.quantity),
               'unitPriceCents', pp.unit_price_cents,
               'boughtAt', pp.bought_at
             ) order by pp.bought_at desc, pp.id)
        from public.price_points pp where pp.owner_id = p_owner
    ), '[]'::jsonb)
  );
$$;

comment on function public.export_lists(uuid) is
  'Exportação LGPD das listas, compras, mercados e preços pagos de um usuário (account.export). Só service_role.';

revoke all on function public.export_lists(uuid) from public, anon, authenticated, service_role;
grant execute on function public.export_lists(uuid) to service_role;
