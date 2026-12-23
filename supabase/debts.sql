-- Finances : dettes en cours, saisies à la main. Les virements dont le libellé ou le motif contient
-- `match_key` font baisser le reste dû. Idempotent. À lancer APRÈS bank.sql.

create table if not exists public.bank_debts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 40),
  match_key text not null check (length(match_key) between 3 and 300),
  total_cents bigint not null check (total_cents > 0),
  left_cents bigint not null check (left_cents >= 0 and left_cents <= total_cents),
  left_on date not null,              -- les virements datés après ce jour font baisser le reste
  created_at timestamptz not null default now()
);

alter table public.bank_debts enable row level security;
revoke all on public.bank_debts from anon, authenticated;
grant select, insert, update, delete on public.bank_debts to authenticated;
grant all on public.bank_debts to service_role;

drop policy if exists "bank_debts_own" on public.bank_debts;
create policy "bank_debts_own" on public.bank_debts for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
