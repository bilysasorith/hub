-- Finances : comptes et opérations bancaires (Enable Banking), lus par le Hub et écrits par la
-- fonction « bank ». Idempotent : relançable sans risque.
-- À lancer APRÈS le déploiement de la fonction bank. Vérification : supabase/tests/bank.sql.

create table if not exists public.bank_connections (
  session_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  bank text not null,
  country text not null default 'FR',
  valid_until timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_key text not null,          -- stable d'une connexion à l'autre (uid, lui, change)
  uid text not null,
  session_id text references public.bank_connections(session_id) on delete set null,
  bank text not null,
  name text not null default 'Compte',
  iban_last4 text,
  currency text,
  balance_cents bigint,
  balance_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (user_id, account_key)
);

create table if not exists public.bank_transactions (
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.bank_accounts(id) on delete cascade,
  tx_key text not null,
  booked_on date not null,            -- comptabilisation : sert au remplacement par période
  day date not null,                  -- jour de l'achat si la banque le donne : sert à l'affichage
  amount_cents bigint not null,       -- négatif = sortie
  currency text not null,
  label text not null,
  pending boolean not null default false,
  primary key (account_id, tx_key)
);
-- Motif écrit dans le virement : sert à reconnaître les versements vers un livret.
alter table public.bank_transactions add column if not exists memo text not null default '';
create index if not exists bank_transactions_user_day on public.bank_transactions (user_id, day);

-- Choix « compter / ne pas compter ». Pas de clé étrangère vers l'opération : le choix survit
-- au remplacement des opérations à chaque synchro.
create table if not exists public.bank_tx_marks (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  account_id uuid not null references public.bank_accounts(id) on delete cascade,
  tx_key text not null,
  counted boolean not null,
  primary key (account_id, tx_key)
);

create table if not exists public.bank_auth_requests (
  state uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  bank text not null,
  country text not null default 'FR',
  created_at timestamptz not null default now(),
  consumed_at timestamptz
);

create table if not exists public.bank_sync_runs (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  trigger text not null check (trigger in ('auto', 'manual', 'connect')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean
);

-- ---------- Accès : le navigateur lit ses lignes, seul le serveur écrit ----------
alter table public.bank_connections   enable row level security;
alter table public.bank_accounts      enable row level security;
alter table public.bank_transactions  enable row level security;
alter table public.bank_tx_marks      enable row level security;
alter table public.bank_auth_requests enable row level security;
alter table public.bank_sync_runs     enable row level security;

revoke all on public.bank_connections, public.bank_accounts, public.bank_transactions,
  public.bank_tx_marks, public.bank_auth_requests, public.bank_sync_runs from anon, authenticated;
grant select on public.bank_connections, public.bank_accounts, public.bank_transactions to authenticated;
grant select, insert, update, delete on public.bank_tx_marks to authenticated;
grant all on public.bank_connections, public.bank_accounts, public.bank_transactions,
  public.bank_tx_marks, public.bank_auth_requests, public.bank_sync_runs to service_role;

drop policy if exists "bank_connections_own" on public.bank_connections;
create policy "bank_connections_own" on public.bank_connections for select to authenticated using (auth.uid() = user_id);
drop policy if exists "bank_accounts_own" on public.bank_accounts;
create policy "bank_accounts_own" on public.bank_accounts for select to authenticated using (auth.uid() = user_id);
drop policy if exists "bank_transactions_own" on public.bank_transactions;
create policy "bank_transactions_own" on public.bank_transactions for select to authenticated using (auth.uid() = user_id);
drop policy if exists "bank_tx_marks_own" on public.bank_tx_marks;
create policy "bank_tx_marks_own" on public.bank_tx_marks for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id and exists (
    select 1 from public.bank_accounts a where a.id = account_id and a.user_id = auth.uid()));

-- ---------- Fonctions du serveur ----------
-- Réserve une synchro. 4 accès par jour au plus (limite des banques) : 3 automatiques + 1 manuelle.
-- Renvoie null si le budget du jour est atteint.
create or replace function public.bank_claim_sync(p_user uuid, p_trigger text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (now() at time zone 'Europe/Paris')::date;
  v_max int := case p_trigger when 'auto' then 3 when 'manual' then 1 end;
  v_id bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('bank_sync:' || p_user::text, 0));
  if v_max is not null and (select count(*) from public.bank_sync_runs r
      where r.user_id = p_user and r.day = v_day and r.trigger = p_trigger) >= v_max then
    return null;
  end if;
  insert into public.bank_sync_runs (user_id, day, trigger) values (p_user, v_day, p_trigger) returning id into v_id;
  return v_id;
