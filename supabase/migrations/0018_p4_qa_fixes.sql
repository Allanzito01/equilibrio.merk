-- 0018 · Correções da revisão de QA da Parte 4 (docs/reviews/p4.md): QA-37, QA-38, QA-39
-- (QA-40 é da Edge Function share; QA-41 são observações, sem mudança.)
--
-- QA-37 (média): sai o freio GLOBAL de códigos inválidos (share_open_bad, 200/h). Duas
--   conexões mantinham a abertura de links desligada para todo mundo, sem fim. O código
--   tem 256 bits (chute inviável); fica o limite por IP da Edge Function (20 / 10 min).
-- QA-38 (baixa): a sessão do link exige o dono ATIVO E SEM SENHA PROVISÓRIA (o mesmo que
--   o is_active_user() do dono). Desativar a conta, dar senha provisória ou trocar a
--   senha CANCELA os links ativos da conta (triggers em public.profiles e auth.users:
--   valem para qualquer caminho, inclusive a rotina de inatividade e a troca de senha
--   direto no GoTrue). Reativar não ressuscita nada: o link cancelado não volta.
-- QA-39 (baixa): os nomes (lista, sublista, item, mercado) perdem as marcas de direção do
--   texto (U+200E, U+200F, U+061C, U+202A–202E, U+2066–2069). O lo_name é o mesmo na
--   apply_list_ops e na apply_shared_ops, então o conjunto é o mesmo nas duas. O apelido
--   ganha o U+061C. (O item_key da 0016 já ignorava essas marcas: as chaves não mudam.)

