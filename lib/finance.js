// Finances : entrées, sorties et virements internes. Module pur (pas de DOM).
// Tous les montants sont en centimes entiers ; une sortie est négative.

const DAY = 86400000;
const MAX_GAP = 3; // jours d'écart au plus entre les deux côtés d'un virement interne
const time = (day) => Date.parse(day + "T00:00:00Z");
const markKey = (t) => `${t.account_id}|${t.tx_key}`;

// Ajoute `internal` (virement entre deux de tes comptes) et `counted` (entre dans les totaux).
// Un choix fait à la main l'emporte, et sort l'opération de la recherche de paires.
export function classify(txs, marks) {
  const chosen = new Map((marks || []).map((m) => [markKey(m), m.counted]));
  const free = (t) => !chosen.has(markKey(t));
  const outs = [], ins = new Map();
  txs.forEach((t, i) => {
    if (!free(t)) return;
    if (t.amount_cents < 0) outs.push(i);
    else if (t.amount_cents > 0) {
      const k = `${t.currency}|${t.amount_cents}`;
      if (!ins.has(k)) ins.set(k, []);
      ins.get(k).push(i);
    }
  });
  // Les paires les plus proches en date d'abord, chaque opération ne servant qu'une fois.
  const pairs = [];
  for (const o of outs) {
    for (const i of ins.get(`${txs[o].currency}|${-txs[o].amount_cents}`) || []) {
      if (txs[i].account_id === txs[o].account_id) continue;
      const gap = Math.abs(time(txs[i].day) - time(txs[o].day)) / DAY;
      if (gap <= MAX_GAP) pairs.push([gap, o, i]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const internal = new Set();
  for (const [, o, i] of pairs) if (!internal.has(o) && !internal.has(i)) { internal.add(o); internal.add(i); }
  return txs.map((t, i) => ({ ...t, internal: internal.has(i), counted: free(t) ? !internal.has(i) : chosen.get(markKey(t)) }));
}

// { EUR: { in, out, net }, … } pour un mois « AAAA-MM ». `out` est positif.
export function monthSummary(classified, month) {
  const sum = {};
  for (const t of classified) {
    if (!t.counted || !t.day.startsWith(month)) continue;
    const s = (sum[t.currency] ||= { in: 0, out: 0, net: 0 });
    if (t.amount_cents < 0) s.out -= t.amount_cents; else s.in += t.amount_cents;
    s.net += t.amount_cents;
  }
  return sum;
}

export function spentByDay(classified) {
  const map = new Map();
  for (const t of classified) {
    if (t.counted && t.currency === "EUR" && t.amount_cents < 0) map.set(t.day, (map.get(t.day) || 0) - t.amount_cents);
  }
  return map;
}

export function spentBetween(classified, from, to) {
  let total = 0;
  for (const [day, cents] of spentByDay(classified)) if (day >= from && day <= to) total += cents;
  return total;
}

export function fmtMoney(cents, currency = "EUR") {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency }).format(cents / 100)
    .replace("-", "−").replace(/\u202f/g, "\u00a0"); // l'espace fine disparaît presque dans la police des titres
}

// Accès bancaire : « soon » dans les 15 derniers jours, « expired » ensuite.
export function consentWarning(validUntil, now) {
  if (!validUntil) return null;
  const left = Date.parse(validUntil) - now.getTime();
  return left <= 0 ? "expired" : left <= 15 * DAY ? "soon" : null;
}

// Bascule « compter / ne pas compter » : renvoie le choix à enregistrer, ou null pour effacer
// le choix existant quand le calcul automatique donne déjà le résultat voulu.
export function toggleMark(txs, marks, tx) {
  const k = markKey(tx);
  const countedWith = (list) => classify(txs, list).find((t) => markKey(t) === k)?.counted;
  const want = !countedWith(marks);
  return countedWith((marks || []).filter((m) => markKey(m) !== k)) === want ? null : want;
}