end $$;

-- Remplace les opérations depuis p_from, et toutes celles en attente, en une seule fois.
-- Réponse vide de la banque, ou sans opération comptabilisée : on garde les comptabilisées.
-- Le choix « compter / ne pas compter » fait sur une opération en attente suit celle qui la
-- remplace (la date et le libellé changent souvent), seulement s'il n'y a qu'une candidate.
create or replace function public.bank_replace_transactions(p_account uuid, p_from date, p_rows jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
  v_n int;
  v_booked boolean;
  v_before jsonb;
begin
  if coalesce(jsonb_array_length(p_rows), 0) = 0 then return 0; end if;
  select user_id into strict v_user from public.bank_accounts where id = p_account for update;
  select coalesce(bool_or(not (r->>'pending')::boolean), false) into v_booked from jsonb_array_elements(p_rows) r;
  select coalesce(jsonb_agg(to_jsonb(t)), '[]') into v_before from public.bank_transactions t where t.account_id = p_account;

  delete from public.bank_transactions where account_id = p_account and (pending or (v_booked and booked_on >= p_from));
  insert into public.bank_transactions (user_id, account_id, tx_key, booked_on, day, amount_cents, currency, label, memo, pending)
  select v_user, p_account, r.tx_key, r.booked_on, r.day, r.amount_cents, r.currency, r.label, coalesce(r.memo, ''), r.pending
  from jsonb_to_recordset(p_rows) as r(tx_key text, booked_on date, day date, amount_cents bigint, currency text, label text, memo text, pending boolean)
  on conflict (account_id, tx_key) do update set
    booked_on = excluded.booked_on, day = excluded.day, memo = excluded.memo, pending = excluded.pending;
  get diagnostics v_n = row_count;

  with old as (
    select * from jsonb_to_recordset(v_before) as o(tx_key text, day date, amount_cents bigint, currency text, pending boolean)
  ), gone as (
    select o.* from old o where o.pending
      and not exists (select 1 from public.bank_transactions t where t.account_id = p_account and t.tx_key = o.tx_key)
  ), fresh as (
    select t.* from public.bank_transactions t where t.account_id = p_account
      and not exists (select 1 from old o where o.tx_key = t.tx_key)
  ), pairs as (
    select g.tx_key as from_key, f.tx_key as to_key,
      count(*) over (partition by g.tx_key) as n_to, count(*) over (partition by f.tx_key) as n_from
    from gone g join fresh f
      on f.amount_cents = g.amount_cents and f.currency = g.currency and abs(f.day - g.day) <= 10
  )
  update public.bank_tx_marks m set tx_key = p.to_key
  from pairs p
  where m.account_id = p_account and m.tx_key = p.from_key and p.n_to = 1 and p.n_from = 1
    and not exists (select 1 from public.bank_tx_marks x where x.account_id = p_account and x.tx_key = p.to_key);
  return v_n;
end $$;

-- Secret partagé entre le cron et la fonction bank, créé ici et jamais affiché.
do $$ begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'bank_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'bank_cron_secret');
  end if;
end $$;
create or replace function public.bank_cron_secret() returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'bank_cron_secret';
$$;

revoke execute on function public.bank_claim_sync(uuid, text) from public, anon, authenticated;
revoke execute on function public.bank_replace_transactions(uuid, date, jsonb) from public, anon, authenticated;
revoke execute on function public.bank_cron_secret() from public, anon, authenticated;
grant execute on function public.bank_claim_sync(uuid, text) to service_role;
grant execute on function public.bank_replace_transactions(uuid, date, jsonb) to service_role;
grant execute on function public.bank_cron_secret() to service_role;

-- ---------- Synchro automatique : 5 h, 11 h et 18 h UTC (6 h, 12 h et 19 h l'hiver, 1 h de plus l'été) ----------
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('bank-sync') where exists (select 1 from cron.job where jobname = 'bank-sync');
select cron.schedule('bank-sync', '0 5,11,18 * * *', $$
  select net.http_post(
    url := 'https://dcauisdxvbmcnerjklxm.supabase.co/functions/v1/bank/sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.bank_cron_secret()),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$$);
