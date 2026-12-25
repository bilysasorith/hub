import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, ownNames, dropCardCopies, monthSummary, spentByDay, spentBetween, fmtMoney, consentWarning, toggleMark, labelKey, savingsBalance, parseMoney, monthlyTotals, debtKey, debtStatus } from "./finance.js";

let n = 0;
const tx = (account_id, day, amount_cents, o = {}) => ({ account_id, tx_key: `t${++n}`, day, amount_cents, currency: "EUR", label: "x", pending: false, ...o });
const mark = (t, counted) => ({ account_id: t.account_id, tx_key: t.tx_key, counted });
const eur = (txs, marks = [], month = "2026-12") => monthSummary(classify(txs, marks), month).EUR;

test("achat par carte envoyé sur le compte et sur la carte : compté une fois", () => {
  const op = (acc, label, o = {}) => tx(acc, "2026-11-11", -850, { booked_on: "2026-11-13", label, ...o });
  const a = op("A", "CARTE 11/11/26 SHOP CB*0000"), usd = op("A", "CARTE 11/11/26 SHOP CB*0000 10,95 USD");
  assert.deepEqual(dropCardCopies([op("C", "CARTE 11/11/26 SHOP"), a, usd, op("C", "CARTE 11/11/26 SHOP 10,95 USD")]), [a, usd]);
  const kept = [a, op("C", "CARTE 11/11/26 SHOP", { amount_cents: -900 }), op("C", "CARTE 11/11/26 AUTRE"), op("A", "CARTE 11/11/26 SHOP")];
  assert.deepEqual(dropCardCopies(kept), kept);
  assert.equal(dropCardCopies([a, op("C", "CARTE 11/11/26 SHOP"), op("C", "CARTE 11/11/26 SHOP")]).length, 2);
});

test("virement à son propre nom : interne même sans l'autre compte", () => {
  const pair = [tx("A", "2026-11-03", -400, { label: "VIR INST DUPONT MARIE" }), tx("B", "2026-11-03", 400, { label: "VIR INST M DUPONT MARIE" }),
    tx("A", "2026-11-05", -70, { label: "VIR SEPA LOYER MARTIN" }), tx("B", "2026-11-05", 70, { label: "VIR INST AUTRE NOM" })];
  const own = ownNames(pair);
  assert.deepEqual([...own], ["dupont marie"]);
  const inside = (label, cents = -900, marks) => { const t = tx("A", "2026-12-01", cents, { label }); return classify([t], marks && marks(t), [], [], own)[0]; };
  assert.equal(inside("VIR SEPA M DUPONT MARIE").counted, false);
  assert.equal(inside("VIR INST Marie DUPONT", 900).internal, true);
  assert.equal(inside("VIR INST DUPONT PAUL").counted, true);
  assert.equal(inside("VIR Virement de Marie DUPONT M MARTIN PAUL").counted, true);
  assert.equal(inside("CB DUPONT MARIE").counted, true);
  assert.equal(inside("VIR SEPA M DUPONT MARIE", -900, (t) => [mark(t, true)]).counted, true);
  assert.equal(ownNames([]).size, 0);
});

test("chiffre d'affaires viré depuis un autre compte à son nom : compté comme entrée", () => {
  const own = new Set(["dupont marie"]), keys = ["vir inst dupont marie"];
  const get = (t, marks = []) => classify([t], marks, [], [], own, keys)[0];
  const a = tx("A", "2026-12-01", 900, { label: "VIR INST DUPONT Marie" });
  assert.deepEqual([get(a).counted, get(a).internal, get(a).income], [true, false, true]);
  assert.equal(get(a, [mark(a, false)]).counted, false);
  assert.equal(get(tx("A", "2026-12-01", -900, { label: "VIR INST DUPONT Marie" })).counted, false);
  assert.equal(get(tx("A", "2026-12-01", 900, { label: "VIR SEPA M DUPONT MARIE" })).counted, false);
});

test("entrées, sorties et reste", () => {
  assert.deepEqual(eur([tx("A", "2026-12-01", 115000), tx("A", "2026-12-02", -41230), tx("A", "2026-11-30", -999)]),
    { in: 115000, out: 41230, net: 73770 });
});

test("virement entre deux comptes : exclu à 3 jours, compté à 4", () => {
  assert.equal(eur([tx("A", "2026-12-10", -5000), tx("B", "2026-12-13", 5000)]), undefined);
  assert.deepEqual(eur([tx("A", "2026-12-10", -5000), tx("B", "2026-12-14", 5000)]), { in: 5000, out: 5000, net: 0 });
});

