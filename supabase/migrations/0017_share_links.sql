-- 0017 · Parte 4: link compartilhado da lista
-- Contrato: docs/plano-parte-4.md e docs/api.md ("Link compartilhado (Parte 4)").
-- Promessas já publicadas que esta migration cumpre (não podem ser quebradas):
--  - Termos §6: quem recebe o link vê e altera a lista sem conta (marcar, preço,
--    quantidade, incluir, mandar para a lixeira); vale 7 dias ou até finalizar;
--    o dono cancela na hora.
--  - Política §2.3: do link guardamos só o hash do código, a validade e a situação;
--    de quem recebe, o apelido opcional, uma sessão temporária anônima e as
--    alterações (marcadas como do comprador). Excluir a conta apaga os links.
--  - Avisos §5 (aviso-comprador-link).
--
-- Desenho:
--  - share_links: 1 link ativo por lista (D1). O código (32 bytes, base64url) é
--    gerado no servidor pela share.create e devolvido UMA vez; o banco guarda só
--    sha256(código) (D2).
--  - share_sessions: sessão anônima do comprador; o token é gerado pela Edge
--    Function e só o sha256 chega ao banco (D3). Até 5 por link.
--  - O comprador nunca recebe JWT: a Edge Function share (service_role) chama os
--    wrappers public.share_* (o PostgREST só expõe o schema public), que chamam as
--    funções SECURITY DEFINER do app_private. apply_shared_ops aceita só as ops do
--    D4 e só na lista do link.
--  - list_items ganha as marcas do comprador (D6). O dono não grava marca e, quando
--    edita o item, a marca sai (trigger list_items_shopper).
--  - Finalizar expira o link; a lista na lixeira cancela o link (D8).
--  - Rotina diária: links e sessões saem 24 h depois de cancelados/expirados (D11).
--  - Funções novas: revoke explícito de PUBLIC (padrão global da 0013) e grants mínimos.

-- ---------------------------------------------------------------------------
-- 1. Tabelas e colunas
-- ---------------------------------------------------------------------------

-- Para a FK composta (link sempre do mesmo dono da lista).
alter table public.shopping_lists
  add constraint shopping_lists_id_owner_key unique (id, owner_id);

create table public.share_links (
  id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  list_id uuid not null,
  token_hash bytea not null,
  status text not null default 'active',
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  expired_at timestamptz,
  constraint share_links_list_fk foreign key (list_id, owner_id)
    references public.shopping_lists (id, owner_id) on delete cascade,
  constraint share_links_id_owner_key unique (id, owner_id),
  constraint share_links_token_hash_key unique (token_hash),
  constraint share_links_token_hash_len check (octet_length(token_hash) = 32),
  constraint share_links_status_check check (status in ('active', 'cancelled', 'expired')),
  constraint share_links_status_consistency check (
    (status = 'active' and cancelled_at is null and expired_at is null)
    or (status = 'cancelled' and cancelled_at is not null and expired_at is null)
    or (status = 'expired' and expired_at is not null and cancelled_at is null)
  ),
  -- Validade de no máximo 7 dias (Termos §6).
  constraint share_links_expiry_check check (
    expires_at > created_at and expires_at <= created_at + interval '7 days'
  )
);

comment on table public.share_links is
  'Parte 4: link compartilhado da lista. Guarda só sha256 do código (token_hash, sem grant para ninguém), validade e situação. 1 ativo por lista. O admin não vê.';

-- D1: um link ativo por lista.
create unique index share_links_one_active_idx on public.share_links (list_id) where status = 'active';
create index share_links_owner_idx on public.share_links (owner_id, created_at desc);
create index share_links_expiry_idx on public.share_links (expires_at) where status = 'active';
create index share_links_closed_idx on public.share_links (coalesce(cancelled_at, expired_at)) where status <> 'active';

