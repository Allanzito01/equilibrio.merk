-- 0003 · login_attempts (bloqueio por força bruta)
-- Regra: 5 falhas no mesmo username em 15 min => bloqueio de 15 min.
--        20 falhas do mesmo ip_hash em 15 min => bloqueio de 15 min.
-- Acesso: SÓ service_role (Edge Function login). Clientes: negado.

create table public.login_attempts (
  kind text not null,
  key text not null,
  failures integer not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  primary key (kind, key),
  constraint login_attempts_kind_check check (kind in ('username', 'ip')),
  constraint login_attempts_key_len check (char_length(key) between 1 and 64),
  constraint login_attempts_failures_check check (failures >= 0)
);

comment on table public.login_attempts is
  'Contadores de falha de login por username e por ip_hash. Só service_role.';

alter table public.login_attempts enable row level security;
revoke all on public.login_attempts from public, anon, authenticated;
grant all on public.login_attempts to service_role;
-- Sem políticas: clientes não leem nem escrevem.

-- Normaliza a chave (username vem do usuário: corta e põe em minúsculas).
create function public.login_attempt_key(p_kind text, p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_value is null or btrim(p_value) = '' then null
    when p_kind = 'username' then left(lower(btrim(p_value)), 64)
    else left(p_value, 64)
  end;
$$;

-- Registra 1 falha numa chave; aplica janela/bloqueio.
create function public.login_attempt_bump(p_kind text, p_key text, p_max integer)
returns void
language plpgsql
set search_path = ''
as $$
declare
  r public.login_attempts%rowtype;
begin
  if p_key is null then
    return;
  end if;

  insert into public.login_attempts (kind, key, failures, window_started_at)
  values (p_kind, p_key, 0, now())
  on conflict (kind, key) do nothing;

  select * into r from public.login_attempts
  where kind = p_kind and key = p_key
  for update;

  if r.locked_until is not null and r.locked_until > now() then
    -- Já bloqueado: conta a falha, mas NÃO estende o bloqueio.
    update public.login_attempts
      set failures = r.failures + 1, updated_at = now()
      where kind = p_kind and key = p_key;
    return;
  end if;

  if r.locked_until is not null or r.window_started_at <= now() - interval '15 minutes' then
    -- Bloqueio expirado ou janela vencida: recomeça a contagem.
    r.failures := 0;
    r.window_started_at := now();
    r.locked_until := null;
  end if;

  r.failures := r.failures + 1;
  if r.failures >= p_max then
    r.locked_until := now() + interval '15 minutes';
  end if;

  update public.login_attempts
    set failures = r.failures,
        window_started_at = r.window_started_at,
        locked_until = r.locked_until,
        updated_at = now()
    where kind = p_kind and key = p_key;
end;
$$;

-- Bloqueio vigente (maior locked_until futuro) para username OU ip_hash; null = livre.
create function public.login_lock_status(p_username text, p_ip_hash text)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select max(la.locked_until)
  from public.login_attempts la
  where la.locked_until > now()
    and (
      (la.kind = 'username' and la.key = public.login_attempt_key('username', p_username))
      or (la.kind = 'ip' and la.key = public.login_attempt_key('ip', p_ip_hash))
    );
$$;

-- Registra falha (username + IP) e devolve o bloqueio vigente (null = livre).
create function public.login_register_failure(p_username text, p_ip_hash text)
returns timestamptz
language plpgsql
set search_path = ''
as $$
begin
  perform public.login_attempt_bump('username', public.login_attempt_key('username', p_username), 5);
  perform public.login_attempt_bump('ip', public.login_attempt_key('ip', p_ip_hash), 20);
  return public.login_lock_status(p_username, p_ip_hash);
end;
$$;

-- Login correto: zera o contador do username (o do IP expira sozinho).
create function public.login_register_success(p_username text)
returns void
language sql
set search_path = ''
as $$
  delete from public.login_attempts
  where kind = 'username' and key = public.login_attempt_key('username', p_username);
$$;

revoke all on function public.login_attempt_key(text, text) from public, anon, authenticated;
revoke all on function public.login_attempt_bump(text, text, integer) from public, anon, authenticated;
revoke all on function public.login_lock_status(text, text) from public, anon, authenticated;
revoke all on function public.login_register_failure(text, text) from public, anon, authenticated;
revoke all on function public.login_register_success(text) from public, anon, authenticated;
grant execute on function public.login_attempt_key(text, text) to service_role;
grant execute on function public.login_attempt_bump(text, text, integer) to service_role;
grant execute on function public.login_lock_status(text, text) to service_role;
grant execute on function public.login_register_failure(text, text) to service_role;
grant execute on function public.login_register_success(text) to service_role;
