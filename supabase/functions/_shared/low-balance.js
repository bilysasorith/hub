// Alerte « solde bas » : maintenant, ou bientôt d'après les paiements qui reviennent chaque mois.
// Module pur, partagé avec la fonction Supabase bank (copie dans supabase/functions/_shared/).
// Montants en centimes entiers ; une sortie est négative.

export const LOW_CENTS = 10000; // 100 €
export const LOW_DAYS = 14;     // on regarde deux semaines devant
const DAY = 86400000;
const time = (day) => Date.parse(day + "T00:00:00Z");
const shift = (day, n) => new Date(time(day) + n * DAY).toISOString().slice(0, 10);

// Compte surveillé : le compte courant Caisse d'Épargne (Boursorama refuse le paiement, sans frais).
export const isWatched = (a) => /[ée]pargne/i.test(a.bank || "") && !!a.iban_last4 && a.balance_cents != null && (a.currency || "EUR") === "EUR";

// Même bénéficiaire malgré les dates, numéros et types de virement (« VIR SEPA X » = « VIR INST X »).
const payee = (label) => String(label ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[^a-z]+/g, " ").trim().replace(/^((vir|virement|prlv|prelevement|sepa|inst) )+/, "");

// Même jour le mois suivant, ramené au dernier jour si le mois est plus court.
function nextMonth(day) {
  const [y, m, d] = day.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10);
}

// Paiements attendus d'ici `days` jours : mêmes bénéficiaire et montant (à 10 % près) il y a environ un mois.
export function expectedPayments(txs, today, days = LOW_DAYS) {
  const by = new Map();
  for (const t of txs) {
    const k = t.amount_cents < 0 && t.currency === "EUR" ? payee(t.label) : "";
    if (k.length < 3) continue;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(t);
  }
  const out = [];
  for (const ops of by.values()) {
    ops.sort((a, b) => (a.day < b.day ? 1 : -1));
    const last = ops[0];
    const monthly = ops.some((t) => {
      const gap = (time(last.day) - time(t.day)) / DAY;
      return gap >= 25 && gap <= 36 && Math.abs(t.amount_cents - last.amount_cents) <= -last.amount_cents / 10;
    });
    if (!monthly) continue;
    const due = nextMonth(last.day);
    // Jusqu'à 5 jours de retard (week-end, jour férié) : il peut encore tomber aujourd'hui.
    if (due < shift(today, -5) || due > shift(today, days)) continue;
    out.push({ day: due < today ? today : due, cents: -last.amount_cents, label: last.label });
  }
  return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : b.cents - a.cents));
}

// null, ou { when: "now" | "soon", cents, day, cause } : solde (prévu) et premier jour sous le seuil.
// Les rentrées d'argent à venir ne sont pas devinées : mieux vaut prévenir pour rien que trop tard.
export function lowBalance(balance, txs, today) {
  if (balance < LOW_CENTS) return { when: "now", cents: balance, day: today, cause: null };
  let left = balance;
  for (const p of expectedPayments(txs, today)) {
    left -= p.cents;
    if (left < LOW_CENTS) return { when: "soon", cents: left, day: p.day, cause: p };
  }
  return null;
}

const euros = (c) => `${c < 0 ? "-" : ""}${(Math.abs(c) / 100).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, " ")} €`;
const shortDay = (day) => `${+day.slice(8)}/${day.slice(5, 7)}`;
export function lowText(low) {
  if (low.when === "now") return low.cents < 0
    ? { title: "Tu es à découvert", body: `Caisse d'Épargne : ${euros(low.cents)}. Remets de l'argent pour éviter les frais.` }
    : { title: "Solde bas", body: `Caisse d'Épargne : plus que ${euros(low.cents)}.` };
  return { title: low.cents < 0 ? "Risque de découvert" : "Solde bientôt bas",
    body: `Caisse d'Épargne : environ ${euros(low.cents)} le ${shortDay(low.day)}, après un paiement de ${euros(low.cause.cents)}, si rien ne rentre avant.` };
}
// Clé d'envoi : une notif par jour tant que le solde est bas, une seule par paiement à venir.
export const lowKey = (low) => `low|${low.when}|${low.day}`;
