-- 0001 · profiles, funções auxiliares e endurecimento de privilégios
-- Fonte: nota "Contrato técnico — Partes 0 e 1".
-- Princípio: PADRÃO NEGAR. Nenhuma tabela/função do schema public fica acessível
-- a anon/authenticated sem GRANT explícito + política RLS explícita.

-- ---------------------------------------------------------------------------
-- 1. Endurecimento: o Supabase concede, por padrão, ALL em tabelas/funções/
--    sequências novas do schema public para anon e authenticated. Revogamos
--    esses defaults para o papel que roda as migrations (postgres). Toda tabela
--    futura (Parte 2+) precisa de GRANT explícito.
-- ---------------------------------------------------------------------------
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. profiles (1:1 com auth.users)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  -- Minúsculo, 3–30, [a-z0-9._-], sem ponto no início/fim e sem "..":
  -- o GoTrue valida o e-mail sintético <username>@users.equilibrio-merk.invalid
  -- com checkmail (RFC 5322 dot-atom), que recusa esses casos.
  username text not null,
  role text not null default 'user',
  status text not null default 'pending',
  must_change_password boolean not null default false,
  last_seen_at timestamptz,
  terms_version text,
  terms_accepted_at timestamptz,
  age_confirmed_at timestamptz,
  responsibility_confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  disabled_reason text,
  constraint profiles_username_key unique (username),
  constraint profiles_username_format check (
    char_length(username) between 3 and 30
    and username ~ '^[a-z0-9_-]+(\.[a-z0-9_-]+)*$'
  ),
  constraint profiles_role_check check (role in ('user', 'admin')),
  constraint profiles_status_check check (status in ('pending', 'active', 'disabled')),
  constraint profiles_disabled_reason_check check (disabled_reason in ('admin', 'inactivity')),
  -- status 'disabled' sempre tem motivo; os demais status nunca têm.
  constraint profiles_disabled_consistency check ((status = 'disabled') = (disabled_reason is not null)),
  constraint profiles_terms_version_len check (char_length(terms_version) <= 20)
);

comment on table public.profiles is
  'Perfil 1:1 com auth.users. Escrita SÓ pelo servidor (service_role/Edge Functions). Usuário lê o próprio; admin ativo lê todos.';

create index profiles_status_last_seen_idx on public.profiles (status, last_seen_at);

-- ---------------------------------------------------------------------------
-- 3. Funções auxiliares (usadas nas políticas RLS desta e das próximas partes)
--    SECURITY DEFINER + search_path vazio: leem profiles sem recursão de RLS
--    e sem risco de sequestro de search_path.
-- ---------------------------------------------------------------------------
create function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'active'
  );
$$;

comment on function public.is_active_user() is
  'true só se o usuário do JWT tem profile com status=active. Use em TODA política de dados de app (Parte 2+).';

create function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'active' and p.role = 'admin'
  );
$$;

comment on function public.is_admin() is
  'true só para admin com status=active. NUNCA usar para liberar conteúdo de listas (Parte 2).';

revoke all on function public.is_active_user() from public, anon, authenticated;
revoke all on function public.is_admin() from public, anon, authenticated;
grant execute on function public.is_active_user() to authenticated, service_role;
grant execute on function public.is_admin() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Trigger: todo usuário novo em auth.users ganha profile 'pending', role 'user'.
--    O username vem do e-mail sintético (fonte autoritativa); metadados enviados
--    pelo cliente são IGNORADOS (não dá para se autopromover a admin).
--    E-mail fora do domínio sintético ou username inválido => a criação falha.
-- ---------------------------------------------------------------------------
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_suffix constant text := '@users.equilibrio-merk.invalid';
  v_email text := lower(new.email);
  v_username text;
begin
  if v_email is null
     or char_length(v_email) <= char_length(v_suffix)
     or right(v_email, char_length(v_suffix)) <> v_suffix then
    raise exception 'cadastro recusado: e-mail fora do domínio sintético'
      using errcode = '22023';
  end if;

  v_username := left(v_email, char_length(v_email) - char_length(v_suffix));

  insert into public.profiles (id, username, role, status)
  values (new.id, v_username, 'user', 'pending');

  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- 5. Guarda (defesa em profundidade): mesmo que alguém conceda UPDATE/INSERT/
--    DELETE por engano, anon/authenticated nunca alteram profiles diretamente.
-- ---------------------------------------------------------------------------
create function public.profiles_block_client_writes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    raise exception 'profiles: alteração direta não permitida'
      using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.profiles_block_client_writes() from public, anon, authenticated;

create trigger profiles_block_client_writes
  before insert or update or delete on public.profiles
  for each row execute function public.profiles_block_client_writes();

-- ---------------------------------------------------------------------------
-- 6. RLS (padrão negar) + grants mínimos
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;

revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
grant all on public.profiles to service_role;

-- Usuário lê o próprio profile (qualquer status: o front precisa ver
-- pending/disabled para encerrar a sessão).
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

-- Admin ATIVO lê todos os profiles.
create policy profiles_select_admin on public.profiles
  for select to authenticated
  using ((select public.is_admin()));

-- Sem políticas de INSERT/UPDATE/DELETE: negado para clientes.

-- ---------------------------------------------------------------------------
-- 7. Revogar sessões (usado por admin.deactivate, account.change_password,
--    create-admin --reset-password). Só service_role.
--    auth.sessions -> auth.refresh_tokens em cascata (schema do GoTrue).
-- ---------------------------------------------------------------------------
create function public.admin_revoke_sessions(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from auth.sessions s where s.user_id = p_user_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.admin_revoke_sessions(uuid) from public, anon, authenticated;
grant execute on function public.admin_revoke_sessions(uuid) to service_role;
