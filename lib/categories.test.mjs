import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryOf, spendByCategory } from "./categories.js";

test("libellés courants", () => {
  const cases = { "CARREFOUR CITY 75013": "courses", "CB E.LECLERC 12/12": "courses", "Mc Donald's Paris": "restos", "UBER EATS": "restos", "UBER *TRIP": "transport",
    "SNCF-VOYAGEURS": "transport", "CB ANTTripcom FACT 010126 000000******0": "transport", "CB Ma Carte Cadeau FACT 010126": "transport", "AIRBNB": "transport", "CB HSN STORE.COM FACT 010126": "entretien", "CB SUNDAY.DE FACT 010126": "entretien", "CB SC-INST WINDSLI FACT 010126": "entretien", "CB BLUE CORNER FRA FACT 010126": "entretien", "CB Chez Mamie FACT 010126": "restos", "CB GRAVITY GAME UN FACT 010126": "shopping", "CB Fresha Linupski FACT 010126": "entretien", "CB dost grill FACT 010126": "restos", "CB COMPTOIR DE ILE FACT 010126": "restos", "CB easyJetAB1C23 FACT 010126": "transport", "CB ACHAT SFRENLIGN FACT 010126": "shopping", "PRLV SFR": "logement", "* COTIS FORMULE CONFORT": "logement", "* COM INTERV CARTE": "logement", "CB XSOLLA FACT 010126": "shopping", "CB SumUp *Body sk FACT 010126": "entretien", "CB PPG*CITYPHARMA FACT 010126": "entretien", "CARTE 01/01/26 PerfumesClubCOM CB*0000": "entretien", "CB MOMA TOULOUSE FACT 010126": "restos", "CB MAY HONG FACT 010126": "restos", "CB Le Sac Srl FACT 010126": "shopping", "Prlv Free Mobile": "logement", "NETFLIX.COM": "logement", "AMAZON PRIME FR": "logement", "UGC CINE": "shopping", "CB POLO FACT 010126": "restos", "POLO RALPH LAUREN": "autre", "CB HPI INSTANT INK FACT 010126": "logement", "CB TREATWELL FACT 010126 000000******0": "entretien", "CB WWW.PLANITY.COM FACT 010126 000000******0": "entretien", "AMZN Mktp FR": "shopping", "H&M": "shopping",
    "Pharmacie de la Gare": "entretien", "ECH PRET:80521000000000000000": "dettes", "PRLV SEPA URSSAF ILE DE FRANCE": "charges", "PRET A MANGER": "restos", "CARREFOUR STATION": "transport", "Café de Flore": "restos", "TotalEnergies": "logement", "M DUPONT": "autre", "Opération sans libellé": "autre", "BARBARA": "autre" };
  for (const [label, want] of Object.entries(cases)) assert.equal(categoryOf(label), want, label);
});

test("total par catégorie : seulement les dépenses comptées du mois, en euros", () => {
  const t = (label, amount_cents, o = {}) => ({ label, amount_cents, day: "2026-12-05", currency: "EUR", counted: true, ...o });
  const r = spendByCategory([t("SNCF", -3000), t("LIDL", -1000), t("ALDI", -500), t("LIDL", 200), t("LIDL", -9, { counted: false }),
    t("LIDL", -9, { day: "2026-11-30" }), t("LIDL", -9, { currency: "USD" })], "2026-12");
  assert.deepEqual(r.map((c) => [c.id, c.slot, c.cents, c.ops.length]), [["courses", 1, 1500, 2], ["transport", 3, 3000, 1]]);
});

test("un virement qui rembourse une dette suivie va dans Remboursements", () => {
  const t = { label: "VIR SEPA DUPONT MARIE", amount_cents: -100, day: "2026-12-05", currency: "EUR", counted: true };
  assert.equal(spendByCategory([t], "2026-12")[0].id, "autre");
  assert.equal(spendByCategory([t], "2026-12", [{ match_key: "dupont marie" }])[0].id, "dettes");
});
