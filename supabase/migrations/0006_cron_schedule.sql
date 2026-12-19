-- 0006 · Agendamento pg_cron (idempotente)
-- No Supabase o pg_cron existe; em ambientes sem a extensão (PGlite nos
-- testes) esta migration só emite um aviso. Horários em UTC
-- (03:17 UTC = 00:17 em São Paulo).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;

    perform cron.unschedule(j.jobid)
      from cron.job j
      where j.jobname in ('equilibrio_disable_inactive', 'equilibrio_purge_audit');

    perform cron.schedule('equilibrio_disable_inactive', '17 3 * * *',
                          'select public.job_disable_inactive()');
    perform cron.schedule('equilibrio_purge_audit', '37 3 * * *',
                          'select public.job_purge_audit()');
  else
    raise notice 'pg_cron indisponível: rotinas não agendadas (esperado no PGlite).';
  end if;
end;
$$;
