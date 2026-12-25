-- 0019 · Grupos automáticos: memória por conta "item → grupo/subgrupo".
--
-- O sistema aprende a qual grupo (sublista) cada item pertence, para agrupar sozinho
-- nas próximas compras (sabão em pó → Limpeza, pão → Padaria, queijo → Frios).
--
-- - Tabela public.item_category_memory: (owner_id, item_key) → group_name,
--   subgroup_name (reservado; o aprendizado de hoje não preenche), hits, updated_at.
-- - LEITURA: só o dono (RLS owner_id = auth.uid() and is_active_user()), pela RPC
--   public.item_categories() (o front guarda em cache) ou por SELECT direto.
-- - ESCRITA: ninguém do PostgREST tem grant de escrita. Só o trigger
--   list_items_learn_category (SECURITY DEFINER) grava, e só dentro da
--   apply_list_ops do DONO (marcador equilibrio.list_ops ligado e
--   equilibrio.shared_ops desligado):
--     - item criado numa sublista (item.create com sectionId);
--     - item movido para outra sublista (item.update com sectionId diferente).
--   O grupo é o NOME DA SUBLISTA lido do banco, nunca um texto do cliente.
--   Quem usa o link compartilhado (Parte 4) NÃO ensina a memória do dono.
-- - item_key = app_private.item_key(nome do item) (0015/0016), a mesma chave dos
--   preços pagos; o front espelha a regra (supabase/tests/support/item-key.mjs).
-- - Nomes de grupo e subgrupo: 1 a 40 caracteres, com a mesma limpeza dos nomes de
--   sublista (app_private.lo_name, 0018): sem marcas de direção, espaços juntados,
--   pontas aparadas. Nome de sublista acima de 40 é cortado em 40.
-- - Teto de 2000 linhas por conta: ao passar, saem as de menor hits e, no empate,
--   as mais antigas (a linha recém-aprendida nunca sai).
-- - Exportação (export_lists → account.export: itemCategories) e exclusão da conta
--   (FK owner_id → profiles on delete cascade).
-- - A migration semeia a memória com os itens que já estão em sublistas.

-- ---------------------------------------------------------------------------
-- 1. Limpeza do nome do grupo (a mesma do lo_name da 0018) com teto de 40
-- ---------------------------------------------------------------------------
create function app_private.category_name(p_name text)
returns text
language sql
immutable
strict
parallel safe
set search_path = ''
as $$
  select nullif(btrim(left(btrim(regexp_replace(
           regexp_replace(p_name, '[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]', '', 'g'),
           '[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g')), 40)), '');
$$;

comment on function app_private.category_name(text) is
  '0019: nome de grupo/subgrupo limpo como os nomes de sublista (lo_name), até 40 caracteres; null se ficar vazio.';

revoke all on function app_private.category_name(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Tabela
-- ---------------------------------------------------------------------------
create table public.item_category_memory (
  owner_id uuid not null references public.profiles (id) on delete cascade,
  item_key text not null,
  group_name text not null,
  subgroup_name text,
  hits integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (owner_id, item_key),
  constraint item_category_memory_item_key_check check (
    char_length(item_key) between 1 and 200 and item_key = btrim(item_key) and item_key !~ '[[:cntrl:]]'
  ),
  constraint item_category_memory_group_check check (
    char_length(group_name) between 1 and 40 and group_name = app_private.category_name(group_name)
  ),
  constraint item_category_memory_subgroup_check check (
    subgroup_name is null
    or (char_length(subgroup_name) between 1 and 40 and subgroup_name = app_private.category_name(subgroup_name))
  ),
  constraint item_category_memory_hits_check check (hits >= 1)
);

comment on table public.item_category_memory is
  '0019: grupo (sublista) que cada item costuma ter, por conta. Escrita só pelo trigger de list_items dentro da apply_list_ops do dono; leitura pelo dono (item_categories()).';

alter table public.item_category_memory enable row level security;

create policy item_category_memory_select_own on public.item_category_memory
  for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));

revoke all on public.item_category_memory from public, anon, authenticated, service_role;
grant select on public.item_category_memory to authenticated;
-- service_role: só leitura, para a exportação (export_lists).
grant select on public.item_category_memory to service_role;

-- ---------------------------------------------------------------------------
-- 3. Aprendizado: trigger em list_items
-- ---------------------------------------------------------------------------
create function public.list_items_learn_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max_rows constant integer := 2000;
  v_group text;
  v_key text;
  v_inserted boolean;
