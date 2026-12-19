-- 0008 · Correções da revisão de QA (docs/reviews/p0-p1.md)
-- QA-02: senha provisória não dá acesso a dados de app.
-- QA-05: rotina que exclui cadastros pendentes com mais de 30 dias.
-- QA-06: para contas de admin, o bloqueio conta username + IP (não só username).
-- QA-04: limpeza diária dos dados de IP/navegador que o GoTrue guarda.

-- ---------------------------------------------------------------------------
-- QA-02 · Enquanto a senha provisória (que o admin conhece) não for trocada, a
-- conta não é "ativa" para o RLS. O admin não consegue usar a senha provisória
-- para ler dados do usuário. A troca de senha (account.change_password) usa
-- service_role, então continua funcionando.
-- ---------------------------------------------------------------------------
create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'active' and not p.must_change_password
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'active' and p.role = 'admin' and not p.must_change_password
  );
$$;

-- ---------------------------------------------------------------------------
-- QA-06 · Bloqueio do admin por username + IP.
-- Usuário comum: 5 falhas no username (de qualquer IP) => 15 min (inalterado).
-- Admin: 5 falhas do MESMO IP no username do admin => bloqueia só esse par.
-- Quem só sabe o nome do admin não consegue mais trancá-lo para fora; o admin,
-- de outro IP, entra. O limite de 20 falhas por IP continua valendo para todos.
-- Teto de segurança: 50 falhas no username do admin em 15 min (somando todos os
-- IPs) bloqueiam o username inteiro. Isso limita a força bruta distribuída
-- (muitos IPs) e só tranca o admin diante de um ataque com 10+ IPs.
-- ---------------------------------------------------------------------------
alter table public.login_attempts drop constraint login_attempts_kind_check;
alter table public.login_attempts
  add constraint login_attempts_kind_check check (kind in ('username', 'ip', 'user_ip'));

