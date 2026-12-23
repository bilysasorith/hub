-- Vérifie savings.sql : accès, liens, suppression. Annule tout à la fin ; doit afficher OK.
begin;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'a@example.test'),
  ('00000000-0000-4000-8000-00000000000b', 'b@example.test');
insert into public.bank_accounts (id, user_id, account_key, uid, bank) values
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-00000000000a', 'k1', 'u1', 'Banque test'),
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-00000000000b', 'k2', 'u2', 'Banque test');

do $$ begin
  assert not has_table_privilege('anon', 'public.bank_savings', 'select'), 'invité : livrets';
  assert not has_table_privilege('anon', 'public.bank_rules', 'select'), 'invité : règles';
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
insert into public.bank_savings (id, name, balance_cents, balance_on) values ('00000000-0000-4000-8000-0000000000c1', 'Livret A', 100000, '2026-12-01');
insert into public.bank_tx_marks (account_id, tx_key, counted, savings_id) values ('00000000-0000-4000-8000-0000000000a1', 't1', false, '00000000-0000-4000-8000-0000000000c1');
insert into public.bank_rules (label_key, outgoing, savings_id) values ('vir livret', true, '00000000-0000-4000-8000-0000000000c1');
do $$ begin
  begin
    update public.bank_tx_marks set counted = true where tx_key = 't1';
    raise exception 'une opération reliée à un livret ne peut pas compter';
  exception when check_violation then null; end;
  begin
    insert into public.bank_savings (name, balance_cents, balance_on) values ('  ', 0, '2026-12-01');
    raise exception 'nom vide accepté';
  exception when check_violation then null; end;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
do $$ begin
  assert (select count(*) from public.bank_savings) = 0, 'B : livrets';
  assert (select count(*) from public.bank_rules) = 0, 'B : règles';
  begin
    insert into public.bank_tx_marks (account_id, tx_key, counted, savings_id) values ('00000000-0000-4000-8000-0000000000b1', 'x', false, '00000000-0000-4000-8000-0000000000c1');
    raise exception 'B a relié une opération au livret de A';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.bank_rules (label_key, outgoing, savings_id) values ('x', true, '00000000-0000-4000-8000-0000000000c1');
    raise exception 'B a créé une règle sur le livret de A';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.bank_savings (user_id, name, balance_cents, balance_on) values ('00000000-0000-4000-8000-00000000000a', 'Intrus', 0, '2026-12-01');
    raise exception 'B a créé un livret chez A';
  exception when insufficient_privilege then null; end;
end $$;

-- Suppression : le virement choisi à la main reste non compté, la règle disparaît.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
delete from public.bank_savings;
do $$ begin
  assert (select not counted and savings_id is null and user_id is not null from public.bank_tx_marks where tx_key = 't1'), 'choix gardé';
  assert (select count(*) from public.bank_rules) = 0, 'règle supprimée';
end $$;
reset role;
select 'OK' as resultat;
rollback;
