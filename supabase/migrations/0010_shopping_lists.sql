-- 0010 · Parte 2: listas, sublistas, itens e histórico de compras
-- Fonte: docs/plano-parte-2.md ("Decisões do dono + Contrato técnico — Parte 2").
--
-- Regras de segurança:
--  - RLS ligado, padrão negar. Políticas: owner_id = auth.uid() AND is_active_user().
--    NENHUMA política usa is_admin(): o admin não lê nem escreve listas.
--  - O cliente nunca escreve direto. A única porta de escrita é a RPC
--    apply_list_ops (0011, SECURITY INVOKER). Os grants de escrita abaixo
--    existem só porque a RPC roda com os privilégios do usuário; o trigger
--    list_guard recusa qualquer escrita de anon/authenticated feita FORA da RPC
--    (a RPC liga o marcador local da transação "equilibrio.list_ops").
--  - Ids são uuid gerados no cliente (criação offline). Dinheiro em centavos.

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
create table public.shopping_lists (
  id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  limit_cents integer,
  position integer not null default 0,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shopping_lists_name_check check (
    char_length(name) between 1 and 60 and name = btrim(name) and name !~ '[[:cntrl:]]'
  ),
  constraint shopping_lists_limit_check check (limit_cents between 0 and 999999999)
);

comment on table public.shopping_lists is
  'Listas de compras. Só o dono (ativo) lê; escrita só pela RPC apply_list_ops. O admin não vê.';

create table public.list_sections (
  id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  list_id uuid not null references public.shopping_lists (id) on delete cascade,
  name text not null,
  position integer not null default 0,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint list_sections_name_check check (
    char_length(name) between 1 and 60 and name = btrim(name) and name !~ '[[:cntrl:]]'
  )
);

comment on table public.list_sections is
  'Sublistas (1 nível). Mesmas regras de acesso de shopping_lists.';

create table public.list_items (
  id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  list_id uuid not null references public.shopping_lists (id) on delete cascade,
  section_id uuid references public.list_sections (id) on delete set null,
  name text not null,
  quantity numeric(10, 3) not null,
  unit text not null,
  price_cents integer,
  checked boolean not null default false,
  position integer not null default 0,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint list_items_name_check check (
    char_length(name) between 1 and 80 and name = btrim(name) and name !~ '[[:cntrl:]]'
  ),
  constraint list_items_quantity_check check (quantity > 0 and quantity <= 9999),
  constraint list_items_unit_check check (
    unit in ('un', 'kg', 'g', 'L', 'ml', 'pacote', 'caixa', 'duzia', 'bandeja')
  ),
  -- Decimal (até 3 casas, pelo numeric(10,3)) só em peso/volume.
  constraint list_items_unit_integer check (unit in ('kg', 'g', 'L', 'ml') or quantity = trunc(quantity)),
  -- Preço POR UNIDADE.
  constraint list_items_price_check check (price_cents between 0 and 99999999)
);

comment on table public.list_items is
  'Itens. Valor da linha = round(quantity * price_cents), meio para cima (app_private.line_cents).';

create table public.purchases (
  id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  list_name text not null,
  finished_at timestamptz not null default now(),
  total_cents bigint not null,
  limit_cents integer,
  items jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint purchases_list_name_check check (char_length(list_name) between 1 and 60),
  constraint purchases_total_check check (total_cents >= 0),
  constraint purchases_limit_check check (limit_cents between 0 and 999999999),
  constraint purchases_items_check check (jsonb_typeof(items) = 'array')
);

comment on table public.purchases is
  'Histórico de compras: retrato imutável gravado por list.finalize. Sem UPDATE; o dono pode apagar.';

create index shopping_lists_owner_idx on public.shopping_lists (owner_id);
create index list_sections_list_idx on public.list_sections (list_id);
create index list_sections_owner_idx on public.list_sections (owner_id);
create index list_items_list_idx on public.list_items (list_id);
create index list_items_section_idx on public.list_items (section_id);
create index list_items_owner_idx on public.list_items (owner_id);
create index purchases_owner_finished_idx on public.purchases (owner_id, finished_at desc);
-- Rotina da lixeira (0012) e trash.empty.
create index shopping_lists_trash_idx on public.shopping_lists (deleted_at) where deleted_at is not null;
create index list_sections_trash_idx on public.list_sections (deleted_at) where deleted_at is not null;
create index list_items_trash_idx on public.list_items (deleted_at) where deleted_at is not null;

-- ---------------------------------------------------------------------------
-- 2. Triggers
-- ---------------------------------------------------------------------------

