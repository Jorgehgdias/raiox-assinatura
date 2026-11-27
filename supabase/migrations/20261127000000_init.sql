-- =====================================================================
-- Raio-X Financeiro — estrutura de assinatura
-- Perfis, assinaturas, eventos do gateway, dados do Raio-X e regras de acesso.
-- Rode no SQL Editor do Supabase (ou `supabase db push`).
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- PERFIS (1 por usuário do Supabase Auth)
-- role 'master' = acesso total sem assinatura + painel de administração
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  email         text,
  nome          text,
  telefone      text,
  cpf_cnpj      text,
  perfil        text check (perfil in ('gerente_banco','consultor','outro')),
  instituicao   text,
  role          text not null default 'user' check (role in ('user','master')),
  cortesia_ate  timestamptz,            -- acesso gratuito temporário concedido pelo master
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- ASSINATURAS (1 por usuário; reaproveitada se ele assinar de novo)
-- status: pending (aguardando 1º pagamento) | active | past_due (atrasado → bloqueia)
--         canceled (mantém acesso até current_period_end) | suspended (estorno/chargeback)
-- ---------------------------------------------------------------------
create table if not exists public.subscriptions (
  id                        uuid primary key default gen_random_uuid(),
  user_id                   uuid not null unique references auth.users(id) on delete cascade,
  provider                  text not null default 'asaas',
  provider_customer_id      text,
  provider_subscription_id  text unique,
  plano                     text not null default 'mensal',
  valor                     numeric(10,2) not null default 59.90,
  billing_type              text,       -- CREDIT_CARD | PIX | BOLETO | UNDEFINED
  status                    text not null default 'pending'
                            check (status in ('pending','active','past_due','canceled','suspended')),
  current_period_end        timestamptz,  -- acesso pago até esta data
  pending_invoice_url       text,         -- link da fatura em aberto (pendente ou atrasada)
  last_payment_at           timestamptz,
  canceled_at               timestamptz,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);

-- Log bruto dos webhooks (idempotência e auditoria). Só o servidor acessa.
create table if not exists public.payment_events (
  id           text primary key,
  event        text,
  payload      jsonb,
  received_at  timestamptz not null default now()
);

-- Levantamentos do Raio-X (substitui o armazenamento do protótipo)
create table if not exists public.raiox_empresas (
  user_id     uuid not null references auth.users(id) on delete cascade,
  id          text not null,
  nome        text,
  atualizado  bigint,
  json        text not null,
  updated_at  timestamptz not null default now(),
  primary key (user_id, id)
);

-- ---------------------------------------------------------------------
-- REGRAS DE ACESSO
-- ---------------------------------------------------------------------
create or replace function public.is_master(uid uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = uid and role = 'master');
$$;

-- Função interna (recebe qualquer uid) — não exposta aos clientes
create or replace function public._has_access(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select uid is not null and (
    exists (select 1 from public.profiles p
            where p.id = uid and (p.role = 'master' or p.cortesia_ate > now()))
    or exists (select 1 from public.subscriptions s
               where s.user_id = uid
                 and s.status in ('active','canceled')
                 and s.current_period_end > now())
  );
$$;
revoke all on function public._has_access(uuid) from public, anon, authenticated;

-- Versão pública: sempre do usuário logado
create or replace function public.has_access()
returns boolean language sql stable security definer set search_path = public as $$
  select public._has_access(auth.uid());
$$;

-- Tudo o que o front precisa saber sobre o acesso do usuário logado
create or replace function public.access_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'has_access',          public._has_access(p.id),
    'role',                p.role,
    'nome',                p.nome,
    'email',               p.email,
    'telefone',            p.telefone,
    'cpf_cnpj',            p.cpf_cnpj,
    'perfil',              p.perfil,
    'instituicao',         p.instituicao,
    'cortesia_ate',        p.cortesia_ate,
    'status',              s.status,
    'current_period_end',  s.current_period_end,
    'billing_type',        s.billing_type,
    'invoice_url',         s.pending_invoice_url,
    'valor',               s.valor
  )
  from public.profiles p
  left join public.subscriptions s on s.user_id = p.id
  where p.id = auth.uid();
$$;

