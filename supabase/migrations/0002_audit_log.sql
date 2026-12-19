-- 0002 · audit_log (histórico de segurança)
-- Retenção: 6 meses (job em 0005/0006).
-- LGPD (docs/legal/politica-privacidade.md, itens 6 e 7): ao excluir a conta, os
-- registros podem permanecer até completar 6 meses guardando só ids
-- pseudônimos (actor_id/target_id) e ip_hash — SEM username. Por isso
-- actor_id/target_id NÃO têm FK: sobrevivem à exclusão sem apontar para nome.

create table public.audit_log (
  id bigint generated always as identity primary key,
  event text not null,
  actor_id uuid,
  target_id uuid,
  -- SHA-256 (hex) do IP com sal secreto, calculado na Edge Function.
  ip_hash text,
  created_at timestamptz not null default now(),
  constraint audit_log_event_check check (event in (
    'login_ok', 'login_fail', 'lockout', 'register', 'activate', 'deactivate',
    'temp_password', 'password_change', 'account_delete', 'data_export',
    'inactivity_disable'
  )),
  constraint audit_log_ip_hash_format check (ip_hash ~ '^[0-9a-f]{64}$')
);

comment on table public.audit_log is
  'Eventos de segurança. Sem username/IP em claro. Inserção só pelo servidor; leitura só admin ativo; imutável; retenção 6 meses.';

create index audit_log_created_at_idx on public.audit_log (created_at desc);
create index audit_log_target_idx on public.audit_log (target_id, created_at desc);

-- Imutável: nenhum UPDATE (nem do servidor). DELETE só por retenção/servidor.
create function public.audit_log_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_log é somente-inclusão' using errcode = '42501';
end;
$$;

revoke all on function public.audit_log_immutable() from public, anon, authenticated;

create trigger audit_log_immutable
  before update on public.audit_log
  for each row execute function public.audit_log_immutable();

alter table public.audit_log enable row level security;

revoke all on public.audit_log from public, anon, authenticated;
grant select on public.audit_log to authenticated;
grant select, insert, delete on public.audit_log to service_role;

create policy audit_log_select_admin on public.audit_log
  for select to authenticated
  using ((select public.is_admin()));
