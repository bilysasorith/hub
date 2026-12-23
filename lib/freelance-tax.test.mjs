import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { contribution, freelanceTax, isIncome } from "./freelance-tax.js";

const settings = { start_on: "2026-09-10", acre_until: "2027-06-30", salary: "inconnu", cfe_done: true };
const income = (day, amount_cents) => ({ day, amount_cents });
const run = (o = {}, today = "2026-12-24") => freelanceTax({ settings: { ...settings, ...o.settings }, rows: o.rows || [], incomes: o.incomes || [], urssaf: o.urssaf || [] }, today);

test("cotisations arrondies à l'euro, avec et sans ACRE", () => {
  assert.equal(contribution(100000, "2027-06", "2027-06-30"), 13000);
  assert.equal(contribution(100000, "2027-07", "2027-06-30"), 25800);
  assert.equal(contribution(131000, "2026-10", "2027-06-30"), 17100);
  assert.equal(contribution(0, "2026-10", null), 0);
});
test("montant saisi prioritaire, paiement retrouvé dans la banque", () => {
  const r = run({ rows: [{ month: "2026-09", revenue_cents: 0, done: true }, { month: "2026-10", revenue_cents: 100000, done: true }],
    incomes: [income("2026-10-02", 5), income("2026-11-03", 100000), income("2026-12-03", 200000)], urssaf: [income("2026-12-05", -13000)] });
  assert.deepEqual(r.months.map((m) => [m.month, m.revenue, m.done]), [["2026-09", 0, true], ["2026-10", 100000, true], ["2026-11", 100000, true], ["2026-12", 200000, false]]);
  assert.deepEqual([r.revenue, r.charges, r.toPay, r.next.month, r.next.deadline], [400000, 52000, 26000, "2026-12", "2027-01-31"]);
  assert.equal(r.tax, 29000);
  assert.equal(r.aside, 55000);
  assert.equal(r.reminders.length, 0);
});
test("un paiement ne règle qu'un mois, et pas un autre montant", () => {
  const r = run({ incomes: [income("2026-10-03", 100000), income("2026-11-03", 100000)], urssaf: [income("2026-11-05", -13000), income("2026-12-05", -9000)] });
  assert.deepEqual(r.months.map((m) => m.done), [false, true, false, false]);
});
test("apprenti : pas de réserve d'impôt ; impôt de l'an passé gardé jusqu'à l'été", () => {
  const rows = [{ month: "2026-10", revenue_cents: 100000, done: true }];
  assert.equal(run({ rows, settings: { salary: "apprenti" } }).tax, 0);
  assert.equal(run({ rows }, "2027-03-01").tax, 7300);
  assert.equal(run({ rows }, "2027-10-01").tax, 0);
});
test("virement reçu reconnu comme chiffre d'affaires", () => {
  const t = (label, amount_cents = 1) => ({ label, amount_cents, currency: "EUR" }), keys = ["vir inst dupont marie"];
  assert.equal(isIncome(t("VIR INST DUPONT Marie 12"), keys), true);
  assert.equal(isIncome(t("VIR INST DUPONT Marie", -1), keys), false);
  assert.equal(isIncome(t("VIR INST M DUPONT MARIE"), keys), false);
  assert.equal(isIncome(t("VIR INST DUPONT Marie"), []), false);
});
test("rappels", () => {
  const done = (...m) => m.map((month) => ({ month, revenue_cents: 0, done: true }));
  const keys = (o, day) => run(o, day).reminders.map((x) => x.key);
  assert.deepEqual(keys({ rows: done("2026-09", "2026-10") }, "2026-12-10"), []);
  assert.deepEqual(keys({ rows: done("2026-09", "2026-10") }, "2026-12-20"), ["tax|urssaf|2026-11|debut"]);
  assert.deepEqual(keys({ rows: done("2026-09", "2026-10") }, "2026-12-29"), ["tax|urssaf|2026-11|fin"]);
  assert.deepEqual(keys({ rows: done("2026-09", "2026-10") }, "2027-01-02"), ["tax|urssaf|2026-11|retard"]);
  const all = done("2026-09", "2026-10", "2026-11");
  assert.deepEqual(keys({ rows: all, settings: { cfe_done: false } }, "2026-12-24"), ["tax|cfe|2026|debut"]);
  assert.deepEqual(keys({ rows: all, settings: { acre_until: "2026-12-31" } }, "2026-12-24"), ["tax|acre|2026-12-31"]);
  assert.deepEqual(keys({ rows: [...all, { month: "2026-12", revenue_cents: 2000000, done: false }] }, "2026-12-24"), ["tax|tva|2026"]);
});
test("la copie de la fonction Supabase est identique (cp lib/freelance-tax.js supabase/functions/_shared/)", () => {
  const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.equal(read("./freelance-tax.js"), read("../supabase/functions/_shared/freelance-tax.js"));
});
