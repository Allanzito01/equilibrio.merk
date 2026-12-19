-- 0005 · Rotinas agendadas (o agendamento fica em 0006, via pg_cron)
-- Executáveis só pelo dono (postgres, que é quem o pg_cron usa).

-- Desativa contas 'active' de role 'user' sem acesso há 3 meses.
-- Não apaga dados. Revoga sessões e registra 'inactivity_disable'.
-- Admins NÃO são desativados por inatividade (decisão documentada em
-- docs/security.md: evitaria trancar o único admin; ele se recupera só pelo script).
create function public.job_disable_inactive()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  with disabled as (
    update public.profiles p
      set status = 'disabled', disabled_reason = 'inactivity'
      where p.status = 'active'
        and p.role = 'user'
        and coalesce(p.last_seen_at, p.created_at) < now() - interval '3 months'
      returning p.id
  ), revoked as (
    delete from auth.sessions s
      where s.user_id in (select d.id from disabled d)
      returning 1
  ), logged as (
    insert into public.audit_log (event, target_id)
      select 'inactivity_disable', d.id from disabled d
      returning 1
  )
  select count(*) into v_count from disabled;

  return v_count;
end;
$$;

-- Retenção: apaga audit_log com mais de 6 meses e contadores de login velhos.
create function public.job_purge_audit()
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

  return v_count;
end;
$$;

revoke all on function public.job_disable_inactive() from public, anon, authenticated, service_role;
revoke all on function public.job_purge_audit() from public, anon, authenticated, service_role;
