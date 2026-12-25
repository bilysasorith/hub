// Finances : entrées, sorties et virements internes. Module pur (pas de DOM).
// Tous les montants sont en centimes entiers ; une sortie est négative.

import { isIncome } from "./freelance-tax.js";

const DAY = 86400000;
const MAX_GAP = 3; // jours d'écart au plus entre les deux côtés d'un virement interne
const time = (day) => Date.parse(day + "T00:00:00Z");
const markKey = (t) => `${t.account_id}|${t.tx_key}`;

// Certaines banques envoient un achat par carte deux fois : sur le compte courant (libellé suivi de
// « CB*1234 ») et sur la carte (sans ce numéro). On garde la ligne du compte, qui est la débitée.
// - Le numéro peut remplacer la fin du libellé : « CLAUDE CB*1234 » et « CLAUDE SUB ».
// - En attente, le numéro n'y est pas encore : les deux lignes sont identiques.
const CARD_REF = /\s*\bCB\*\d{4}\b/;
export function dropCardCopies(txs) {
  const key = (t) => [t.booked_on, t.day, t.amount_cents, t.currency].join("|");
  const originals = new Map(), main = new Set();
  for (const t of txs) if (CARD_REF.test(t.label)) {
    main.add(t.account_id);
    if (!originals.has(key(t))) originals.set(key(t), []);
    originals.get(key(t)).push({ id: t.account_id, base: t.label.replace(CARD_REF, "").trim() });
  }
  const booked = txs.filter((t) => {
    if (CARD_REF.test(t.label)) return true;
    const left = originals.get(key(t)) || [], label = t.label.trim();
    const find = (same) => left.findIndex((o) => o.id !== t.account_id && same(o.base));
    let i = find((base) => base === label);
    if (i < 0) i = find((base) => base && label.startsWith(base));
    if (i < 0) return true;
    left.splice(i, 1); // une ligne du compte n'efface qu'une seule copie
    return false;
  });
  // Copies en attente : on apparie les lignes identiques de deux comptes, en gardant celle du compte courant.
  const waiting = new Map(), drop = new Set();
  for (const t of booked) if (t.pending) {
    const k = `${key(t)}|${t.label.trim()}`, list = waiting.get(k) || [];
    const i = list.findIndex((o) => o.account_id !== t.account_id);
    if (i < 0) { waiting.set(k, [...list, t]); continue; }
    const [o] = list.splice(i, 1);
    drop.add(main.has(t.account_id) && !main.has(o.account_id) ? o : t);
  }
  return booked.filter((t) => !drop.has(t));
}