begin
  -- Só a apply_list_ops do DONO ensina (o link compartilhado liga os dois marcadores).
  if coalesce(current_setting('equilibrio.list_ops', true), '') <> 'on'
     or coalesce(current_setting('equilibrio.shared_ops', true), '') = 'on' then
    return null;
  end if;
  if new.section_id is null or new.deleted_at is not null then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.section_id is not distinct from old.section_id then
    return null; -- não mudou de sublista
  end if;

  -- O nome vem da sublista no banco (mesma conta e mesma lista), nunca do cliente.
  select app_private.category_name(s.name) into v_group
    from public.list_sections s
   where s.id = new.section_id and s.owner_id = new.owner_id and s.list_id = new.list_id;
  v_key := app_private.item_key(new.name);
  if v_group is null or v_key is null then
    return null;
  end if;

  insert into public.item_category_memory as m (owner_id, item_key, group_name, hits, updated_at)
  values (new.owner_id, v_key, v_group, 1, now())
  on conflict (owner_id, item_key) do update
     set subgroup_name = case when m.group_name = excluded.group_name then m.subgroup_name end,
         group_name = excluded.group_name,
         hits = case when m.hits < 2147483647 then m.hits + 1 else m.hits end,
         updated_at = now()
  returning (xmax = 0) into v_inserted;

  -- Teto por conta: só uma linha NOVA pode passar dele.
  if v_inserted and (select count(*) from public.item_category_memory m where m.owner_id = new.owner_id) > c_max_rows then
    delete from public.item_category_memory m
     where m.owner_id = new.owner_id
       and m.item_key in (
         select m2.item_key from public.item_category_memory m2
          where m2.owner_id = new.owner_id
          order by (m2.item_key = v_key) desc, m2.hits desc, m2.updated_at desc, m2.item_key
          offset c_max_rows
       );
  end if;
  return null;
end;
$$;

comment on function public.list_items_learn_category() is
  '0019: item criado numa sublista ou movido para outra => memória item → grupo do dono (hits + 1). Só dentro da apply_list_ops do dono.';

revoke all on function public.list_items_learn_category() from public, anon, authenticated, service_role;

create trigger list_items_learn_category
  after insert or update of section_id on public.list_items
  for each row execute function public.list_items_learn_category();

-- ---------------------------------------------------------------------------
-- 4. Leitura para o front: item_categories()
-- ---------------------------------------------------------------------------
create function public.item_categories()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if not public.is_active_user() then
    raise exception 'item_categories: conta sem acesso' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'itemKey', m.item_key,
             'group', m.group_name,
             'subgroup', m.subgroup_name,
             'hits', m.hits,
             'updatedAt', m.updated_at
           ) order by m.hits desc, m.updated_at desc, m.item_key)
      from public.item_category_memory m
     where m.owner_id = (select auth.uid())
  ), '[]'::jsonb);
end;
$$;

comment on function public.item_categories() is
  '0019: a memória item → grupo da própria conta, para o front guardar em cache. [{itemKey, group, subgroup, hits, updatedAt}], mais usados primeiro.';

revoke all on function public.item_categories() from public, anon, authenticated, service_role;
grant execute on function public.item_categories() to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Semente: o que já está em sublistas (itens e listas fora da lixeira)
--    hits = quantos itens com a mesma chave; grupo = o do item alterado por último.
-- ---------------------------------------------------------------------------
insert into public.item_category_memory (owner_id, item_key, group_name, hits, updated_at)
select x.owner_id, x.k, x.g, x.n, x.ts
  from (
    select i.owner_id,
           app_private.item_key(i.name) as k,
           app_private.category_name(s.name) as g,
           count(*) over w as n,
           max(i.updated_at) over w as ts,
           row_number() over (partition by i.owner_id, app_private.item_key(i.name)
                              order by i.updated_at desc, i.id desc) as rn
      from public.list_items i
      join public.list_sections s on s.id = i.section_id and s.owner_id = i.owner_id and s.deleted_at is null
      join public.shopping_lists l on l.id = i.list_id and l.deleted_at is null
     where i.deleted_at is null
    window w as (partition by i.owner_id, app_private.item_key(i.name))
  ) x
 where x.rn = 1 and x.k is not null and x.g is not null;

delete from public.item_category_memory m
 using (
   select owner_id, item_key,
          row_number() over (partition by owner_id order by hits desc, updated_at desc, item_key) as rn
     from public.item_category_memory
 ) r
 where r.owner_id = m.owner_id and r.item_key = m.item_key and r.rn > 2000;

-- ---------------------------------------------------------------------------
-- 6. Exportação (account.export): itemCategories, o resto igual à 0017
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