-- Chave do par username+IP (≤ 63 chars: 30 do username + ':' + 32 do hash).
create function public.login_user_ip_key(p_username text, p_ip_hash text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when public.login_attempt_key('username', p_username) is null or p_ip_hash is null then null
    else left(public.login_attempt_key('username', p_username), 30) || ':' || left(p_ip_hash, 32)
  end;
$$;

-- O username digitado pertence a um admin?
create function public.login_is_admin_username(p_username text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.username = public.login_attempt_key('username', p_username) and p.role = 'admin'
  );
$$;

create or replace function public.login_lock_status(p_username text, p_ip_hash text)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select max(la.locked_until)
  from public.login_attempts la
  where la.locked_until > now()
    and (
      (la.kind = 'ip' and la.key = public.login_attempt_key('ip', p_ip_hash))
      or (la.kind = 'username' and la.key = public.login_attempt_key('username', p_username))
      or (la.kind = 'user_ip' and la.key = public.login_user_ip_key(p_username, p_ip_hash))
    );
$$;

create or replace function public.login_register_failure(p_username text, p_ip_hash text)
returns timestamptz
language plpgsql
set search_path = ''
as $$
begin
  if public.login_is_admin_username(p_username) then
    perform public.login_attempt_bump('user_ip', public.login_user_ip_key(p_username, p_ip_hash), 5);
    perform public.login_attempt_bump('username', public.login_attempt_key('username', p_username), 50);
  else
    perform public.login_attempt_bump('username', public.login_attempt_key('username', p_username), 5);
  end if;
  perform public.login_attempt_bump('ip', public.login_attempt_key('ip', p_ip_hash), 20);
  return public.login_lock_status(p_username, p_ip_hash);
end;
$$;

-- Assinatura antiga (só username) continua, para compatibilidade; a nova
-- também limpa o par username+IP do admin.
create or replace function public.login_register_success(p_username text)
returns void
language sql
set search_path = ''
as $$
  delete from public.login_attempts
  where kind = 'username' and key = public.login_attempt_key('username', p_username);
$$;

create function public.login_register_success(p_username text, p_ip_hash text)
returns void
language sql
set search_path = ''
as $$
  delete from public.login_attempts
  where (kind = 'username' and key = public.login_attempt_key('username', p_username))
     or (kind = 'user_ip' and key = public.login_user_ip_key(p_username, p_ip_hash));
$$;

-- ---------------------------------------------------------------------------
-- QA-05 · Cadastro pendente não aprovado em 30 dias é excluído (Termos/Política).
-- Apaga em auth.users (cascata: profile, mensagens). O evento fica no audit só
-- com o id pseudônimo, igual à exclusão feita pelo usuário.
-- ---------------------------------------------------------------------------
create function public.job_purge_stale_pending()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  with stale as (
    select p.id from public.profiles p
    where p.status = 'pending' and p.created_at < now() - interval '30 days'
  ), logged as (
    insert into public.audit_log (event, target_id)
      select 'account_delete', s.id from stale s
      returning 1
  ), removed as (
    delete from auth.users u where u.id in (select s.id from stale s)
      returning 1
  )
  select count(*) into v_count from removed;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- QA-04 · Dados do próprio GoTrue (fora das nossas tabelas):
--  - auth.audit_log_entries (log técnico do login, com ip_address): apaga > 7 dias;
--  - auth.sessions.ip / user_agent: zerados todo dia (o GoTrue regrava na
--    próxima renovação; ficam guardados por no máximo ~1 dia).
-- Se o projeto não permitir (privilégio/coluna/tabela), a rotina só avisa e
-- segue: nunca quebra o cron. Ver docs/security.md §3.
-- ---------------------------------------------------------------------------
create function public.job_scrub_auth_data()
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_log integer := 0;
  v_sess integer := 0;
  v_result text := '';
begin
  begin
    delete from auth.audit_log_entries where created_at < now() - interval '7 days';
    get diagnostics v_log = row_count;
    v_result := v_result || 'audit_log_entries=' || v_log;
  exception when insufficient_privilege or undefined_table or undefined_column then
    v_result := v_result || 'audit_log_entries=sem_permissao';
    raise notice 'job_scrub_auth_data: sem acesso a auth.audit_log_entries (%)', sqlerrm;
  end;

  begin
    update auth.sessions set ip = null, user_agent = null
      where ip is not null or user_agent is not null;
    get diagnostics v_sess = row_count;
    v_result := v_result || ' sessions=' || v_sess;
  exception when insufficient_privilege or undefined_table or undefined_column then
    v_result := v_result || ' sessions=sem_permissao';
    raise notice 'job_scrub_auth_data: sem acesso a auth.sessions.ip/user_agent (%)', sqlerrm;
  end;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privilégios
-- ---------------------------------------------------------------------------
revoke all on function public.login_user_ip_key(text, text) from public, anon, authenticated;
revoke all on function public.login_is_admin_username(text) from public, anon, authenticated;
revoke all on function public.login_register_success(text, text) from public, anon, authenticated;
grant execute on function public.login_user_ip_key(text, text) to service_role;
grant execute on function public.login_is_admin_username(text) to service_role;
grant execute on function public.login_register_success(text, text) to service_role;

revoke all on function public.job_purge_stale_pending() from public, anon, authenticated, service_role;
revoke all on function public.job_scrub_auth_data() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Agendamento (mesmo padrão idempotente da 0006; UTC)
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;

    perform cron.unschedule(j.jobid)
      from cron.job j
      where j.jobname in ('equilibrio_purge_stale_pending', 'equilibrio_scrub_auth_data');

    perform cron.schedule('equilibrio_purge_stale_pending', '27 3 * * *',
                          'select public.job_purge_stale_pending()');
    perform cron.schedule('equilibrio_scrub_auth_data', '47 3 * * *',
                          'select public.job_scrub_auth_data()');
  else
    raise notice 'pg_cron indisponível: rotinas da 0008 não agendadas (esperado no PGlite).';
  end if;
end;
$$;