-- ---------------------------------------------------------------------------
-- 1. QA-39: lo_name sem marcas de direção
-- ---------------------------------------------------------------------------
create or replace function app_private.lo_name(p_op jsonb, p_key text, p_max integer)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v text;
begin
  if jsonb_typeof(p_op -> p_key) is distinct from 'string' then
    perform app_private.lo_raise('invalid_input', format('O nome precisa ter de 1 a %s caracteres.', p_max));
  end if;
  -- 0018 (QA-39): tira as marcas de direção antes de juntar os espaços.
  v := btrim(regexp_replace(
         regexp_replace(p_op ->> p_key, '[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]', '', 'g'),
         '[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));
  if char_length(v) not between 1 and p_max then
    perform app_private.lo_raise('invalid_input', format('O nome precisa ter de 1 a %s caracteres.', p_max));
  end if;
  return v;
end;
$$;

revoke all on function app_private.lo_name(jsonb, text, integer) from public, anon, authenticated, service_role;
grant execute on function app_private.lo_name(jsonb, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. QA-38: sessão só com dono ativo e sem senha provisória
-- ---------------------------------------------------------------------------
create or replace function app_private.share_session_lookup(p_session_hash text)
returns table (session_id uuid, link_id uuid, owner_id uuid, list_id uuid, nickname text, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, l.id, l.owner_id, l.list_id, s.nickname, l.expires_at
    from public.share_sessions s
    join public.share_links l on l.id = s.link_id
    join public.shopping_lists sl on sl.id = l.list_id
    join public.profiles p on p.id = l.owner_id
   where s.session_hash = app_private.share_hash(p_session_hash)
     and l.status = 'active'
     and l.expires_at > now()
     and sl.deleted_at is null
     and p.status = 'active'
     and not p.must_change_password;
$$;

revoke all on function app_private.share_session_lookup(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. QA-37 + QA-38 + QA-39: share_open sem o freio global, com a conferência do dono
--    igual à da sessão e o U+061C no filtro do apelido.
-- ---------------------------------------------------------------------------
create or replace function app_private.share_open(p_code_hash text, p_session_hash text, p_nickname text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_code bytea := app_private.share_hash(p_code_hash);
  v_session bytea := app_private.share_hash(p_session_hash);
  v_link uuid;
  v_owner uuid;
  v_expires timestamptz;
  v_count integer;
  v_nick text;
begin
  if v_session is null then
    return app_private.lo_error('invalid_input', 'Dados inválidos.', null);
  end if;

  -- Apelido opcional: tira marcas invisíveis (direção/formatação), junta espaços,
  -- vazio => null, até 30 caracteres (mesma normalização dos nomes).
  begin
    v_nick := app_private.lo_note(
      jsonb_build_object('n', pg_catalog.regexp_replace(p_nickname,
        '[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]', '', 'g')),
      'n', 30);
  exception when sqlstate 'EQ400' then
    return app_private.lo_error('invalid_input', 'O apelido aceita até 30 caracteres.', null);
  end;

  select l.id, l.owner_id, l.expires_at into v_link, v_owner, v_expires
    from public.share_links l
    join public.shopping_lists sl on sl.id = l.list_id
    join public.profiles p on p.id = l.owner_id
   where v_code is not null
     and l.token_hash = v_code
     and l.status = 'active'
     and l.expires_at > now()
     and sl.deleted_at is null
     and p.status = 'active'
     and not p.must_change_password
   for update of l;
  if v_link is null then
    return app_private.lo_error('share_expired', 'Este link não vale mais.', null);
  end if;

  select count(*) into v_count from public.share_sessions s where s.link_id = v_link;
  if v_count >= 5 then
    return app_private.lo_error('share_full', 'Este link já foi aberto em muitos aparelhos.', null);
  end if;

  insert into public.share_sessions (link_id, owner_id, session_hash, nickname)
  values (v_link, v_owner, v_session, v_nick);

  return jsonb_build_object('ok', true, 'expiresAt', v_expires);
end;
$$;

revoke all on function app_private.share_open(text, text, text) from public, anon, authenticated, service_role;
grant execute on function app_private.share_open(text, text, text) to service_role;

-- O contador do freio antigo não serve para mais nada.
delete from public.rate_limits where bucket = 'share_open_bad';

-- ---------------------------------------------------------------------------
-- 4. QA-38: mudar a situação da conta ou a senha cancela os links ativos
--    SECURITY DEFINER: roda como o dono das tabelas, qualquer que seja o papel que
--    mudou a conta (service_role pela Edge Function, supabase_auth_admin pelo GoTrue,
--    postgres pela rotina de inatividade). Só cancela; não lê nem devolve nada.
-- ---------------------------------------------------------------------------
create function app_private.share_cancel_owner_links(p_owner uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_rows integer;
begin
  update public.share_links s
     set status = case when s.expires_at <= now() then 'expired' else 'cancelled' end,
         cancelled_at = case when s.expires_at <= now() then null else now() end,
         expired_at = case when s.expires_at <= now() then s.expires_at end
   where s.owner_id = p_owner and s.status = 'active';
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

comment on function app_private.share_cancel_owner_links(uuid) is
  'QA-38 (0018): cancela os links ativos de uma conta (desativada, com senha provisória ou com senha nova). Só os triggers chamam.';

revoke all on function app_private.share_cancel_owner_links(uuid) from public, anon, authenticated, service_role;

-- profiles: deixou de estar ativa (desativada pelo admin ou pela rotina de inatividade)
-- ou recebeu senha provisória.
create function public.share_profiles_cancel_links()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (old.status = 'active' and new.status <> 'active')
     or (new.must_change_password and not old.must_change_password) then
    perform app_private.share_cancel_owner_links(new.id);
  end if;
  return null;
end;
$$;

comment on function public.share_profiles_cancel_links() is
  'QA-38 (0018): conta desativada ou com senha provisória => links ativos cancelados.';

revoke all on function public.share_profiles_cancel_links() from public, anon, authenticated, service_role;

create trigger profiles_share_cancel_links
  after update of status, must_change_password on public.profiles
  for each row execute function public.share_profiles_cancel_links();

-- auth.users: a senha mudou (account.change_password, senha provisória do admin, ou a
-- troca feita direto no GoTrue com o token da própria pessoa).
create function public.share_auth_password_cancel_links()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.encrypted_password is distinct from old.encrypted_password then
    perform app_private.share_cancel_owner_links(new.id);
  end if;
  return null;
end;
$$;

comment on function public.share_auth_password_cancel_links() is
  'QA-38 (0018): senha trocada (por qualquer caminho) => links ativos da conta cancelados.';

revoke all on function public.share_auth_password_cancel_links() from public, anon, authenticated, service_role;

create trigger on_auth_user_password_share_links
  after update of encrypted_password on auth.users
  for each row execute function public.share_auth_password_cancel_links();
