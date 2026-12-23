// Micro-entreprise : cotisations URSSAF, impôt à prévoir et rappels. Module pur, partagé avec la
// fonction Supabase bank (copie dans supabase/functions/_shared/). Montants en centimes entiers.
// Taux 2026, prestations libérales (BNC) déclarées chaque mois, sans versement libératoire.

const RATE = { full: 0.256, acre: 0.128, training: 0.002 }; // training : formation professionnelle
const TAXED = 0.66;      // part imposable après l'abattement de 34 %
const BRACKET = 0.11;    // tranche retenue par prudence
const VAT_LIMIT = 3750000; // franchise de TVA, prestations de services
const DAY = 86400000;
const time = (day) => Date.parse(day + "T00:00:00Z");
const daysTo = (day, today) => Math.round((time(day) - time(today)) / DAY);
const addMonths = (month, n) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
const lastDay = (month) => new Date(time(addMonths(month, 1) + "-01") - DAY).toISOString().slice(0, 10);
const NAMES = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const nameOf = (month) => `${NAMES[+month.slice(5) - 1]} ${month.slice(0, 4)}`;
const dateOf = (day) => `${+day.slice(8) === 1 ? "1er" : +day.slice(8)} ${NAMES[+day.slice(5, 7) - 1]}`;

// Virement reçu reconnu comme chiffre d'affaires. `keys` : libellés réduits (voir labelKey, finance.js).
export function isIncome(t, keys) {
  if (!keys?.length || !(t.amount_cents > 0) || t.currency !== "EUR") return false;
  return keys.includes(String(t.label ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim());
}

export const hasAcre = (month, acreUntil) => !!acreUntil && month <= acreUntil.slice(0, 7);
// L'URSSAF arrondit chaque cotisation à l'euro.
export function contribution(cents, month, acreUntil) {
  const euro = (rate) => Math.round(cents * rate / 100);
  return (euro(hasAcre(month, acreUntil) ? RATE.acre : RATE.full) + euro(RATE.training)) * 100;
}

// settings : ligne freelance_tax ; rows : freelance_months ; incomes : virements reçus reconnus comme
// chiffre d'affaires ; urssaf : paiements à l'URSSAF. Un montant saisi l'emporte sur la banque.
export function freelanceTax({ settings, rows, incomes, urssaf }, today) {
  const saved = new Map(rows.map((r) => [r.month, r]));
  const now = today.slice(0, 7), months = [], payments = urssaf.filter((t) => t.amount_cents < 0);
  for (let m = settings.start_on.slice(0, 7); m <= now; m = addMonths(m, 1)) {
    const row = saved.get(m);
    const revenue = row ? Number(row.revenue_cents) : incomes.reduce((n, t) => t.day.startsWith(m) ? n + t.amount_cents : n, 0);
    const due = contribution(revenue, m, settings.acre_until), deadline = lastDay(addMonths(m, 1));
    let done = !!row?.done;
    if (!done && due && m < now) {
      const i = payments.findIndex((t) => t.day > lastDay(m) && t.day <= deadline.slice(0, 7) + "-31" && Math.abs(-t.amount_cents - due) <= 100);
      if (i >= 0) { payments.splice(i, 1); done = true; }
    }
    months.push({ month: m, revenue, due, deadline, done, open: m === now });
  }
  const sum = (list, k) => list.reduce((n, x) => n + x[k], 0);
  const year = today.slice(0, 4), inYear = (y) => months.filter((x) => x.month.startsWith(y));
  const revenue = sum(inYear(year), "revenue");
  // L'impôt d'une année se règle en général à la fin de l'été suivant : jusque-là, il reste à garder.
  const taxable = revenue + (+today.slice(5, 7) <= 8 ? sum(inYear(String(year - 1)), "revenue") : 0);
  const tax = settings.salary === "apprenti" ? 0 : Math.round(taxable * TAXED * BRACKET / 100) * 100;
  const toPay = sum(months.filter((x) => !x.done), "due");
  const next = months.find((x) => !x.done) || null;
  return { year, months, revenue, charges: sum(inYear(year), "due"), toPay, tax, aside: toPay + tax, next, reminders: reminders(settings, months, revenue, today) };
}

// [{ key, title, body, kind }] : `key` change quand il faut renvoyer une notif.
function reminders(settings, months, revenue, today) {
  const out = [], year = today.slice(0, 4), stage = (left) => left < 0 ? "retard" : left <= 3 ? "fin" : "debut";
  for (const m of months) {
    if (m.done || m.open) continue;
    const left = daysTo(m.deadline, today);
    if (left > 12) continue;
    out.push({ kind: "urssaf", key: `tax|urssaf|${m.month}|${stage(left)}`, title: left < 0 ? "Déclaration URSSAF en retard" : "Déclaration URSSAF à faire",
      body: `Chiffre d'affaires de ${nameOf(m.month)} : à déclarer ${left < 0 ? "depuis" : "avant"} le ${dateOf(m.deadline)}, même s'il est à 0 €.` });
  }
  if (!settings.cfe_done && settings.start_on.startsWith(year) && today >= `${year}-12-01`) {
    out.push({ kind: "cfe", key: `tax|cfe|${year}|${stage(daysTo(`${year}-12-31`, today))}`, title: "Formulaire CFE à envoyer",
      body: "Envoie le 1447-C-SD aux impôts avant le 31 décembre (une seule fois, depuis ton espace professionnel)." });
  }
  if (settings.acre_until) {
    const left = daysTo(settings.acre_until, today);
    if (left >= 0 && left <= 30) out.push({ kind: "acre", key: `tax|acre|${settings.acre_until}`, title: "Fin de l'ACRE", body: `Après le ${dateOf(settings.acre_until)}, tes cotisations passent d'environ 13 % à 26 %.` });
  }
  // Année de création : plafond réduit au nombre de jours d'activité.
  const days = settings.start_on.startsWith(year) ? daysTo(`${year}-12-31`, settings.start_on) + 1 : 365;
  const limit = Math.round(VAT_LIMIT * Math.min(days, 365) / 365);
  if (revenue >= limit * 0.8) out.push({ kind: "tva", key: `tax|tva|${year}`, title: "Plafond de TVA proche", body: `Tu as atteint ${Math.floor(revenue / limit * 100)} % du plafond sans TVA de cette année.` });
  return out;
}