-- 2.1 Guarda comum (as 4 tabelas):
--  - anon/authenticated só escrevem DENTRO da RPC apply_list_ops;
--  - owner_id e created_at nunca mudam; updated_at = now() a cada UPDATE;
--  - purchases é imutável (sem UPDATE, para ninguém).
-- SECURITY INVOKER de propósito: current_user precisa ser o papel de quem chama.
-- (Ações de FK em cascata rodam como o dono da tabela, não como authenticated.)
create function public.list_guard()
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
    if tg_table_name = 'purchases' then
      raise exception 'purchases: o histórico de compras é imutável'
        using errcode = '42501';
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
  'Guarda das tabelas de listas: escrita do cliente só via apply_list_ops; owner_id fixo; purchases imutável; updated_at.';

-- 2.2 Vínculos: a sublista e o item pertencem ao MESMO dono da lista; o item só
-- aponta para sublista da MESMA lista; list_id nunca muda.
-- Invoker: para authenticated, a lista/sublista de outro dono é invisível (RLS)
-- e a consulta volta vazia => recusa. Para service_role/postgres, a checagem é real.
create function public.list_guard_links()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_owner uuid;
  v_list uuid;
begin
  if tg_op = 'UPDATE' and new.list_id is distinct from old.list_id then
    raise exception 'listas: não é possível mover para outra lista'
      using errcode = '42501';
  end if;

  select l.owner_id into v_owner from public.shopping_lists l where l.id = new.list_id;
  if v_owner is distinct from new.owner_id then
    raise exception 'listas: a lista pertence a outro dono'
      using errcode = '42501';
  end if;

  -- (IF aninhado: list_sections não tem section_id e o PL/pgSQL resolve o campo
  -- mesmo do lado direito de um AND.)
  if tg_table_name = 'list_items' then
    if new.section_id is not null then
      select s.owner_id, s.list_id into v_owner, v_list
        from public.list_sections s where s.id = new.section_id;
      if v_owner is distinct from new.owner_id or v_list is distinct from new.list_id then
        raise exception 'listas: a sublista é de outra lista ou de outro dono'
          using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

comment on function public.list_guard_links() is
  'Guarda de vínculo: sublista/item no mesmo dono da lista; item só em sublista da mesma lista; list_id fixo.';

revoke all on function public.list_guard() from public, anon, authenticated, service_role;
revoke all on function public.list_guard_links() from public, anon, authenticated, service_role;

create trigger shopping_lists_guard before insert or update or delete on public.shopping_lists
  for each row execute function public.list_guard();
create trigger list_sections_guard before insert or update or delete on public.list_sections
  for each row execute function public.list_guard();
create trigger list_items_guard before insert or update or delete on public.list_items
  for each row execute function public.list_guard();
create trigger purchases_guard before insert or update or delete on public.purchases
  for each row execute function public.list_guard();

create trigger list_sections_links before insert or update on public.list_sections
  for each row execute function public.list_guard_links();
create trigger list_items_links before insert or update on public.list_items
  for each row execute function public.list_guard_links();

-- ---------------------------------------------------------------------------
-- 3. RLS (padrão negar) — só o próprio dono, com conta ativa e sem senha
--    provisória (is_active_user, 0008). Nenhuma política para o admin.
-- ---------------------------------------------------------------------------
alter table public.shopping_lists enable row level security;
alter table public.list_sections enable row level security;
alter table public.list_items enable row level security;
alter table public.purchases enable row level security;

create policy shopping_lists_select_own on public.shopping_lists for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy shopping_lists_insert_own on public.shopping_lists for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy shopping_lists_update_own on public.shopping_lists for update to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()))
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy shopping_lists_delete_own on public.shopping_lists for delete to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));

create policy list_sections_select_own on public.list_sections for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy list_sections_insert_own on public.list_sections for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy list_sections_update_own on public.list_sections for update to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()))
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy list_sections_delete_own on public.list_sections for delete to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));

create policy list_items_select_own on public.list_items for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy list_items_insert_own on public.list_items for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy list_items_update_own on public.list_items for update to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()))
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy list_items_delete_own on public.list_items for delete to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));

-- purchases: sem política de UPDATE (e o trigger recusa UPDATE de qualquer um).
create policy purchases_select_own on public.purchases for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy purchases_insert_own on public.purchases for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy purchases_delete_own on public.purchases for delete to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));

-- ---------------------------------------------------------------------------
-- 4. Grants mínimos
--    authenticated: SELECT (leitura direta pelo front) + a escrita que a RPC
--    invoker precisa, sempre filtrada pelo RLS e travada pelo list_guard.
--    service_role: só SELECT (exportação em account.export). A exclusão da
--    conta apaga tudo pela cascata das FKs, que roda como dono da tabela.
-- ---------------------------------------------------------------------------
revoke all on public.shopping_lists, public.list_sections, public.list_items, public.purchases
  from public, anon, authenticated, service_role;

grant select, insert, update, delete on public.shopping_lists to authenticated;
grant select, insert, update, delete on public.list_sections to authenticated;
grant select, insert, update, delete on public.list_items to authenticated;
grant select, insert, delete on public.purchases to authenticated;

grant select on public.shopping_lists, public.list_sections, public.list_items, public.purchases
  to service_role;