create table public.share_sessions (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null,
  owner_id uuid not null,
  session_hash bytea not null,
  nickname text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint share_sessions_link_fk foreign key (link_id, owner_id)
    references public.share_links (id, owner_id) on delete cascade,
  constraint share_sessions_session_hash_key unique (session_hash),
  constraint share_sessions_session_hash_len check (octet_length(session_hash) = 32),
  constraint share_sessions_nickname_check check (
    nickname is null or (char_length(nickname) between 1 and 30 and nickname = btrim(nickname) and nickname !~ '[[:cntrl:]]')
  )
);

comment on table public.share_sessions is
  'Parte 4: sessão anônima de quem recebeu o link (D3). Guarda só sha256 do token (session_hash, sem grant para ninguém). Até 5 por link; morre com o link.';

create index share_sessions_link_idx on public.share_sessions (link_id);
create index share_sessions_owner_idx on public.share_sessions (owner_id);

-- D6: marca do comprador no item.
alter table public.list_items
  add column shopper_session_id uuid references public.share_sessions (id) on delete set null,
  add column shopper_nickname text,
  add column shopper_marked boolean not null default false,
  add constraint list_items_shopper_nickname_check check (
    shopper_nickname is null or char_length(shopper_nickname) between 1 and 30
  ),
  add constraint list_items_shopper_consistency check (
    shopper_marked or (shopper_session_id is null and shopper_nickname is null)
  );

comment on column public.list_items.shopper_marked is
  'Parte 4 (D6): true = alterado pelo link. Fica mesmo depois que a sessão e o apelido saem (D11).';
comment on column public.list_items.shopper_nickname is
  'Parte 4 (D6): retrato do apelido de quem alterou pelo link (até 30). Sai 24 h depois que o link vence ou é cancelado (D11).';

create index list_items_shopper_session_idx on public.list_items (shopper_session_id)
  where shopper_session_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Triggers
-- ---------------------------------------------------------------------------

-- 2.1 share_links: o cliente só escreve dentro da apply_list_ops (mesmo marcador do
-- list_guard); só a situação muda, e um link cancelado/expirado não volta.
create function public.share_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated')
     and coalesce(current_setting('equilibrio.list_ops', true), '') <> 'on' then
    raise exception 'links: escrita direta não permitida (use apply_list_ops)'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id or new.owner_id is distinct from old.owner_id
       or new.list_id is distinct from old.list_id or new.token_hash is distinct from old.token_hash
       or new.expires_at is distinct from old.expires_at or new.created_at is distinct from old.created_at then
      raise exception 'share_links: só a situação do link pode mudar'
        using errcode = '42501';
    end if;
    if old.status <> 'active' and new.status is distinct from old.status then
      raise exception 'share_links: link cancelado ou expirado não volta a valer'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

comment on function public.share_guard() is
  'Guarda de share_links: escrita do cliente só via apply_list_ops; só status/cancelled_at/expired_at mudam; cancelado/expirado não volta.';

revoke all on function public.share_guard() from public, anon, authenticated, service_role;

create trigger share_links_guard before insert or update or delete on public.share_links
  for each row execute function public.share_guard();

-- 2.2 list_items: marcas do comprador (D6).
--  - Caminho do comprador (apply_shared_ops, SECURITY DEFINER): o marcador
--    equilibrio.shared_ops = 'on' E current_user fora de anon/authenticated (dentro
--    da definer, current_user é o dono da função). A função grava as marcas.
--  - Caminho do dono (apply_list_ops, invoker): o dono nunca grava marca, e
--    qualquer alteração dele no item tira a marca.
--  - Fora das RPCs (FK on delete set null, rotina de retenção, migrations): passa.
--    anon/authenticated fora da RPC já são barrados pelo list_guard.
create function public.list_items_shopper_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('anon', 'authenticated')
     and coalesce(current_setting('equilibrio.shared_ops', true), '') = 'on' then
    return new;
  end if;

  if coalesce(current_setting('equilibrio.list_ops', true), '') = 'on'
     or current_user in ('anon', 'authenticated') then
    new.shopper_session_id := null;
    new.shopper_nickname := null;
    new.shopper_marked := false;
  end if;

  return new;
