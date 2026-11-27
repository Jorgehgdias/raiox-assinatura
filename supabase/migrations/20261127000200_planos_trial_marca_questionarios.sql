-- =====================================================================
-- Planos com limite de empresas, ciclo anual, teste grátis de 7 dias,
-- marca do relatório, versões de levantamento e questionário prévio.
-- =====================================================================

-- ---------- Planos (fonte única de preço e limite; o servidor cobra daqui) ----------
create table if not exists public.planos (
  id               text primary key,
  nome             text not null,
  limite_empresas  integer,                -- null = ilimitado
  preco_mensal     numeric(10,2) not null,
  preco_anual      numeric(10,2) not null,
  ordem            integer not null default 0,
  ativo            boolean not null default true
);
insert into public.planos (id, nome, limite_empresas, preco_mensal, preco_anual, ordem) values
  ('essencial',    'Essencial',    40,   59.90,  599.00, 1),
  ('profissional', 'Profissional', 100,  99.90,  999.00, 2),
  ('ilimitado',    'Ilimitado',    null, 299.00, 2990.00, 3)
on conflict (id) do update set nome = excluded.nome, limite_empresas = excluded.limite_empresas,
  preco_mensal = excluded.preco_mensal, preco_anual = excluded.preco_anual, ordem = excluded.ordem;

alter table public.planos enable row level security;
drop policy if exists "planos: leitura pública" on public.planos;
create policy "planos: leitura pública" on public.planos for select to anon, authenticated using (ativo);

-- ---------- Assinatura: plano e ciclo ----------
alter table public.subscriptions add column if not exists ciclo text not null default 'MONTHLY';
alter table public.subscriptions drop constraint if exists subscriptions_ciclo_check;
alter table public.subscriptions add constraint subscriptions_ciclo_check check (ciclo in ('MONTHLY','YEARLY'));
update public.subscriptions set plano = 'essencial' where plano not in (select id from public.planos);
alter table public.subscriptions alter column plano set default 'essencial';
alter table public.subscriptions drop constraint if exists subscriptions_plano_fkey;
alter table public.subscriptions add constraint subscriptions_plano_fkey foreign key (plano) references public.planos(id);

-- ---------- Perfil: teste grátis e marca do relatório ----------
alter table public.profiles add column if not exists trial_ate timestamptz;
-- Contas já existentes: teste grátis só para quem ainda não iniciou uma assinatura
update public.profiles p set trial_ate = case
  when exists (select 1 from public.subscriptions s where s.user_id = p.id) then p.created_at
  else p.created_at + interval '7 days' end
where trial_ate is null;
alter table public.profiles alter column trial_ate set default now() + interval '7 days';
alter table public.profiles add column if not exists marca jsonb not null default '{}'::jsonb;

