// Classement des dépenses par catégorie, d'après le libellé. Module pur (pas de DOM).
import { labelKey, isDebtPayment } from "./finance.js";

// L'ordre est celui des couleurs du graphique (--cat-1…). Une catégorie garde toujours la sienne.
export const CATEGORIES = [
  { id: "courses", name: "Courses" },
  { id: "restos", name: "Restos et cafés" },
  { id: "transport", name: "Transport et voyages" },
  { id: "logement", name: "Factures et abonnements" },
  { id: "shopping", name: "Shopping et loisirs" },
  { id: "entretien", name: "Entretien et santé" },
  { id: "charges", name: "Urssaf et impôts" },
  { id: "dettes", name: "Remboursements" },
  { id: "autre", name: "Autre" },
];

// Mots cherchés en entier dans le libellé réduit (sans accents ni chiffres). Première règle
// trouvée = catégorie : les cas précis (« uber eats », « amazon prime ») passent avant les généraux.
const RULES = [
  ["dettes", "ech pret|echeances? (de )?pret|remboursement (de )?pret|pret (personnel|etudiant)|cofidis|cetelem|sofinco|floa|oney|younited|klarna|alma"],
  ["charges", "urssaf|impots?|dgfip|tresor public|direction generale des finances publiques|cfe"],
  ["restos", "uber ?eats|deliveroo|just eat|too good to go"],
  ["logement", "amazon prime|prime video|amazon music|apple com bill|itunes|google (play|one|youtube)"],
  ["shopping", "(carrefour|fnac) spectacles?"],
  ["transport", "carrefour (station|carburant)|leclerc (station|carburant)|(auchan|intermarche|super u) (station|carburant)|station service|carburants?"],
  ["courses", "carrefour|auchan|leclerc|e leclerc|lidl|aldi|intermarche|itm|monoprix|monop|franprix|casino|leader price|super u|hyper u|u express|picard|biocoop|naturalia|grand frais|cora|match|netto|spar|vival|proxi|tang freres|paris store|supermarche|superette|epicerie|alimentation|primeur|boucherie"],
  ["restos", "mc ?donald s?|mcdo|burger king|kfc|quick|subway|starbucks|domino s?|pizza|pizzeria|five guys|o tacos|tacos|kebab|sushi|restaurant|resto|brasserie|bistrot?|cafe|coffee|columbus|prets? a manger|boulangerie|patisserie|paul|brioche doree|crous|sodexo|bar|snack|food|poke|pokawa|bagelstein|class croute|traiteur|moma toulouse|may hong|dost grill|chez mamie|le comptoir rit|comptoir de ile|nguyen chau|polo(?! ralph)"],
  ["transport", "sncf|ratp|navigo|idfm|ile de france mobilites|transilien|ouigo|trainline|blablacar|uber|bolt|heetch|lime|dott|velib|flixbus|total|totalenergies access|esso|shell|bp|avia|parking|indigo|saemes|effia|peage|vinci autoroutes|sanef|aprr|taxi|air france|(ant ?)?trip com|anttripcom|airbnb|booking|hotel|ma carte cadeau|easyjet[a-z]*|ryanair|transavia"],
  ["logement", "loyer|foncia|nexity|crous logement|edf|engie|totalenergies|eni|veolia|suez|orange|sfr|bouygues|free|free mobile|sosh|red by sfr|assurances?|maif|macif|maaf|matmut|axa|allianz|groupama|gmf|cotisation|cotis|com interv|minimum forfaitaire|frais bancaires"],
  ["logement", "instant ink|hpi instant ink|netflix|spotify|deezer|disney|canal|youtube|twitch|microsoft|apple|google|openai|chatgpt|claude|anthropic|notion|adobe|basic fit|fitness( park)?|neoness|keepcool|on air|salle de sport"],
  ["shopping", "xsolla|gravity game|secretlab|steam|steamgames|playstation|sony|nintendo|xbox|cinema|ugc|pathe|gaumont|mk|ticketmaster|theatre|musee|concert|bowling"],
  ["shopping", "amazon|amzn|achat sfrenlign|le sac srl|zara|h m|uniqlo|primark|kiabi|celio|jules|bershka|pull bear|nike|adidas|foot locker|jd sports|decathlon|intersport|go sport|fnac|darty|boulanger|cdiscount|aliexpress|temu|shein|vinted|leboncoin|zalando|asos|ikea|leroy merlin|castorama|action|gifi|normal|cultura|paypal|ebay|hema|flying tiger|maisons? du monde|lafayette|printemps"],
  ["entretien", "treatwell|hsn store|sunday de|windsli|blue corner|fresha|lin up skin|body sk|senorasmile|citypharma|ysskincare|perfumesclub(com)?|planity|coiffeur|coiffure|barber|barbier|institut|spa|massage|onglerie|epilation|esthetique|microneedling|sephora|nocibe|rituals|marionnaud|pharmacie|pharma|parapharmacie|docteur|dr|medecin|doctolib|dentiste|dentaire|hopital|clinique|laboratoire|opticien|optic|optical|krys|afflelou|mutuelle|kine|cpam"],
].map(([id, words]) => [id, new RegExp(` (${words}) `)]);

export function categoryOf(label) {
  const text = ` ${labelKey(label)} `;
  return RULES.find(([, re]) => re.test(text))?.[0] || "autre";
}

// Dépenses comptées du mois, par catégorie non vide, dans l'ordre fixe : [{ id, name, slot, cents, ops }].
export function spendByCategory(classified, month, debts = []) {
  const by = new Map();
  for (const t of classified) {
    if (!t.counted || t.currency !== "EUR" || t.amount_cents >= 0 || !t.day.startsWith(month)) continue;
    const id = debts.some((d) => isDebtPayment(t, d)) ? "dettes" : categoryOf(t.label);
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(t);
  }
  return CATEGORIES.flatMap((c, i) => by.has(c.id)
    ? [{ ...c, slot: i + 1, cents: -by.get(c.id).reduce((n, t) => n + t.amount_cents, 0), ops: by.get(c.id) }] : []);
}