end;
$$;

comment on function public.list_items_shopper_guard() is
  'Parte 4 (D6): só apply_shared_ops grava as marcas do comprador; alteração do dono (apply_list_ops) tira a marca.';

revoke all on function public.list_items_shopper_guard() from public, anon, authenticated, service_role;

create trigger list_items_shopper before insert or update on public.list_items
  for each row execute function public.list_items_shopper_guard();

-- ---------------------------------------------------------------------------
-- 3. RLS (padrão negar) e grants por coluna
--    O dono (ativo) lê os próprios links e sessões SEM as colunas de hash: não há
--    grant de token_hash/session_hash para nenhum papel do PostgREST (nem
--    service_role). Nenhuma política usa is_admin() (D12).
-- ---------------------------------------------------------------------------
alter table public.share_links enable row level security;
alter table public.share_sessions enable row level security;

create policy share_links_select_own on public.share_links for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy share_links_insert_own on public.share_links for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));
create policy share_links_update_own on public.share_links for update to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()))
  with check (owner_id = (select auth.uid()) and (select public.is_active_user()));

create policy share_sessions_select_own on public.share_sessions for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_active_user()));

revoke all on public.share_links, public.share_sessions from public, anon, authenticated, service_role;

-- authenticated: leitura sem hash; a escrita que a share.create/share.cancel
-- (dentro da apply_list_ops, invoker) precisa, travada pelo share_guard.
grant select (id, owner_id, list_id, status, expires_at, created_at, cancelled_at, expired_at)
  on public.share_links to authenticated;
grant insert (id, owner_id, list_id, token_hash, expires_at) on public.share_links to authenticated;
grant update (status, cancelled_at, expired_at) on public.share_links to authenticated;
grant select (id, link_id, owner_id, nickname, created_at, last_seen_at) on public.share_sessions to authenticated;

-- service_role: só o que a exportação lê (sem hash).
grant select (id, owner_id, list_id, status, expires_at, created_at, cancelled_at, expired_at)
  on public.share_links to service_role;
grant select (id, link_id, owner_id, nickname, created_at, last_seen_at) on public.share_sessions to service_role;

-- ---------------------------------------------------------------------------
-- 4. Auxiliares (app_private)
-- ---------------------------------------------------------------------------

-- Hash vindo da Edge Function: 64 caracteres hex minúsculos (sha256). Outro formato => null.
create function app_private.share_hash(p_hex text)
returns bytea
language sql
immutable
set search_path = ''
as $$
  select case when p_hex ~ '^[0-9a-f]{64}$' then pg_catalog.decode(p_hex, 'hex') end;
$$;

-- Código novo do link (D2): 32 bytes em base64url (43 caracteres).
-- A entropia vem de gen_random_uuid() (pg_strong_random, o CSPRNG do servidor):
-- 3 uuids v4 = 366 bits aleatórios, condensados por sha256 em 32 bytes. Não usa
-- pgcrypto (o PGlite dos testes não tem; o Supabase não precisa).
create function app_private.share_new_code()
returns text
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.translate(
           pg_catalog.rtrim(pg_catalog.encode(pg_catalog.sha256(
             pg_catalog.uuid_send(pg_catalog.gen_random_uuid())
             || pg_catalog.uuid_send(pg_catalog.gen_random_uuid())
             || pg_catalog.uuid_send(pg_catalog.gen_random_uuid())
           ), 'base64'), '='),
           '+/', '-_');
$$;

