-- Finances : livrets saisis à la main (les banques ne les transmettent pas) et règles qui y
-- relient les virements. Idempotent. À lancer APRÈS bank.sql. Vérification : tests/savings.sql.

create table if not exists public.bank_savings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 40),
  balance_cents bigint not null check (balance_cents >= 0),
  balance_on date not null,           -- les virements datés après ce jour font bouger le solde
  created_at timestamptz not null default now(),
  unique (user_id, id)
);

-- Même libellé et même sens : le virement part vers ce livret, ou en revient.
create table if not exists public.bank_rules (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  label_key text not null check (length(label_key) between 1 and 300),
  outgoing boolean not null,
  savings_id uuid not null,
  primary key (user_id, label_key, outgoing),
  foreign key (user_id, savings_id) references public.bank_savings(user_id, id) on delete cascade
);

-- Lien posé sur une opération. La clé double empêche de viser le livret d'un autre compte.
alter table public.bank_tx_marks add column if not exists savings_id uuid;
alter table public.bank_tx_marks drop constraint if exists bank_tx_marks_savings_fk;
alter table public.bank_tx_marks add constraint bank_tx_marks_savings_fk foreign key (user_id, savings_id)
  references public.bank_savings(user_id, id) on delete set null (savings_id);
alter table public.bank_tx_marks drop constraint if exists bank_tx_marks_savings_off;
alter table public.bank_tx_marks add constraint bank_tx_marks_savings_off check (savings_id is null or not counted);

alter table public.bank_savings enable row level security;
alter table public.bank_rules   enable row level security;
revoke all on public.bank_savings, public.bank_rules from anon, authenticated;
grant select, insert, update, delete on public.bank_savings, public.bank_rules to authenticated;
grant all on public.bank_savings, public.bank_rules to service_role;

drop policy if exists "bank_savings_own" on public.bank_savings;
create policy "bank_savings_own" on public.bank_savings for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "bank_rules_own" on public.bank_rules;
create policy "bank_rules_own" on public.bank_rules for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

notify pgrst, 'reload schema';
