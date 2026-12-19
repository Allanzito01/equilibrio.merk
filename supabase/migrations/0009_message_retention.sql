-- 0009 · Retenção das mensagens ao administrador (princípio de guardar o mínimo)
-- Cada mensagem é apagada 6 meses depois da ÚLTIMA ATIVIDADE: o envio ou a
-- resposta do admin, o que for mais recente. Vale para mensagens anônimas e de
-- usuários. Excluir a conta continua apagando as mensagens na hora (cascata).
-- Política de Privacidade, item 6: "Mensagens ao administrador: 6 meses após a
-- última atividade".

create function public.job_purge_old_messages()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.admin_messages m
  where greatest(m.created_at, coalesce(m.replied_at, m.created_at)) <= now() - interval '6 months';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

comment on function public.job_purge_old_messages() is
  'Rotina diária: apaga mensagens ao administrador 6 meses após a última atividade (envio ou resposta).';

-- Só o cron (postgres) executa.
revoke all on function public.job_purge_old_messages() from public, anon, authenticated, service_role;

-- Agendamento (mesmo padrão idempotente da 0006/0008; UTC)
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;

    perform cron.unschedule(j.jobid)
      from cron.job j
      where j.jobname = 'equilibrio_purge_old_messages';

    perform cron.schedule('equilibrio_purge_old_messages', '57 3 * * *',
                          'select public.job_purge_old_messages()');
  else
    raise notice 'pg_cron indisponível: rotina da 0009 não agendada (esperado no PGlite).';
  end if;
end;
$$;
