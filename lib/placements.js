// Épargne bloquée (PEE…) : versements, abondement et gains des fonds. Module pur (pas de DOM).
// Montants en centimes entiers. Un mouvement daté dans le futur est « en attente » et ne compte pas.

const DAY = 86400000;
const time = (day) => Date.parse(day + "T00:00:00Z");
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
const BEFORE = 7, AFTER = 45; // jours autour du versement où chercher son débit

// { paid, bonus, value, gain, funds, waiting } : versé, abondement net, valeur, gain ou perte.
// Valeur d'un fonds : celle relevée, plus les mouvements arrivés après ce relevé.
// `gain` est nul (null) tant qu'aucune valeur n'a été relevée : on ne l'invente pas.
export function placementStatus(p, flows, today) {
  const mine = flows.filter((f) => f.placement_id === p.id);
  const here = mine.filter((f) => f.day <= today);
  const into = (list, id) => sum(list, (f) => f.split[id] || 0);
  const funds = p.funds.map((x) => {
    const put = into(here, x.id), read = x.value_cents != null;
    const value = read ? x.value_cents + into(here.filter((f) => f.day > x.value_on), x.id) : put;
    return { ...x, put, value, gain: read ? value - put : null };
  });
  const known = funds.filter((x) => x.gain !== null);
  return {
    paid: sum(here.filter((f) => f.kind === "versement"), (f) => f.net_cents),
    bonus: sum(here.filter((f) => f.kind === "abondement"), (f) => f.net_cents),
    value: sum(funds, (x) => x.value),
    gain: known.length ? sum(known, (x) => x.gain) : null,
    funds,
    waiting: mine.filter((f) => f.day > today).sort((a, b) => a.day.localeCompare(b.day)),
  };
}

// Débit de chaque versement sur un compte : même montant exact, date proche, une opération par versement.
// Une opération que l'utilisateur a choisi de compter n'est pas un débit de versement.
// Renvoie Map(id du versement → opération).
export function placementDebits(flows, txs, marks = []) {
  const no = new Set(marks.filter((m) => m.counted).map((m) => `${m.account_id}|${m.tx_key}`));
  const used = new Set(), out = new Map();
  for (const f of flows) {
    if (f.kind !== "versement") continue;
    const gap = (t) => (time(t.day) - time(f.day)) / DAY;
    const [t] = txs.filter((t) => t.currency === "EUR" && t.amount_cents === -f.gross_cents && !used.has(t)
      && gap(t) >= -BEFORE && gap(t) <= AFTER && !no.has(`${t.account_id}|${t.tx_key}`))
      .sort((a, b) => Math.abs(gap(a)) - Math.abs(gap(b)));
    if (t) { used.add(t); out.set(f.id, t); }
  }
  return out;
}

// Versements déjà dans le placement mais pas encore partis du compte : à ne pas compter deux fois.
export function undebited(flows, debits, today) {
  return sum(flows.filter((f) => f.kind === "versement" && f.day <= today && !f.debited && !debits.has(f.id)), (f) => f.gross_cents);
}

// Premier jour d'opérations à lire pour retrouver ces débits.
export const debitsSince = (flows) => flows.filter((f) => f.kind === "versement")
  .map((f) => new Date(time(f.day) - (BEFORE + 1) * DAY).toISOString().slice(0, 10)).sort()[0];