test("même compte ou devises différentes : pas un virement interne", () => {
  assert.equal(eur([tx("A", "2026-12-10", -5000), tx("A", "2026-12-10", 5000)]).out, 5000);
  assert.equal(eur([tx("A", "2026-12-10", -5000), tx("B", "2026-12-10", 5000, { currency: "USD" })]).out, 5000);
});

test("deux entrées possibles : une seule paire, la plus proche", () => {
  const far = tx("B", "2026-12-12", 5000), near = tx("B", "2026-12-10", 5000);
  const c = classify([tx("A", "2026-12-10", -5000), far, near], []);
  assert.deepEqual(c.map((t) => t.internal), [true, false, true]);
});

test("remboursement d'un ami pris pour un virement : « Compter » rétablit les deux lignes", () => {
  const spent = tx("A", "2026-12-10", -2000), refund = tx("B", "2026-12-11", 2000);
  assert.equal(eur([spent, refund]), undefined);
  assert.deepEqual(eur([spent, refund], [mark(spent, true)]), { in: 2000, out: 2000, net: 0 });
});

test("« Ne pas compter » retire un virement vers un livret, sans changer le reste", () => {
  const saving = tx("A", "2026-12-05", -30000), food = tx("A", "2026-12-06", -1000);
  assert.deepEqual(eur([saving, food], [mark(saving, false)]), { in: 0, out: 1000, net: -1000 });
});

test("la même clé sur deux comptes ne partage pas son choix", () => {
  const a = tx("A", "2026-12-05", -100, { tx_key: "k" }), b = tx("B", "2026-12-05", -200, { tx_key: "k" });
  assert.equal(eur([a, b], [mark(a, false)]).out, 200);
});

test("virement à cheval sur deux mois : exclu des deux", () => {
  const list = [tx("A", "2026-12-31", -5000), tx("B", "2027-01-02", 5000)];
  assert.equal(eur(list), undefined);
  assert.equal(eur(list, [], "2027-01"), undefined);
});

test("autres devises à part ; dépenses par jour et par semaine en euros", () => {
  const c = classify([tx("A", "2026-12-21", -6300), tx("A", "2026-12-21", -1000), tx("A", "2026-12-27", -1340),
    tx("A", "2026-12-28", -9900), tx("A", "2026-12-22", 5000), tx("A", "2026-12-22", -700, { currency: "USD" })], []);
  assert.equal(monthSummary(c, "2026-12").USD.out, 700);
  assert.deepEqual([...spentByDay(c)], [["2026-12-21", 7300], ["2026-12-27", 1340], ["2026-12-28", 9900]]);
  assert.equal(spentBetween(c, "2026-12-21", "2026-12-27"), 8640);
});

test("montants affichés à la française", () => {
  assert.equal(fmtMoney(123456).replace(/\s/g, " "), "1 234,56 €");
  assert.equal(fmtMoney(-2340).replace(/\s/g, " "), "−23,40 €");
});

test("fin de l'accès bancaire", () => {
  const now = new Date("2026-12-23T00:00:00Z");
  assert.equal(consentWarning("2027-01-05T00:00:00Z", now), "soon");
  assert.equal(consentWarning("2026-12-22T00:00:00Z", now), "expired");
  assert.equal(consentWarning("2027-03-01T00:00:00Z", now), null);
  assert.equal(consentWarning(null, now), null);
});

test("choix à la main : « revenir à l'automatique » efface le choix au lieu d'en ajouter un", () => {
  const spent = tx("A", "2026-12-10", -2000), refund = tx("B", "2026-12-11", 2000), food = tx("A", "2026-12-12", -500);
  const all = [spent, refund, food];
  assert.equal(toggleMark(all, [], spent), true);                       // virement interne → compter
  assert.equal(toggleMark(all, [mark(spent, true)], spent), null);      // puis retour à l'automatique
  assert.equal(toggleMark(all, [], food), false);                       // dépense → ne pas compter
  assert.equal(toggleMark(all, [mark(food, false)], food), null);
});

const LA = "livret-a", LDDS = "ldds";
const rule = (label, savings_id, outgoing = true) => ({ label_key: labelKey(label), outgoing, savings_id });

