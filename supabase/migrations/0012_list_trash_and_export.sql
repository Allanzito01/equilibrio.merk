-- 0012 · Parte 2: lixeira de 30 dias (rotina diária) e exportação das listas
-- Política de Privacidade, item 6: "Itens, sublistas e listas na lixeira:
-- apagados de vez 30 dias depois" e "Histórico de compras: enquanto a conta
-- existir; você pode apagar cada compra".

-- ---------------------------------------------------------------------------
-- 1. Rotina diária: apaga de vez o que está na lixeira há mais de 30 dias.
--    Ordem: itens, sublistas, listas (a lista apagada leva os filhos por cascata).
--    Roda como postgres (pg_cron): o RLS e o list_guard não se aplicam.
-- ---------------------------------------------------------------------------
create function public.job_purge_list_trash()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_items integer;
  v_sections integer;
  v_lists integer;
begin
  delete from public.list_items where deleted_at < now() - interval '30 days';
  get diagnostics v_items = row_count;
  delete from public.list_sections where deleted_at < now() - interval '30 days';
  get diagnostics v_sections = row_count;
  delete from public.shopping_lists where deleted_at < now() - interval '30 days';
  get diagnostics v_lists = row_count;
  return v_items + v_sections + v_lists;
end;
$$;

comment on function public.job_purge_list_trash() is
  'Rotina diária: apaga de vez itens, sublistas e listas que estão na lixeira há mais de 30 dias.';

revoke all on function public.job_purge_list_trash() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Exportação (account.export, Edge Function com service_role).
--    Uma chamada só devolve tudo, sem o teto de linhas do PostgREST:
--    listas (com sublistas e itens, inclusive os da lixeira) e compras.
-- ---------------------------------------------------------------------------
create function public.export_lists(p_owner uuid)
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
                          'updatedAt', i.updated_at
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
               'items', p.items
             ) order by p.finished_at desc, p.id)
        from public.purchases p where p.owner_id = p_owner
    ), '[]'::jsonb)
  );
$$;

comment on function public.export_lists(uuid) is
  'Exportação LGPD das listas de um usuário (account.export). Só service_role.';

revoke all on function public.export_lists(uuid) from public, anon, authenticated, service_role;
grant execute on function public.export_lists(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Agendamento (mesmo padrão idempotente da 0006/0008/0009; UTC)
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;

    perform cron.unschedule(j.jobid)
      from cron.job j
      where j.jobname = 'equilibrio_purge_list_trash';

    perform cron.schedule('equilibrio_purge_list_trash', '7 4 * * *',
                          'select public.job_purge_list_trash()');
  else
    raise notice 'pg_cron indisponível: rotina da 0012 não agendada (esperado no PGlite).';
  end if;
end;
$$;