-- trial_ate também é protegido contra alteração pelo próprio usuário
create or replace function public.protect_profile_fields()
returns trigger language plpgsql set search_path = public as $$
begin
  if (new.role is distinct from old.role
      or new.cortesia_ate is distinct from old.cortesia_ate
      or new.trial_ate is distinct from old.trial_ate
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

-- ---------- Levantamentos: versões da mesma empresa contam como uma ----------
alter table public.raiox_empresas add column if not exists grupo text;
update public.raiox_empresas set grupo = id where grupo is null;

-- ---------- Acesso: master, cortesia, assinatura paga ou teste grátis ----------
create or replace function public._has_access(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select uid is not null and (
    exists (select 1 from public.profiles p
            where p.id = uid and (p.role = 'master' or p.cortesia_ate > now() or p.trial_ate > now()))
    or exists (select 1 from public.subscriptions s
               where s.user_id = uid and s.status in ('active','canceled') and s.current_period_end > now())
  );
$$;

-- Limite de empresas vigente (null = ilimitado; 0 = sem acesso)
create or replace function public._limite_empresas(uid uuid)
returns integer language plpgsql stable security definer set search_path = public as $$
declare p public.profiles; s public.subscriptions; lim integer;
begin
  select * into p from public.profiles where id = uid;
  if p.id is null then return 0; end if;
  if p.role = 'master' or p.cortesia_ate > now() then return null; end if;
  select * into s from public.subscriptions where user_id = uid;
  if s.id is not null and s.status in ('active','canceled') and s.current_period_end > now() then
    select limite_empresas into lim from public.planos where id = s.plano;
    return lim;
  end if;
  if p.trial_ate > now() then
    -- no teste grátis vale o limite do plano já escolhido (se houver), senão o do Essencial
    if s.id is not null and s.status in ('pending','active') then
      select limite_empresas into lim from public.planos where id = s.plano;
      return lim;
    end if;
    select limite_empresas into lim from public.planos where id = 'essencial';
    return lim;
  end if;
  return 0;
end $$;
revoke all on function public._limite_empresas(uuid) from public, anon, authenticated;

create or replace function public._uso_empresas(uid uuid)
returns integer language sql stable security definer set search_path = public as $$
  select count(distinct coalesce(grupo, id))::int from public.raiox_empresas where user_id = uid;
$$;
revoke all on function public._uso_empresas(uuid) from public, anon, authenticated;

-- Bloqueia a criação de empresa nova acima do limite do plano
create or replace function public.check_limite_empresas()
returns trigger language plpgsql security definer set search_path = public as $$
declare lim integer; usados integer;
begin
  new.grupo := coalesce(new.grupo, new.id);
  if exists (select 1 from public.raiox_empresas
             where user_id = new.user_id and coalesce(grupo, id) = new.grupo) then
    return new;  -- empresa (ou versão dela) já existente
  end if;
  lim := public._limite_empresas(new.user_id);
  if lim is null then return new; end if;
  usados := public._uso_empresas(new.user_id);
  if usados >= lim then
    raise exception 'LIMITE_PLANO: seu plano permite até % empresas', lim using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.check_limite_empresas() from public, anon, authenticated;

drop trigger if exists raiox_limite on public.raiox_empresas;
create trigger raiox_limite before insert on public.raiox_empresas
  for each row execute function public.check_limite_empresas();

-- ---------- Status completo para o front ----------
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
    'trial_ate',           p.trial_ate,
    'marca',               p.marca,
    'status',              s.status,
    'current_period_end',  s.current_period_end,
    'billing_type',        s.billing_type,
    'invoice_url',         s.pending_invoice_url,
    'valor',               s.valor,
    'plano',               s.plano,
    'plano_nome',          pl.nome,
    'ciclo',               s.ciclo,
    'limite',              public._limite_empresas(p.id),
    'uso',                 public._uso_empresas(p.id)
  )
  from public.profiles p
  left join public.subscriptions s on s.user_id = p.id
  left join public.planos pl on pl.id = s.plano
  where p.id = auth.uid();
$$;

-- ---------- Questionário prévio para o empresário (link público por token) ----------
create table if not exists public.questionarios (
  id             uuid primary key default gen_random_uuid(),
  token          text not null unique default encode(extensions.gen_random_bytes(18), 'hex'),
  user_id        uuid not null references auth.users(id) on delete cascade,
  empresa        text,
  contato        text,
  status         text not null default 'pendente' check (status in ('pendente','respondido','importado')),
  respostas      jsonb,
  created_at     timestamptz not null default now(),
  respondido_em  timestamptz
);
alter table public.questionarios enable row level security;

drop policy if exists "questionário: dono lê" on public.questionarios;
create policy "questionário: dono lê" on public.questionarios
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "questionário: dono cria" on public.questionarios;
create policy "questionário: dono cria" on public.questionarios
  for insert to authenticated with check (user_id = auth.uid() and public.has_access());
drop policy if exists "questionário: dono atualiza" on public.questionarios;
create policy "questionário: dono atualiza" on public.questionarios
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "questionário: dono apaga" on public.questionarios;
create policy "questionário: dono apaga" on public.questionarios
  for delete to authenticated using (user_id = auth.uid());

-- Leitura pública mínima pelo token (nome da empresa e de quem enviou)
create or replace function public.questionario_publico(p_token text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'empresa', q.empresa,
    'status', q.status,
    'enviado_por', coalesce(nullif(p.marca->>'nome', ''), p.nome),
    'empresa_consultor', coalesce(nullif(p.marca->>'empresa', ''), p.instituicao)
  )
  from public.questionarios q join public.profiles p on p.id = q.user_id
  where q.token = p_token;
$$;

-- Envio das respostas pelo empresário (uma vez)
create or replace function public.responder_questionario(p_token text, p_respostas jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_respostas is null or pg_column_size(p_respostas) > 200000 then
    raise exception 'Respostas inválidas';
  end if;
  update public.questionarios
     set respostas = p_respostas, status = 'respondido', respondido_em = now()
   where token = p_token and status = 'pendente';
  return found;
end $$;

revoke execute on function public.questionario_publico(text) from public;
revoke execute on function public.responder_questionario(text, jsonb) from public;
grant execute on function public.questionario_publico(text) to anon, authenticated;
grant execute on function public.responder_questionario(text, jsonb) to anon, authenticated;

-- ---------- Admin com plano ----------
drop function if exists public.admin_list();
create function public.admin_list()
returns table (
  id uuid, nome text, email text, perfil text, instituicao text, role text,
  cortesia_ate timestamptz, trial_ate timestamptz, status text, current_period_end timestamptz,
  plano text, ciclo text, uso integer, has_access boolean, created_at timestamptz
) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_master(auth.uid()) then
    raise exception 'Acesso restrito ao usuário master';
  end if;
  return query
    select p.id, p.nome, p.email, p.perfil, p.instituicao, p.role, p.cortesia_ate, p.trial_ate,
           s.status, s.current_period_end, s.plano, s.ciclo, public._uso_empresas(p.id),
           public._has_access(p.id), p.created_at
    from public.profiles p
    left join public.subscriptions s on s.user_id = p.id
    order by p.created_at desc;
end $$;
revoke execute on function public.admin_list() from public, anon;
grant execute on function public.admin_list() to authenticated;