test("libellé d'une règle : sans accents, casse, chiffres ni ponctuation", () => {
  assert.equal(labelKey("VIR Épargne 20/12 réf. 4589"), "vir epargne ref");
  assert.equal(labelKey("vir epargne 03/01 REF 77"), "vir epargne ref");
  assert.equal(labelKey("Opération sans libellé"), "");
  assert.equal(labelKey("12/12 4589"), "");
});

test("virement relié à un livret : hors totaux, livret indiqué", () => {
  const t = tx("A", "2026-12-05", -20000), food = tx("A", "2026-12-06", -1000);
  const m = [{ ...mark(t, false), savings_id: LA }];
  assert.equal(eur([t, food], m).out, 1000);
  assert.equal(classify([t], m)[0].savings_id, LA);
  assert.equal(spentBetween(classify([t, food], m), "2026-12-01", "2026-12-31"), 1000);
});

test("règle : même libellé et même sens, passé et futur", () => {
  const list = [tx("A", "2026-11-05", -100, { label: "VIR LIVRET 05/11" }), tx("A", "2026-12-05", -200, { label: "Vir livret 05/12" }),
    tx("A", "2026-12-06", 300, { label: "VIR LIVRET 06/12" }), tx("A", "2026-12-07", -400, { label: "Courses" }),
    tx("A", "2026-12-08", -500, { label: "VIR LIVRET", currency: "USD" })];
  assert.deepEqual(classify(list, [], [rule("vir livret", LA)]).map((t) => t.savings_id), [LA, LA, null, null, null]);
});

test("le choix sur une opération l'emporte sur la règle", () => {
  const t = tx("A", "2026-12-05", -200, { label: "VIR LIVRET" }), rules = [rule("vir livret", LA)];
  const other = classify([t], [{ ...mark(t, false), savings_id: LDDS }], rules)[0];
  assert.equal(other.savings_id, LDDS);
  const counted = classify([t], [mark(t, true)], rules)[0];
  assert.deepEqual([counted.counted, counted.savings_id], [true, null]);
  assert.equal(toggleMark([t], [], t, rules), true);
  assert.equal(toggleMark([t], [mark(t, true)], t, rules), null);
});

test("une opération reliée par une règle ne sert pas à un virement interne", () => {
  const c = classify([tx("A", "2026-12-05", -200, { label: "VIR LIVRET" }), tx("B", "2026-12-05", 200, { label: "Ami" })], [], [rule("vir livret", LA)]);
  assert.deepEqual(c.map((t) => t.internal), [false, false]);
});

test("solde du livret : seuls les virements après la saisie le font bouger", () => {
  const s = { id: LA, balance_cents: 100000, balance_on: "2026-12-10" };
  const flag = (t) => ({ ...t, savings_id: LA });
  const list = [flag(tx("A", "2026-12-10", -5000)), flag(tx("A", "2026-12-11", -20000)), flag(tx("A", "2026-12-12", 3000)),
    { ...tx("A", "2026-12-12", -700), savings_id: LDDS }, { ...tx("A", "2026-12-12", -900), savings_id: null }];
  assert.equal(savingsBalance(s, list), 117000);
});

test("montant saisi à la main", () => {
  assert.equal(parseMoney("2 750,50 €"), 275050);
  assert.equal(parseMoney("2\u202f750.5"), 275050);
  assert.equal(parseMoney("0"), 0);
  for (const bad of ["", "abc", "-5", "1,234", "1.234,56"]) assert.equal(parseMoney(bad), null);
});

test("argent par mois : on remonte depuis le total du jour", () => {
  const accs = [{ id: "A", iban_last4: "1111", currency: "EUR" }, { id: "C", iban_last4: null, currency: "EUR" }];
  const list = [tx("A", "2026-10-15", 700), tx("A", "2026-11-30", -100), tx("A", "2026-12-01", 5000), tx("A", "2026-12-10", -2000),
    tx("C", "2026-12-11", -900), { ...tx("A", "2026-12-12", -4000), savings_id: "la" }];
  assert.deepEqual(monthlyTotals(10000, accs, list, "2026-12-23"),
    [{ month: "2026-10", cents: 7100 }, { month: "2026-11", cents: 7000 }, { month: "2026-12", cents: 10000 }]);
});

