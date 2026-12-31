import { test } from "node:test";
import assert from "node:assert/strict";
import { placementStatus, placementDebits, undebited, debitsSince } from "./placements.js";
import { classify, monthlyTotals } from "./finance.js";

const fund = (id, o = {}) => ({ id, name: id, risk: 1, value_cents: null, value_on: null, ...o });
const V = { id: "v", placement_id: "p", kind: "versement", day: "2026-03-10", gross_cents: 300, levy_cents: 0, net_cents: 300, split: { a: 100, b: 200 }, debited: false };
const A = { id: "x", placement_id: "p", kind: "abondement", day: "2026-04-10", gross_cents: 110, levy_cents: 10, net_cents: 100, split: { a: 60, b: 40 }, debited: false };
const P = (o) => ({ id: "p", funds: [fund("a", o), fund("b")] });
const tx = (day, amount_cents, o = {}) => ({ account_id: "C", tx_key: day + amount_cents, day, amount_cents, currency: "EUR", label: "x", ...o });

test("abondement : en attente jusqu'à sa date, puis compté à part du versement", () => {
  const before = placementStatus(P(), [V, A], "2026-04-09"), after = placementStatus(P(), [V, A], "2026-04-10");
  assert.deepEqual([before.paid, before.bonus, before.value, before.gain, before.waiting.length], [300, 0, 300, null, 1]);
  assert.deepEqual([after.paid, after.bonus, after.value, after.gain, after.waiting.length], [300, 100, 400, null, 0]);
});

test("gain = valeur - versements - abondement net, même si l'abondement arrive après le relevé", () => {
  const p = P({ value_cents: 90, value_on: "2026-04-01" });
  for (const day of ["2026-04-02", "2026-04-20"]) {
    const s = placementStatus(p, [V, A], day);
    assert.equal(s.gain, -10);
    assert.equal(s.value - s.paid - s.bonus, s.gain);
  }
});

test("débit du versement : montant exact, date proche, choix de l'utilisateur respecté", () => {
  const ok = tx("2026-03-12", -300), far = tx("2026-06-12", -300), other = tx("2026-03-10", -299), plus = tx("2026-03-10", 300);
  assert.equal(placementDebits([V, A], [far, other, plus, ok]).get("v"), ok);
  assert.equal(placementDebits([V], [ok], [{ account_id: "C", tx_key: ok.tx_key, counted: true }]).size, 0);
  assert.equal(placementDebits([V, { ...V, id: "w" }], [ok]).size, 1);
  assert.equal(undebited([V, A], new Map(), "2026-05-01"), 300);
  assert.equal(undebited([V], new Map([["v", ok]]), "2026-05-01"), 0);
  assert.equal(undebited([{ ...V, debited: true }], new Map(), "2026-05-01"), 0);
  assert.equal(debitsSince([A, V]), "2026-03-02");
  assert.equal(debitsSince([]), undefined);
});

test("débit reconnu : ni une dépense, ni de l'argent disponible", () => {
  const t = tx("2026-04-02", -300), [c] = classify([t, tx("2026-01-01", -1)], [{ account_id: "C", tx_key: t.tx_key, counted: false, savings_id: null }]);
  assert.equal(c.counted, false);
  const pts = monthlyTotals(700, [{ id: "C", iban_last4: "0000" }], [c, tx("2026-01-01", -1)], "2026-04-05", 2);
  assert.deepEqual(pts.map((p) => p.cents), [1000, 700]);
});
