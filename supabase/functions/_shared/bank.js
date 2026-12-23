// Finances : conversion des réponses d'Enable Banking en lignes de la base.
// Module pur (ni réseau, ni base) : utilisé par la fonction bank (Deno) et testé avec Node.

const DAY = 86400000;
const minusDays = (day, n) => new Date(Date.parse(day + "T00:00:00Z") - n * DAY).toISOString().slice(0, 10);

const HISTORY_DAYS = 90; // première synchro
const ROUTINE_DAYS = 60; // ensuite, jamais plus loin : certaines banques refusent au-delà de 62 jours
const OVERLAP_DAYS = 10; // les suivantes repassent sur les derniers jours : la banque y corrige encore

export function toCents(amount) {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(amount).trim());
  if (!m) throw new Error("montant illisible");
  const cents = Number(m[2]) * 100 + Math.round(Number("0." + (m[3] || "0")) * 100);
  return m[1] === "-" ? -cents : cents;
}

const PENDING = new Set(["PDNG", "HOLD"]);
const IGNORED = new Set(["CNCL", "RJCT", "SCHD"]);
const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function mapTransactions(list, today) {
  const seen = new Map();
  const rows = [];
  for (const t of list || []) {
    if (IGNORED.has(t.status)) continue;
    const debit = t.credit_debit_indicator === "DBIT";
    const abs = Math.abs(toCents(t.transaction_amount?.amount));
    const amount_cents = debit ? -abs : abs;
    const currency = t.transaction_amount?.currency || "EUR";
    const booked_on = t.booking_date || t.value_date || t.transaction_date || today;
    const day = t.transaction_date || booked_on;
    const label = (clean(debit ? t.creditor?.name : t.debtor?.name)
      || clean((t.remittance_information || []).join(" ")) || "Opération sans libellé").slice(0, 300);
    // Deux achats identiques le même jour sont deux opérations : le rang les distingue.
    const base = [booked_on, amount_cents, currency, label].join("|");
    const rank = (seen.get(base) || 0) + 1;
    seen.set(base, rank);
    rows.push({ tx_key: await sha256(`${base}|${rank}`), booked_on, day, amount_cents, currency, label, pending: PENDING.has(t.status) });
  }
  return rows;
}

const BALANCE_ORDER = ["ITAV", "CLAV", "ITBD", "CLBD", "XPCD", "OTHR"];
export function pickBalance(balances) {
  const rank = (b) => { const i = BALANCE_ORDER.indexOf(b.balance_type); return i < 0 ? 99 : i; };
  const ok = (balances || []).filter((b) => b.balance_amount?.currency && b.balance_amount.currency !== "XXX");
  const best = ok.sort((a, b) => rank(a) - rank(b))[0];
  return best ? { cents: toCents(best.balance_amount.amount), currency: best.balance_amount.currency } : null;
}

const ACCOUNT_TYPES = { CACC: "Compte courant", SVGS: "Épargne", CARD: "Carte", LOAN: "Prêt" };

// L'uid d'un compte change à chaque reconnexion ; account_key, non. L'empreinte ne tient compte
// que de l'IBAN : la devise départage les comptes multi-devises, et le rang les cas restants.
export function mapAccounts(list) {
  const seen = new Map();
  return (list || []).filter((a) => a.uid).map((a) => {
    const iban = a.account_id?.iban || null;
    const currency = a.currency && a.currency !== "XXX" ? a.currency : null;
    const base = `${a.identification_hash || iban || a.uid}|${currency || ""}`;
    const rank = (seen.get(base) || 0) + 1;
    seen.set(base, rank);
    return {
      account_key: rank > 1 ? `${base}|${rank}` : base,
      uid: a.uid,
      name: (clean(a.product) || clean(a.details) || ACCOUNT_TYPES[a.cash_account_type] || "Compte").slice(0, 80),
      iban_last4: iban ? iban.slice(-4) : null,
      currency,
    };
  });
}

// Certaines banques refusent plus de N jours d'historique et le disent dans l'erreur.
export function periodLimitDays(message) {
  const m = /\b(\d{1,3})\s*(?:calendar\s+)?(?:days?|jours?)\b/i.exec(String(message));
  return m && Number(m[1]) > 1 ? Number(m[1]) : null;
}

export function syncFrom(today, lastBooked) {
  if (!lastBooked) return minusDays(today, HISTORY_DAYS);
  const from = minusDays(lastBooked, OVERLAP_DAYS), floor = minusDays(today, ROUTINE_DAYS);
  return from < floor ? floor : from;
}
export const daysAgo = minusDays;