-- ---------------------------------------------------------------------
-- CRIAÇÃO AUTOMÁTICA DO PERFIL no cadastro (e-mail/senha ou Google)
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  insert into public.profiles (id, email, nome, telefone, perfil, instituicao)
  values (
    new.id,
    new.email,
    coalesce(m->>'nome', m->>'full_name', m->>'name', split_part(new.email, '@', 1)),
    m->>'telefone',
    case when m->>'perfil' in ('gerente_banco','consultor','outro') then m->>'perfil' end,
    m->>'instituicao'
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Impede que um usuário comum se promova a master ou se dê cortesia
create or replace function public.protect_profile_fields()
returns trigger language plpgsql set search_path = public as $$
begin
  if (new.role is distinct from old.role
      or new.cortesia_ate is distinct from old.cortesia_ate
      or new.email is distinct from old.email
      or new.id is distinct from old.id)
     and coalesce(auth.jwt()->>'role', '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin')
     and not public.is_master(auth.uid()) then
    raise exception 'Sem permissão para alterar este campo';
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists profiles_protect on public.profiles;
create trigger profiles_protect
  before update on public.profiles
  for each row execute function public.protect_profile_fields();

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
alter table public.profiles        enable row level security;
alter table public.subscriptions   enable row level security;
alter table public.payment_events  enable row level security;
alter table public.raiox_empresas  enable row level security;

drop policy if exists "perfil: ler o próprio ou master" on public.profiles;
create policy "perfil: ler o próprio ou master" on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_master());

drop policy if exists "perfil: editar o próprio" on public.profiles;
create policy "perfil: editar o próprio" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Assinaturas: só leitura pelo cliente. Escrita apenas pelas Edge Functions (service role).
drop policy if exists "assinatura: ler a própria ou master" on public.subscriptions;
create policy "assinatura: ler a própria ou master" on public.subscriptions
  for select to authenticated using (user_id = auth.uid() or public.is_master());

-- payment_events: sem políticas = ninguém do lado do cliente acessa.

-- Dados do Raio-X: só o dono, e só com acesso vigente (bloqueio também no banco)
drop policy if exists "raiox: dono com acesso" on public.raiox_empresas;
create policy "raiox: dono com acesso" on public.raiox_empresas
  for all to authenticated
  using (user_id = auth.uid() and public.has_access())
  with check (user_id = auth.uid() and public.has_access());

-- ---------------------------------------------------------------------
-- ADMINISTRAÇÃO (somente master)
-- ---------------------------------------------------------------------
create or replace function public.admin_list()
returns table (
  id uuid, nome text, email text, perfil text, instituicao text, role text,
  cortesia_ate timestamptz, status text, current_period_end timestamptz,
  has_access boolean, created_at timestamptz
) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_master(auth.uid()) then
    raise exception 'Acesso restrito ao usuário master';
  end if;
  return query
    select p.id, p.nome, p.email, p.perfil, p.instituicao, p.role, p.cortesia_ate,
           s.status, s.current_period_end, public._has_access(p.id), p.created_at
    from public.profiles p
    left join public.subscriptions s on s.user_id = p.id
    order by p.created_at desc;
end $$;

create or replace function public.admin_set_access(
  p_target uuid,
  p_role text default null,
  p_cortesia_ate timestamptz default null,
  p_limpar_cortesia boolean default false
) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_master(auth.uid()) then
    raise exception 'Acesso restrito ao usuário master';
  end if;
  if p_role is not null and p_role not in ('user','master') then
    raise exception 'Papel inválido';
  end if;
  if p_target = auth.uid() and p_role = 'user' then
    raise exception 'Você não pode remover o seu próprio acesso master';
  end if;
  update public.profiles
     set role = coalesce(p_role, role),
         cortesia_ate = case
           when p_limpar_cortesia then null
           when p_cortesia_ate is not null then p_cortesia_ate
           else cortesia_ate end
   where id = p_target;
end $$;

-- ---------------------------------------------------------------------
-- PRIMEIRO USUÁRIO MASTER
-- Depois de se cadastrar no site, rode (trocando o e-mail):
--   update public.profiles set role = 'master' where email = 'voce@seudominio.com.br';
-- ---------------------------------------------------------------------
