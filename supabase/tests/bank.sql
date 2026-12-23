-- Vérifie bank.sql : budget, remplacement des opérations, accès. Annule tout à la fin.
-- À lancer dans le SQL Editor après bank.sql ; la dernière ligne doit afficher OK.
begin;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'a@example.test'),
  ('00000000-0000-4000-8000-00000000000b', 'b@example.test');
insert into public.bank_accounts (id, user_id, account_key, uid, bank, name, currency) values
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-00000000000a', 'k1', 'u1', 'Banque test', 'Courant', 'EUR');

do $$
declare
  a constant uuid := '00000000-0000-4000-8000-00000000000a';
  acc constant uuid := '00000000-0000-4000-8000-0000000000a1';
  n int;
begin
  -- Budget : 3 automatiques + 1 manuelle par jour, connexion illimitée.
  for i in 1..3 loop
    assert public.bank_claim_sync(a, 'auto') is not null, 'auto accepté';
  end loop;
  assert public.bank_claim_sync(a, 'auto') is null, '4e auto refusée';
  assert public.bank_claim_sync(a, 'manual') is not null, 'manuelle acceptée';
  assert public.bank_claim_sync(a, 'manual') is null, '2e manuelle refusée';
  assert public.bank_claim_sync(a, 'connect') is not null, 'connexion hors budget';

  -- Historique : 1 ancienne, 1 récente, 1 en attente.
  n := public.bank_replace_transactions(acc, '2026-01-01', '[
    {"tx_key":"old","booked_on":"2026-01-05","day":"2026-01-05","amount_cents":-100,"currency":"EUR","label":"Ancienne","pending":false},
    {"tx_key":"new","booked_on":"2026-02-10","day":"2026-02-09","amount_cents":-200,"currency":"EUR","label":"Récente","pending":false},
    {"tx_key":"pen","booked_on":"2026-01-20","day":"2026-01-20","amount_cents":-300,"currency":"EUR","label":"En attente","pending":true}]');
  assert n = 3, '3 lignes écrites';

  -- Réponse vide : on ne perd rien.
  assert public.bank_replace_transactions(acc, '2026-01-01', '[]') = 0, 'vide = 0';
  assert (select count(*) from public.bank_transactions where account_id = acc) = 3, 'vide : rien effacé';

  -- Remplacement : la récente et l'en attente partent, l'ancienne reste.
  perform public.bank_replace_transactions(acc, '2026-02-01', '[
    {"tx_key":"n2","booked_on":"2026-02-11","day":"2026-02-11","amount_cents":500,"currency":"EUR","label":"Nouvelle","pending":false}]');
  assert (select array_agg(tx_key order by tx_key) from public.bank_transactions where account_id = acc) = array['n2','old'], 'remplacement';
end $$;

insert into public.bank_connections (session_id, user_id, bank, valid_until)
  values ('s1', '00000000-0000-4000-8000-00000000000a', 'Banque test', now());
insert into public.bank_tx_marks (user_id, account_id, tx_key, counted)
  values ('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000a1', 'old', false);

-- Fonctions réservées au serveur.
do $$
declare r text; f text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    foreach f in array array['public.bank_claim_sync(uuid,text)', 'public.bank_replace_transactions(uuid,date,jsonb)', 'public.bank_cron_secret()'] loop
      assert not has_function_privilege(r, f, 'execute'), r || ' ne doit pas exécuter ' || f;
    end loop;
    assert not has_table_privilege(r, 'public.bank_auth_requests', 'select'), 'demandes privées';
    assert not has_table_privilege(r, 'public.bank_sync_runs', 'select'), 'journal privé';
    assert not has_table_privilege(r, 'public.bank_transactions', 'insert'), 'opérations en lecture seule';
    assert not has_table_privilege(r, 'public.bank_accounts', 'update'), 'comptes en lecture seule';
  end loop;
  assert not has_table_privilege('anon', 'public.bank_transactions', 'select'), 'invité : rien';
end $$;

-- A voit ses lignes, B n'en voit aucune.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
do $$ begin
  assert (select count(*) from public.bank_transactions) = 2, 'A voit ses opérations';
  update public.bank_tx_marks set counted = true where tx_key = 'old';
  assert (select counted from public.bank_tx_marks where tx_key = 'old'), 'A change son choix';
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
do $$
begin
  assert (select count(*) from public.bank_accounts) = 0, 'B : comptes';
  assert (select count(*) from public.bank_transactions) = 0, 'B : opérations';
  assert (select count(*) from public.bank_connections) = 0, 'B : connexions';
  assert (select count(*) from public.bank_tx_marks) = 0, 'B : choix';
  begin
    insert into public.bank_tx_marks (account_id, tx_key, counted)
      values ('00000000-0000-4000-8000-0000000000a1', 'n2', false);
    raise exception 'B a pu marquer une opération de A';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'OK' as resultat;
rollback;
