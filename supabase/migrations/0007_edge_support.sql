-- 0007 · Suporte às Edge Functions (Parte 1)
-- Tudo aqui é executável SÓ por service_role (Edge Functions), exceto o hook,
-- que só o supabase_auth_admin (GoTrue) executa.

-- ---------------------------------------------------------------------------
-- 1. Limite de requisições por janela fixa (cadastro e contato por IP/usuário)
-- ---------------------------------------------------------------------------
create table public.rate_limits (
  bucket text not null,
  key text not null,
  window_start timestamptz not null default now(),
  hits integer not null default 0,
  primary key (bucket, key),
  constraint rate_limits_bucket_len check (char_length(bucket) between 1 and 40),
  constraint rate_limits_key_len check (char_length(key) between 1 and 64),
  constraint rate_limits_hits_check check (hits >= 0)
);

comment on table public.rate_limits is 'Contadores de limite por janela. Só service_role.';

alter table public.rate_limits enable row level security;
revoke all on public.rate_limits from public, anon, authenticated;
grant all on public.rate_limits to service_role;

-- Conta 1 uso; true = permitido, false = estourou o limite da janela.
create function public.rate_limit_hit(p_bucket text, p_key text, p_max integer, p_window_seconds integer)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_hits integer;
begin
  if p_bucket is null or p_key is null or p_max < 1 or p_window_seconds < 1 then
    raise exception 'rate_limit_hit: parâmetros inválidos' using errcode = '22023';
  end if;

  insert into public.rate_limits as rl (bucket, key, window_start, hits)
  values (p_bucket, left(p_key, 64), now(), 1)
  on conflict (bucket, key) do update
    set hits = case
                 when rl.window_start <= now() - make_interval(secs => p_window_seconds) then 1
                 else rl.hits + 1
               end,
        window_start = case
                 when rl.window_start <= now() - make_interval(secs => p_window_seconds) then now()
                 else rl.window_start
               end
  returning hits into v_hits;

  return v_hits <= p_max;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Teto de cadastros pendentes
-- ---------------------------------------------------------------------------
create function public.count_pending_profiles()
returns integer
language sql
stable
set search_path = ''
as $$
  select count(*)::integer from public.profiles where status = 'pending';
$$;

-- ---------------------------------------------------------------------------
-- 3. Encerrar as OUTRAS sessões (troca de senha mantém a sessão atual)
-- ---------------------------------------------------------------------------
create function public.admin_revoke_other_sessions(p_user_id uuid, p_keep_session_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from auth.sessions s
  where s.user_id = p_user_id
    and (p_keep_session_id is null or s.id <> p_keep_session_id);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Feeds do painel do admin (junta username; nunca conteúdo de listas)
-- ---------------------------------------------------------------------------
create function public.admin_audit_feed(p_limit integer, p_before bigint)
returns table (
  id bigint, event text, actor_id uuid, target_id uuid, ip_hash text, created_at timestamptz,
  actor_username text, target_username text, target_role text
)
language sql
stable
set search_path = ''
as $$
  select a.id, a.event, a.actor_id, a.target_id, a.ip_hash, a.created_at,
         pa.username, pt.username, pt.role
    from public.audit_log a
    left join public.profiles pa on pa.id = a.actor_id
    left join public.profiles pt on pt.id = a.target_id
   where p_before is null or a.id < p_before
   order by a.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

create function public.admin_messages_feed(p_limit integer)
returns table (
  id uuid, nickname text, message text, status text, reply text, replied_at timestamptz,
  created_at timestamptz, sender_username text
)
language sql
stable
set search_path = ''
as $$
  select m.id, m.nickname, m.message, m.status, m.reply, m.replied_at, m.created_at, p.username
    from public.admin_messages m
    left join public.profiles p on p.id = m.sender_id
   order by m.created_at desc
   limit least(greatest(coalesce(p_limit, 200), 1), 500);
$$;

-- ---------------------------------------------------------------------------
-- 5. Hook "Custom Access Token" do GoTrue (ligar em config.toml / painel)
--    Roda a cada emissão de token (login E renovação):
--    - conta que não está 'active' NÃO recebe token, nem chamando o GoTrue
--      direto com a anon key (o hook roda depois de conferir a senha);
--    - registra last_seen_at (no máx. 1x/hora) para a rotina de inatividade
--      enxergar quem usa o app só renovando a sessão.
-- ---------------------------------------------------------------------------
create function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (event ->> 'user_id')::uuid;
  v_status text;
begin
  select p.status into v_status from public.profiles p where p.id = v_user;

  if v_status is distinct from 'active' then
    return jsonb_build_object(
      'error', jsonb_build_object('http_code', 403, 'message', 'account_not_active')
    );
  end if;

  update public.profiles
     set last_seen_at = now()
   where id = v_user
     and (last_seen_at is null or last_seen_at < now() - interval '1 hour');

  return jsonb_build_object('claims', event -> 'claims');
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Retenção: também limpa rate_limits velhos
-- ---------------------------------------------------------------------------
create or replace function public.job_purge_audit()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.audit_log where created_at < now() - interval '6 months';
  get diagnostics v_count = row_count;

  delete from public.login_attempts
    where updated_at < now() - interval '1 day'
      and (locked_until is null or locked_until < now());

  delete from public.rate_limits where window_start < now() - interval '2 days';

  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Privilégios
-- ---------------------------------------------------------------------------
revoke all on function public.rate_limit_hit(text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.count_pending_profiles() from public, anon, authenticated;
revoke all on function public.admin_revoke_other_sessions(uuid, uuid) from public, anon, authenticated;
revoke all on function public.admin_audit_feed(integer, bigint) from public, anon, authenticated;
revoke all on function public.admin_messages_feed(integer) from public, anon, authenticated;
revoke all on function public.custom_access_token_hook(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.job_purge_audit() from public, anon, authenticated, service_role;

grant execute on function public.rate_limit_hit(text, text, integer, integer) to service_role;
grant execute on function public.count_pending_profiles() to service_role;
grant execute on function public.admin_revoke_other_sessions(uuid, uuid) to service_role;
grant execute on function public.admin_audit_feed(integer, bigint) to service_role;
grant execute on function public.admin_messages_feed(integer) to service_role;

grant usage on schema public to supabase_auth_admin;
grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;
