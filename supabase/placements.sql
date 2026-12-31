-- Finances : épargne bloquée (PEE…), saisie à la main. Séparée de l'argent disponible.
-- Aucun montant réel ici : le dépôt est public. Idempotent. À lancer APRÈS bank.sql.

create table if not exists public.bank_placements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 40),
  bank text not null default '',
  blocked_years int check (blocked_years > 0),
  early_on date,                      -- déblocage anticipé possible à partir de ce jour
  funds jsonb not null default '[]',  -- [{ id, name, risk, value_cents, value_on }] ; valeur nulle = jamais relevée
  created_at timestamptz not null default now(),
  unique (user_id, id)
);

create table if not exists public.bank_placement_flows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  placement_id uuid not null,
  kind text not null check (kind in ('versement', 'abondement')),
  day date not null,                  -- compte à partir de ce jour ; dans le futur = en attente
  gross_cents bigint not null check (gross_cents > 0),
  levy_cents bigint not null default 0 check (levy_cents >= 0),
  net_cents bigint not null check (net_cents > 0),
  split jsonb not null,               -- { id du fonds: centimes }
  debited boolean not null default false, -- versement confirmé débité à la main
  created_at timestamptz not null default now(),
  check (net_cents = gross_cents - levy_cents),
  foreign key (user_id, placement_id) references public.bank_placements(user_id, id) on delete cascade
);

alter table public.bank_placements      enable row level security;
alter table public.bank_placement_flows enable row level security;
revoke all on public.bank_placements, public.bank_placement_flows from anon, authenticated;
grant select, insert, update, delete on public.bank_placements, public.bank_placement_flows to authenticated;
grant all on public.bank_placements, public.bank_placement_flows to service_role;

drop policy if exists "bank_placements_own" on public.bank_placements;
create policy "bank_placements_own" on public.bank_placements for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "bank_placement_flows_own" on public.bank_placement_flows;
create policy "bank_placement_flows_own" on public.bank_placement_flows for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

notify pgrst, 'reload schema';