test("argent par mois : janvier, limite de mois et historique le plus court", () => {
  const accs = [{ id: "A", iban_last4: "1" }, { id: "B", iban_last4: "2" }];
  const list = [tx("A", "2026-06-02", 1), tx("B", "2026-12-05", 1), tx("A", "2027-01-02", -300)];
  assert.deepEqual(monthlyTotals(500, accs, list, "2027-01-03"), [{ month: "2026-12", cents: 800 }, { month: "2027-01", cents: 500 }]);
  assert.equal(monthlyTotals(500, accs, [], "2027-01-03").length, 1);
  assert.equal(monthlyTotals(500, accs, [tx("A", "2026-06-02", 1), tx("A", "2027-01-02", 1)], "2027-01-03", 3).length, 3);
});

test("nom du livret écrit dans le motif : relié tout seul, dans les deux sens", () => {
  const sav = [{ id: LA, name: "Livret A" }, { id: LDDS, name: "Livret A Papa" }];
  const list = [tx("A", "2026-12-05", -200, { label: "M DUPONT", memo: "Livret A 05/12" }), tx("A", "2026-12-06", 300, { label: "VIR LIVRET A" }),
    tx("A", "2026-12-07", -100, { memo: "livret a papa" }), tx("A", "2026-12-08", -100, { memo: "livret anniversaire" }),
    tx("A", "2026-12-09", -100, { memo: "livret a", currency: "USD" })];
  assert.deepEqual(classify(list, [], [], sav).map((t) => t.savings_id), [LA, LA, LDDS, null, null]);
  assert.equal(classify([list[0]], [mark(list[0], true)], [], sav)[0].savings_id, null); // le choix à la main l'emporte
  assert.equal(toggleMark(list, [], list[0], [], sav), true);
  const s = { id: LA, balance_cents: 1000, balance_on: "2026-12-01" };
  assert.equal(savingsBalance(s, classify(list, [], [], sav)), 900); // +2 € versés, −3 € retirés
});

test("dette : le reste baisse à chaque virement, avec le rythme et la fin estimée", () => {
  assert.equal(debtKey("VIR SEPA DUPONT MARIE"), "dupont marie");
  const d = { match_key: "dupont marie", total_cents: 2000000, left_cents: 100000, left_on: "2026-12-10" };
  const p = (day, cents, o) => tx("A", day, cents, { label: "VIR SEPA DUPONT MARIE", ...o });
  const list = [p("2026-11-05", -30000), p("2026-12-05", -30000), p("2026-12-20", -10000), p("2026-12-21", 5000), p("2026-12-21", -900, { label: "DUPONT" })];
  assert.deepEqual(debtStatus(d, list, list, "2026-12-23"), { left: 90000, paid: 1910000, monthly: 35000, end: "2027-03" });
  assert.deepEqual(debtStatus(d, [], [], "2026-12-23"), { left: 100000, paid: 1900000, monthly: null, end: null });
  assert.equal(debtStatus(d, [p("2026-12-11", -100001)], [], "2026-12-23").left, 0);
});

test("copie de carte : la fin du libellé remplacée par le numéro", () => {
  const op = (account_id, label, extra = {}) => ({ account_id, tx_key: label, day: "2026-12-05", booked_on: "2026-12-08", amount_cents: -1800, currency: "EUR", label, pending: false, ...extra });
  const a = op("compte", "CARTE 05/12/26 BOUTIQUE* ABO CB*1234"), b = op("carte", "CARTE 05/12/26 BOUTIQUE* ABO SUB");
  assert.deepEqual(dropCardCopies([b, a]), [a]);
  assert.equal(dropCardCopies([a, op("carte", "CARTE 05/12/26 AUTRE")]).length, 2, "autre commerce : gardé");
  assert.equal(dropCardCopies([a, b, { ...b, tx_key: "2" }]).length, 2, "deux achats sur la carte : un seul effacé");
});

test("copie de carte en attente : lignes identiques sur deux comptes", () => {
  const op = (account_id, tx_key, extra = {}) => ({ account_id, tx_key, day: "2026-12-24", booked_on: "2026-12-24", amount_cents: -199, currency: "EUR", label: "boutique", pending: true, ...extra });
  const ref = op("compte", "r", { label: "CARTE X CB*1234", amount_cents: -500, pending: false });
  assert.deepEqual(dropCardCopies([op("carte", "a"), op("compte", "b"), ref]).map((t) => t.tx_key), ["b", "r"]);
  assert.equal(dropCardCopies([op("compte", "a"), op("compte", "b")]).length, 2, "deux achats sur le même compte : gardés");
  assert.equal(dropCardCopies([op("carte", "a", { pending: false }), op("compte", "b", { pending: false })]).length, 2, "déjà débités : gardés");
});
