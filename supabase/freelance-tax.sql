-- Finances : suivi de la micro-entreprise (chiffre d'affaires par mois, URSSAF, rappels). Idempotent.
-- Les réglages et montants sont saisis dans le Hub ou en base, jamais dans le code.

create table if not exists public.freelance_tax (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  start_on date not null,                   -- début d'activité
  acre_until date,                          -- dernier jour du taux réduit
  income_keys text[] not null default '{}', -- libellés réduits des virements reçus qui sont du chiffre d'affaires
  salary text not null default 'inconnu' check (salary in ('inconnu', 'apprenti', 'autre')),
  cfe_done boolean not null default false   -- formulaire 1447-C-SD envoyé
);
create table if not exists public.freelance_months (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  month text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  revenue_cents bigint not null check (revenue_cents >= 0),
  done boolean not null default false,      -- déclaré et payé
  primary key (user_id, month)
);

alter table public.freelance_tax enable row level security;
alter table public.freelance_months enable row level security;
revoke all on public.freelance_tax, public.freelance_months from anon, authenticated;
grant select, insert, update, delete on public.freelance_tax, public.freelance_months to authenticated;
grant all on public.freelance_tax, public.freelance_months to service_role;

drop policy if exists "freelance_tax_own" on public.freelance_tax;
create policy "freelance_tax_own" on public.freelance_tax for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "freelance_months_own" on public.freelance_months;
create policy "freelance_months_own" on public.freelance_months for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
