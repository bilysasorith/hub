import { test } from "node:test";
import assert from "node:assert/strict";
import { toCents, mapTransactions, pickBalance, mapAccounts, fallbackFrom, syncFrom } from "./bank.js";

const TODAY = "2026-12-23";
const tx = (o = {}) => ({
  transaction_amount: { amount: "23.40", currency: "EUR" }, credit_debit_indicator: "DBIT", status: "BOOK",
  booking_date: "2026-12-22", value_date: "2026-12-22", transaction_date: "2026-12-20", creditor: { name: "Supermarché" }, ...o,
});

test("montants en centimes, sans erreur d'arrondi", () => {
  assert.equal(toCents("1234.56"), 123456);
  assert.equal(toCents("0.29"), 29);
  assert.equal(toCents("-5"), -500);
  assert.equal(toCents("7.5"), 750);
  assert.throws(() => toCents("abc"));
});

test("achat : sortie négative, jour de l'achat, date de comptabilisation gardée", async () => {
  const [r] = await mapTransactions([tx()], TODAY);
  assert.deepEqual([r.amount_cents, r.day, r.booked_on, r.pending, r.label, r.currency],
    [-2340, "2026-12-20", "2026-12-22", false, "Supermarché", "EUR"]);
});

test("montant déjà signé par la banque : le sens vient de l'indicateur", async () => {
  const [r] = await mapTransactions([tx({ transaction_amount: { amount: "-23.40", currency: "EUR" } })], TODAY);
  assert.equal(r.amount_cents, -2340);
});

test("dates manquantes : repli jusqu'à aujourd'hui", async () => {
  const [a] = await mapTransactions([tx({ transaction_date: null })], TODAY);
  assert.equal(a.day, "2026-12-22");
  const [b] = await mapTransactions([tx({ transaction_date: null, booking_date: null, value_date: null, status: "PDNG" })], TODAY);
  assert.deepEqual([b.day, b.booked_on, b.pending], [TODAY, TODAY, true]);
});

test("deux achats identiques le même jour : deux lignes, clés stables", async () => {
  const twice = await mapTransactions([tx(), tx()], TODAY);
  assert.equal(new Set(twice.map((x) => x.tx_key)).size, 2);
  const again = await mapTransactions([tx(), tx()], TODAY);
  assert.deepEqual(again.map((x) => x.tx_key), twice.map((x) => x.tx_key));
});

test("opérations annulées, refusées ou programmées ignorées", async () => {
  const r = await mapTransactions(["BOOK", "PDNG", "HOLD", "CNCL", "RJCT", "SCHD"].map((status) => tx({ status })), TODAY);
  assert.deepEqual(r.map((x) => x.pending), [false, true, true]);
});

test("libellé : contrepartie selon le sens, puis motif, puis texte par défaut", async () => {
  const [credit, info, none] = await mapTransactions([
    tx({ credit_debit_indicator: "CRDT", creditor: { name: "Moi" }, debtor: { name: "Employeur" } }),
    tx({ creditor: null, remittance_information: ["CARTE  20/12", "BOULANGERIE"] }),
    tx({ creditor: null, remittance_information: [] }),
  ], TODAY);
  assert.deepEqual([credit.label, credit.amount_cents], ["Employeur", 2340]);
  assert.equal(info.label, "CARTE 20/12 BOULANGERIE");
  assert.equal(none.label, "Opération sans libellé");
});

test("comptes : clé stable après reconnexion, une par devise", () => {
  const acc = (o) => ({ uid: "u", identification_hash: "h", currency: "EUR", account_id: { iban: "FR7600001234" }, ...o });
  const [a] = mapAccounts([acc({ product: "Compte courant" })]);
  assert.deepEqual(a, { account_key: "h|EUR", uid: "u", name: "Compte courant", iban_last4: "1234", currency: "EUR" });
  assert.equal(mapAccounts([acc({ uid: "autre" })])[0].account_key, "h|EUR");
  assert.equal(mapAccounts([acc({ identification_hash: null })])[0].account_key, "FR7600001234|EUR");
  assert.equal(mapAccounts([{ uid: "u" }])[0].account_key, "u|");
  // Même IBAN, deux devises (Revolut), ou deux comptes indiscernables : aucun n'écrase l'autre.
  const multi = mapAccounts([acc({ uid: "1" }), acc({ uid: "2", currency: "USD" }), acc({ uid: "3" })]);
  assert.equal(new Set(multi.map((x) => x.account_key)).size, 3);
});

test("comptes : nom selon le type, jamais le titulaire ; sans uid ignoré", () => {
  const [a, b] = mapAccounts([{ uid: "1", name: "M. TITULAIRE", cash_account_type: "CARD", currency: "XXX" }, { uid: "2" }, { uid: null }]);
  assert.deepEqual([a.name, a.currency, b.name], ["Carte", null, "Compte"]);
  assert.equal(mapAccounts(undefined).length, 0);
});

test("solde : disponible avant comptable, liste vide tolérée", () => {
  const b = (balance_type, amount, currency = "EUR") => ({ balance_type, balance_amount: { amount, currency } });
  assert.deepEqual(pickBalance([b("CLBD", "10.00"), b("ITAV", "8.50")]), { cents: 850, currency: "EUR" });
  assert.deepEqual(pickBalance([b("ITAV", "1.00", "XXX"), b("OTHR", "2.00")]), { cents: 200, currency: "EUR" });
  assert.equal(pickBalance([]), null);
  assert.equal(pickBalance(undefined), null);
});

test("période de synchro", () => {
  assert.equal(syncFrom(TODAY, null), "2026-09-24");
  assert.equal(syncFrom(TODAY, "2026-12-20"), "2026-12-10");
  // Banque reconnectée après une longue pause : pas de trou dans l'historique, 90 jours au plus.
  assert.equal(syncFrom(TODAY, "2026-10-04"), "2026-09-24");
  assert.equal(syncFrom(TODAY, "2026-10-14"), "2026-10-04");
});

test("période refusée par la banque : date de repli", () => {
  assert.equal(fallbackFrom(TODAY, "2026-09-24", "more than 62 days"), "2026-10-23");
  assert.equal(fallbackFrom(TODAY, "2026-09-24", "Wrong transactions period requested"), "2026-10-24"); // sans nombre : 60 jours
  assert.equal(fallbackFrom(TODAY, "2026-11-01", "Wrong transactions period requested"), "2026-11-23"); // déjà sous 60 : 30 jours
});

test("le motif est gardé à côté du nom du bénéficiaire", async () => {
  const [r] = await mapTransactions([tx({ credit_debit_indicator: "DBIT", creditor: { name: "M Dupont" }, remittance_information: ["Livret  A"] })], TODAY);
  assert.deepEqual([r.label, r.memo], ["M Dupont", "Livret A"]);
});
