-- 0004 · admin_messages ("Fale com o administrador")
-- Inserção só pelo servidor (Edge Function contact: honeypot + limite por IP),
-- inclusive de anônimos. Usuário logado lê as próprias; admin ativo lê todas.
-- Excluir a conta apaga as mensagens dela (on delete cascade).

create table public.admin_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid references auth.users (id) on delete cascade, -- null = anônimo
  nickname text,
  message text not null,
  status text not null default 'open',
  reply text,
  replied_at timestamptz,
  replied_by uuid references auth.users (id) on delete set null,
  ip_hash text,
  created_at timestamptz not null default now(),
  constraint admin_messages_nickname_len check (char_length(nickname) between 1 and 40),
  constraint admin_messages_message_len check (char_length(btrim(message)) between 1 and 2000),
  constraint admin_messages_reply_len check (char_length(reply) between 1 and 2000),
  constraint admin_messages_status_check check (status in ('open', 'answered', 'closed')),
  constraint admin_messages_ip_hash_format check (ip_hash ~ '^[0-9a-f]{64}$')
);

comment on table public.admin_messages is
  'Mensagens ao administrador. Escrita só pelo servidor; leitura: remetente (próprias) e admin ativo.';

create index admin_messages_created_at_idx on public.admin_messages (created_at desc);
create index admin_messages_sender_idx on public.admin_messages (sender_id, created_at desc);

alter table public.admin_messages enable row level security;

revoke all on public.admin_messages from public, anon, authenticated;
grant select on public.admin_messages to authenticated;
grant all on public.admin_messages to service_role;

create policy admin_messages_select_own on public.admin_messages
  for select to authenticated
  using (sender_id = (select auth.uid()));

create policy admin_messages_select_admin on public.admin_messages
  for select to authenticated
  using ((select public.is_admin()));
