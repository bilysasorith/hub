import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { expectedPayments, isWatched, lowBalance, lowKey, lowText } from "./low-balance.js";

const op = (day, amount_cents, label) => ({ day, amount_cents, label, currency: "EUR" });
const rent = [op("2026-09-28", -50000, "VIR INST DUPONT MARIE"), op("2026-11-02", -50000, "VIR SEPA DUPONT MARIE"), op("2026-12-01", -50000, "VIR SEPA DUPONT MARIE")];

test("paiement mensuel attendu", () => {
  assert.deepEqual(expectedPayments(rent, "2026-12-23").map((p) => [p.day, p.cents]), [["2027-01-01", 50000]]);
  assert.equal(expectedPayments(rent, "2026-12-10").length, 0, "trop loin");
  assert.equal(expectedPayments(rent, "2027-01-04")[0].day, "2027-01-04", "en retard de quelques jours");
  assert.equal(expectedPayments(rent, "2027-01-10").length, 0, "arrêté");
});
test("dépense ponctuelle, montant différent ou rentrée : pas de prévision", () => {
  assert.equal(expectedPayments([op("2026-12-01", -9000, "CB SHOP")], "2026-12-23").length, 0);
  assert.equal(expectedPayments([op("2026-11-01", -2000, "CB SHOP"), op("2026-12-01", -9000, "CB SHOP")], "2026-12-23").length, 0);
  assert.equal(expectedPayments([op("2026-11-01", 9000, "VIR X SA"), op("2026-12-01", 9000, "VIR X SA")], "2026-12-23").length, 0);
});
test("solde bas maintenant, bientôt, ou pas", () => {
  assert.equal(lowBalance(9999, [], "2026-12-23").when, "now");
  assert.equal(lowBalance(10000, [], "2026-12-23"), null);
  const soon = lowBalance(55000, rent, "2026-12-23");
  assert.deepEqual([soon.when, soon.cents, lowKey(soon)], ["soon", 5000, "low|soon|2027-01-01"]);
  assert.equal(lowBalance(60000, rent, "2026-12-23"), null);
  assert.equal(lowText(lowBalance(30000, rent, "2026-12-23")).title, "Risque de découvert");
  assert.match(lowText(lowBalance(-123456, [], "2026-12-23")).body, /-1 234,56 €/);
});
test("fin de mois courte", () => {
  assert.equal(expectedPayments([op("2026-12-31", -100, "CB ABO"), op("2027-01-31", -100, "CB ABO")], "2027-02-20")[0].day, "2027-02-28");
});
test("compte surveillé", () => {
  const a = { bank: "Caisse d'Epargne X", iban_last4: "0000", balance_cents: 1, currency: "EUR" };
  assert.equal(isWatched(a), true);
  assert.equal(isWatched({ ...a, bank: "Boursorama Banque" }), false);
  assert.equal(isWatched({ ...a, balance_cents: null }), false);
});
test("la copie de la fonction Supabase est identique (cp lib/low-balance.js supabase/functions/_shared/)", () => {
  const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.equal(read("./low-balance.js"), read("../supabase/functions/_shared/low-balance.js"));
});