-- Encerra o link ativo da lista (invoker: o RLS do dono vale). p_finalize = true
-- => 'expired' na hora (D8); senão 'cancelled' (ou 'expired', se já tinha vencido).
create function app_private.share_close(p_list uuid, p_finalize boolean)
returns integer
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_rows integer;
begin
  update public.share_links s
     set status = case when p_finalize or s.expires_at <= now() then 'expired' else 'cancelled' end,
         cancelled_at = case when p_finalize or s.expires_at <= now() then null else now() end,
         expired_at = case when p_finalize or s.expires_at <= now() then least(now(), s.expires_at) end
   where s.list_id = p_list and s.status = 'active';
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

-- D10: no máximo 20 links por dia por conta. Ponte SECURITY DEFINER estreita, como
-- a list_ops_rate_hit (0013): sem parâmetros, só a própria conta (auth.uid()).
-- É chamada dentro do bloco do lote: se a share.create falhar, a contagem é desfeita.
create function app_private.share_create_rate_hit()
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
  return public.rate_limit_hit('share_create', v_uid::text, 20, 86400);
end;
$$;

comment on function app_private.share_create_rate_hit() is
  'Parte 4 (D10): conta 1 link gerado pela própria conta; false acima de 20 por dia.';

revoke all on function app_private.share_hash(text) from public, anon, authenticated, service_role;
revoke all on function app_private.share_new_code() from public, anon, authenticated, service_role;
revoke all on function app_private.share_close(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function app_private.share_create_rate_hit() from public, anon, authenticated, service_role;
grant execute on function app_private.share_new_code() to authenticated;
grant execute on function app_private.share_close(uuid, boolean) to authenticated;
grant execute on function app_private.share_create_rate_hit() to authenticated;

-- ---------------------------------------------------------------------------
-- 5. A RPC do dono: share.create / share.cancel; finalizar expira o link e mandar a
--    lista para a lixeira cancela o link. O resto é igual à 0016.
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

          -- Parte 4 (D8): finalizar (reaproveitar ou encerrar) expira o link na hora.
          v_spent := v_spent + app_private.share_close(v_id, true);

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
  'Única escrita das listas, mercados e links do dono (Partes 2 a 4). SECURITY INVOKER (RLS do usuário). 1–200 ops numa transação (share.create sozinha); até 3000 linhas por lote (batch_too_large) e 60 lotes/min por conta. Contrato: docs/api.md.';

revoke all on function public.apply_list_ops(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_list_ops(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Leitura do dono: share_status(list_id) — SECURITY INVOKER (RLS do dono)
--    O link mais recente da lista (o ativo primeiro): validade, situação, quantas
--    sessões e os apelidos. null se a lista não tem link (ou não é da conta).
-- ---------------------------------------------------------------------------
create function public.share_status(list_id uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_out jsonb;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'share_status: conta sem acesso' using errcode = '42501';
  end if;
  if share_status.list_id is null then
    raise exception 'share_status: informe a lista' using errcode = '22023';
  end if;

  select jsonb_build_object(
           'id', x.id,
           'status', x.eff_status,
           'expiresAt', x.expires_at,
           'createdAt', x.created_at,
           'cancelledAt', x.cancelled_at,
           'expiredAt', case when x.eff_status = 'expired' then coalesce(x.expired_at, x.expires_at) end,
           -- Sessões só contam enquanto o link vale (depois disso estão mortas, D3).
           'sessions', case when x.eff_status = 'active' then (
             select count(*) from public.share_sessions ss where ss.link_id = x.id) else 0 end,
           'devices', case when x.eff_status = 'active' then coalesce((
             select jsonb_agg(jsonb_build_object(
                      'nickname', ss.nickname,
                      'createdAt', ss.created_at,
                      'lastSeenAt', ss.last_seen_at
                    ) order by ss.created_at, ss.id)
               from public.share_sessions ss where ss.link_id = x.id), '[]'::jsonb) else '[]'::jsonb end
         )
    into v_out
    from (
      select s.id, s.expires_at, s.created_at, s.cancelled_at, s.expired_at,
             case when s.status = 'active' and s.expires_at <= now() then 'expired' else s.status end as eff_status
        from public.share_links s
        join public.shopping_lists l on l.id = s.list_id
       where s.list_id = share_status.list_id
       order by (s.status = 'active') desc, s.created_at desc, s.id desc
       limit 1
    ) x;

  return v_out;
end;
$$;

comment on function public.share_status(uuid) is
  'Parte 4: situação do link da lista (validade, situação, sessões e apelidos), sem hash. SECURITY INVOKER; null sem link.';

revoke all on function public.share_status(uuid) from public, anon, authenticated, service_role;
grant execute on function public.share_status(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Lado do comprador (só a Edge Function share, com service_role)
--    Tudo SECURITY DEFINER com search_path vazio, no app_private (fora do
--    PostgREST). O hash do código e o do token chegam prontos da Edge Function.
-- ---------------------------------------------------------------------------

-- Sessão válida => link ativo e no prazo, lista fora da lixeira e dono ativo.
-- Qualquer outro caso some (o chamador responde share_expired, sem dizer o motivo).
create function app_private.share_session_lookup(p_session_hash text)
returns table (session_id uuid, link_id uuid, owner_id uuid, list_id uuid, nickname text, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, l.id, l.owner_id, l.list_id, s.nickname, l.expires_at
    from public.share_sessions s
    join public.share_links l on l.id = s.link_id
    join public.shopping_lists sl on sl.id = l.list_id
    join public.profiles p on p.id = l.owner_id
   where s.session_hash = app_private.share_hash(p_session_hash)
     and l.status = 'active'
     and l.expires_at > now()
     and sl.deleted_at is null
     and p.status = 'active';
$$;

-- share.open: cria a sessão do comprador (D3).
--  - Freio GLOBAL de códigos inválidos (D10): 200 por hora no sistema todo. Acima
--    disso ninguém abre link novo até a janela virar (quem já tem sessão segue).
--  - Código inexistente, cancelado, expirado, lista na lixeira ou dono inativo:
--    a MESMA resposta (share_expired, "Este link não vale mais.").
--  - Até 5 sessões por link (share_full).
create function app_private.share_open(p_code_hash text, p_session_hash text, p_nickname text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_bad_max constant integer := 200;
  v_code bytea := app_private.share_hash(p_code_hash);
  v_session bytea := app_private.share_hash(p_session_hash);
  v_link uuid;
  v_owner uuid;
  v_expires timestamptz;
  v_hits integer;
  v_start timestamptz;
  v_count integer;
  v_nick text;
begin
  if v_session is null then
    return app_private.lo_error('invalid_input', 'Dados inválidos.', null);
  end if;

  select r.hits, r.window_start into v_hits, v_start
    from public.rate_limits r where r.bucket = 'share_open_bad' and r.key = 'all';
  if v_hits >= c_bad_max and v_start > now() - interval '1 hour' then
    return app_private.lo_error('rate_limited', 'Muitas tentativas agora. Tente de novo em alguns minutos.', null);
  end if;

  -- Apelido opcional: tira marcas invisíveis (direção/formatação), junta espaços,
  -- vazio => null, até 30 caracteres (mesma normalização dos nomes).
  begin
    v_nick := app_private.lo_note(
      jsonb_build_object('n', pg_catalog.regexp_replace(p_nickname,
        '[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]', '', 'g')),
      'n', 30);
  exception when sqlstate 'EQ400' then
    return app_private.lo_error('invalid_input', 'O apelido aceita até 30 caracteres.', null);
  end;

  select l.id, l.owner_id, l.expires_at into v_link, v_owner, v_expires
    from public.share_links l
    join public.shopping_lists sl on sl.id = l.list_id
    join public.profiles p on p.id = l.owner_id
   where v_code is not null
     and l.token_hash = v_code
     and l.status = 'active'
     and l.expires_at > now()
     and sl.deleted_at is null
     and p.status = 'active'
   for update of l;
  if v_link is null then
    perform public.rate_limit_hit('share_open_bad', 'all', c_bad_max, 3600);
    return app_private.lo_error('share_expired', 'Este link não vale mais.', null);
  end if;

  select count(*) into v_count from public.share_sessions s where s.link_id = v_link;
  if v_count >= 5 then
    return app_private.lo_error('share_full', 'Este link já foi aberto em muitos aparelhos.', null);
  end if;

  insert into public.share_sessions (link_id, owner_id, session_hash, nickname)
  values (v_link, v_owner, v_session, v_nick);

  return jsonb_build_object('ok', true, 'expiresAt', v_expires);
end;
$$;

-- share.read: o que o comprador vê (D5). Nunca histórico, mercados do dono, último
-- preço ou outras listas; itens da lixeira ficam de fora. Até 60 leituras/min por sessão.
create function app_private.share_read(p_session_hash text)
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
               'position', i.position,
               'updatedAt', i.updated_at
             ) order by i.position, i.created_at, i.id)
        from public.list_items i
       where i.list_id = v_s.list_id and i.deleted_at is null
    ), '[]'::jsonb)
  );
end;
$$;

-- share.leave: apaga a própria sessão (libera a vaga). Idempotente; não revela nada.
create function app_private.share_leave(p_session_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from public.share_sessions s where s.session_hash = app_private.share_hash(p_session_hash);
  return jsonb_build_object('ok', true);
end;
$$;

-- apply_shared_ops: as ops do comprador (D4), no mesmo envelope da apply_list_ops.
--  - Só item.create, item.update (checked, priceCents, quantity, unit, name,
--    sectionId da mesma lista) e item.delete (lixeira), e só na lista do link.
--    Qualquer outra op conhecida => forbidden; desconhecida => invalid_input.
--  - Item ou sublista de outra lista => not_found (igual a um id que não existe).
--  - Mesmos tetos da Parte 2 (300 itens por lista, 5000 por conta do dono, 3000
--    linhas e 200 ops por lote) e 60 lotes por minuto por SESSÃO.
--  - Grava as marcas do D6 e usa o mesmo marcador do list_guard (mais o
--    equilibrio.shared_ops, que o trigger list_items_shopper reconhece).
--  - Lock do mesmo dono da apply_list_ops: o lote do comprador e o do dono não se
--    cruzam, e um cancelamento do dono vale na hora (a sessão é conferida de novo
--    depois do lock).
create function app_private.apply_shared_ops(p_session_hash text, ops jsonb)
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
               shopper_session_id = v_s.session_id,
               shopper_nickname = v_s.nickname,
               shopper_marked = true
         where i.id = v_id and i.list_id = v_s.list_id;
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
  'Parte 4: ops de quem recebeu o link (só item.create/update/delete na lista do link), no envelope da apply_list_ops + share_expired. SECURITY DEFINER; só service_role (Edge Function share).';

revoke all on function app_private.share_session_lookup(text) from public, anon, authenticated, service_role;
revoke all on function app_private.share_open(text, text, text) from public, anon, authenticated, service_role;
revoke all on function app_private.share_read(text) from public, anon, authenticated, service_role;
revoke all on function app_private.share_leave(text) from public, anon, authenticated, service_role;
revoke all on function app_private.apply_shared_ops(text, jsonb) from public, anon, authenticated, service_role;
grant execute on function app_private.share_open(text, text, text) to service_role;
grant execute on function app_private.share_read(text) to service_role;
grant execute on function app_private.share_leave(text) to service_role;
grant execute on function app_private.apply_shared_ops(text, jsonb) to service_role;

-- Wrappers no public: o PostgREST só expõe o schema public (config.toml), e a Edge
-- Function chama /rest/v1/rpc/<nome>. Invoker, só service_role; a lógica e o
-- SECURITY DEFINER ficam no app_private.
create function public.share_open(p_code_hash text, p_session_hash text, p_nickname text)
returns jsonb
language sql
volatile
set search_path = ''
as $$ select app_private.share_open(p_code_hash, p_session_hash, p_nickname); $$;

create function public.share_read(p_session_hash text)
returns jsonb
language sql
volatile
set search_path = ''
as $$ select app_private.share_read(p_session_hash); $$;

create function public.share_ops(p_session_hash text, p_ops jsonb)
returns jsonb
language sql
volatile
set search_path = ''
as $$ select app_private.apply_shared_ops(p_session_hash, p_ops); $$;

create function public.share_leave(p_session_hash text)
returns jsonb
language sql
volatile
set search_path = ''
as $$ select app_private.share_leave(p_session_hash); $$;

revoke all on function public.share_open(text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.share_read(text) from public, anon, authenticated, service_role;
revoke all on function public.share_ops(text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.share_leave(text) from public, anon, authenticated, service_role;
grant execute on function public.share_open(text, text, text) to service_role;
grant execute on function public.share_read(text) to service_role;
grant execute on function public.share_ops(text, jsonb) to service_role;
grant execute on function public.share_leave(text) to service_role;

-- ---------------------------------------------------------------------------
-- 8. Retenção (D11): rotina diária
--    1. link vencido pela data vira 'expired';
--    2. itens alterados pelo link perdem o apelido (a marca fica em shopper_marked);
--    3. links (e sessões, por cascata) saem 24 h depois de cancelados ou expirados.
--    Roda como postgres (pg_cron): o RLS e os guards de cliente não se aplicam.
-- ---------------------------------------------------------------------------
create function public.job_purge_share_links()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_links integer;
begin
  update public.share_links l
     set status = 'expired', expired_at = l.expires_at
   where l.status = 'active' and l.expires_at <= now();

  update public.list_items i
     set shopper_nickname = null
   where i.shopper_nickname is not null
     and i.list_id in (
       select l.list_id from public.share_links l
        where l.status <> 'active' and coalesce(l.cancelled_at, l.expired_at) <= now() - interval '24 hours'
     )
     and (i.shopper_session_id is null or i.shopper_session_id in (
       select s.id from public.share_sessions s
         join public.share_links l on l.id = s.link_id
        where l.status <> 'active' and coalesce(l.cancelled_at, l.expired_at) <= now() - interval '24 hours'
     ));

  delete from public.share_links l
   where l.status <> 'active' and coalesce(l.cancelled_at, l.expired_at) <= now() - interval '24 hours';
  get diagnostics v_links = row_count;
  return v_links;
end;
$$;

comment on function public.job_purge_share_links() is
  'Rotina diária (Parte 4, D11): marca links vencidos, tira o apelido dos itens e apaga links e sessões 24 h depois de cancelados ou expirados.';

revoke all on function public.job_purge_share_links() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Exportação (account.export): formato 1, só campos novos.
--    items[].shopperMarked/shopperNickname e shareLinks (validade, situação e
--    quantas sessões), SEM hash e sem token.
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
    ), '[]'::jsonb)
  );
$$;

comment on function public.export_lists(uuid) is
  'Exportação LGPD das listas, compras, mercados, preços pagos e links de um usuário (account.export). Só service_role.';

revoke all on function public.export_lists(uuid) from public, anon, authenticated, service_role;
grant execute on function public.export_lists(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 10. Agendamento (mesmo padrão idempotente da 0006/0008/0009/0012; UTC)
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;

    perform cron.unschedule(j.jobid)
      from cron.job j
      where j.jobname = 'equilibrio_purge_share_links';

    perform cron.schedule('equilibrio_purge_share_links', '17 4 * * *',
                          'select public.job_purge_share_links()');
  else
    raise notice 'pg_cron indisponível: rotina da 0017 não agendada (esperado no PGlite).';
  end if;
end;
$$;