// Libellé réduit à ses mots : sans accents, casse, dates ni numéros. Vide = pas de règle possible.
export function labelKey(label) {
  const k = String(label ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();
  return k === "operation sans libelle" ? "" : k;
}
const ruleKey = (key, outgoing) => `${outgoing ? "out" : "in"}|${key}`;

// Livret dont le nom figure en entier dans le motif ou le libellé (« VIR LIVRET A »). Le nom le
// plus long l'emporte : « Livret A Papa » avant « Livret A ».
function savingsNamed(t, names) {
  const text = ` ${labelKey(`${t.memo || ""} | ${t.label || ""}`)} `;
  return names.find(([key]) => text.includes(` ${key} `))?.[1];
}

// Ajoute `savings_id` (livret relié), `internal` (virement entre deux de tes comptes) et
// `counted` (entre dans les totaux). Priorité : choix fait à la main, règle de livret,
// nom du livret écrit dans le virement, puis recherche de paires, dont les opérations déjà réglées sont exclues.
export function classify(txs, marks, rules, savings, own, incomeKeys) {
  const names = (savings || []).map((s) => [labelKey(s.name), s.id]).filter(([k]) => k.length > 2).sort((a, b) => b[0].length - a[0].length);
  const chosen = new Map((marks || []).map((m) => [markKey(m), m]));
  const byLabel = new Map((rules || []).map((r) => [ruleKey(r.label_key, r.outgoing), r.savings_id]));
  const settled = txs.map((t) => {
    const m = chosen.get(markKey(t));
    if (m) return { counted: m.counted, savings_id: m.savings_id ?? null };
    const id = t.currency === "EUR" && (byLabel.get(ruleKey(labelKey(t.label), t.amount_cents < 0)) || savingsNamed(t, names));
    if (id) return { counted: false, savings_id: id };
    return isIncome(t, incomeKeys) ? { counted: true, income: true } : null; // chiffre d'affaires, même à ton nom
  });
  const outs = [], ins = new Map();
  txs.forEach((t, i) => {
    if (settled[i]) return;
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
  return txs.map((t, i) => {
    const inside = internal.has(i) || (!settled[i] && !!own?.has(holderKey(t.label)));
    return { ...t, internal: inside, counted: !inside, savings_id: null, ...settled[i] };
  });
}

// Nom seul dans un virement, sans tenir compte de l'ordre prénom / nom. Vide si ce n'en est pas un.
function holderKey(label) {
  const words = labelKey(label).split(" ");
  return words[0] === "vir" || words[0] === "virement" ? debtKey(label).split(" ").sort().join(" ") : "";
}
// Noms du titulaire : ceux écrits des deux côtés d'un virement parti d'un compte et arrivé sur un
// autre. Un virement à ce nom est interne même si l'autre compte n'est pas relié au Hub.
export function ownNames(txs) {
  const inside = classify(txs).filter((t) => t.internal);
  const names = (sign) => new Set(inside.filter((t) => t.amount_cents * sign > 0).map((t) => holderKey(t.label)));
  const ins = names(1);
  return new Set([...names(-1)].filter((k) => k.includes(" ") && ins.has(k)));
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
export function toggleMark(txs, marks, tx, rules, savings, own, incomeKeys) {
  const k = markKey(tx);
  const countedWith = (list) => classify(txs, list, rules, savings, own, incomeKeys).find((t) => markKey(t) === k)?.counted;
  const want = !countedWith(marks);
  return countedWith((marks || []).filter((m) => markKey(m) !== k)) === want ? null : want;
}

// Solde d'un livret : celui saisi, plus les virements reliés datés après le jour de saisie.
export function savingsBalance(savings, classified) {
  return classified.reduce((sum, t) => t.savings_id === savings.id && t.day > savings.balance_on ? sum - t.amount_cents : sum, savings.balance_cents);
}

// Argent possédé à la fin de chaque mois, du plus ancien au mois en cours : [{ month, cents }].
// La banque ne donne que le solde du jour : on part du total actuel et on défait les opérations.
// - Cartes (sans IBAN) ignorées : leurs dépenses sont déjà débitées du compte courant.
// - Virements internes ou reliés à un livret ignorés : l'argent change de place, le total ne bouge pas.
// - Un mois n'apparaît que si l'historique de tous les comptes remonte jusque-là.
export function monthlyTotals(total, accounts, classified, today, count = 12) {
  const ids = new Set(accounts.filter((a) => a.iban_last4 && (a.currency || "EUR") === "EUR").map((a) => a.id));
  const txs = classified.filter((t) => ids.has(t.account_id) && t.currency === "EUR");
  const first = new Map();
  for (const t of txs) if (!first.has(t.account_id) || t.day < first.get(t.account_id)) first.set(t.account_id, t.day);
  const start = [...first.values()].sort().pop();
  const [y, m] = today.split("-").map(Number);
  const out = [{ month: today.slice(0, 7), cents: total }];
  for (let i = 1; i < count && start; i++) {
    const end = new Date(Date.UTC(y, m - i, 0)).toISOString().slice(0, 10);
    if (end < start) break;
    const since = txs.reduce((n, t) => t.day > end && !t.savings_id && !t.internal ? n + t.amount_cents : n, 0);
    out.unshift({ month: end.slice(0, 7), cents: total - since });
  }
  return out;
}

// Texte à retrouver dans les virements d'une dette : « VIR SEPA DUPONT MARIE » → « dupont marie ».
export const debtKey = (text) => labelKey(text).replace(/^((vir|virement|sepa|inst|instantane|emis|vers|de|m|mme|mr) )+/, "");
export function isDebtPayment(t, debt) {
  return t.amount_cents < 0 && t.currency === "EUR" && ` ${labelKey(`${t.memo || ""} | ${t.label || ""}`)} `.includes(` ${debt.match_key} `);
}
// { left, paid, monthly, end } : reste dû, part remboursée, versement mensuel moyen (null si aucun
// virement connu) et mois de fin « AAAA-MM » à ce rythme. `recent` : opérations depuis la saisie du
// reste ; `history` : opérations des derniers mois, pour le rythme.
export function debtStatus(debt, recent, history, today) {
  const left = Math.max(0, recent.reduce((n, t) => t.day > debt.left_on && isDebtPayment(t, debt) ? n + t.amount_cents : n, debt.left_cents));
  const months = new Map();
  for (const t of history) if (isDebtPayment(t, debt)) months.set(t.day.slice(0, 7), (months.get(t.day.slice(0, 7)) || 0) - t.amount_cents);
  const monthly = months.size ? Math.round([...months.values()].reduce((a, b) => a + b, 0) / months.size) : null;
  let end = null;
  if (left && monthly) {
    const [y, m] = today.split("-").map(Number);
    // Le versement du mois en cours est déjà parti ? Le prochain tombe le mois suivant.
    const first = months.has(today.slice(0, 7)) ? 1 : 0;
    end = new Date(Date.UTC(y, m - 1 + first + Math.ceil(left / monthly) - 1, 1)).toISOString().slice(0, 7);
  }
  return { left, paid: debt.total_cents - left, monthly, end };
}

// « 2 750,50 € » → 275050. Null si ce n'est pas un montant clair.
export function parseMoney(text) {
  const s = String(text ?? "").replace(/[\s€]/g, "");
  return /^\d{1,9}([.,]\d{1,2})?$/.test(s) ? Math.round(parseFloat(s.replace(",", ".")) * 100) : null;
}
