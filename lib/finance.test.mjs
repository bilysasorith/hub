import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, monthSummary, spentByDay, spentBetween, fmtMoney, consentWarning, toggleMark } from "./finance.js";

let n = 0;
const tx = (account_id, day, amount_cents, o = {}) => ({ account_id, tx_key: `t${++n}`, day, amount_cents, currency: "EUR", label: "x", pending: false, ...o });
const mark = (t, counted) => ({ account_id: t.account_id, tx_key: t.tx_key, counted });
const eur = (txs, marks = [], month = "2026-12") => monthSummary(classify(txs, marks), month).EUR;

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
