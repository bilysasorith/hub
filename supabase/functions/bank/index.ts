// Finances : connexion des banques et synchro des opérations, via Enable Banking (lecture seule).
//
//   GET  /bank/list                → banques disponibles              (propriétaire connecté)
//   POST /bank/start { bank }      → lien vers la banque              (idem)
//   GET  /bank/callback            → retour de la banque, puis Hub    (public, demande à usage unique)
//   POST /bank/sync                → synchro manuelle ou automatique  (propriétaire, ou pg_cron)
//
// Secrets : EB_PRIVATE_KEY (contenu du .pem), EB_APP_ID (nom du .pem sans l'extension),
//           FREELANCE_EMAIL (ton e-mail de connexion au Hub), VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.
// Après chaque synchro : notif si le solde du compte surveillé est bas ou va l'être.
// Les journaux ne contiennent jamais de libellé, de montant ni d'IBAN.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { fallbackFrom, mapAccounts, mapTransactions, pickBalance, syncFrom } from "../_shared/bank.js";
import { isWatched, lowBalance, lowKey, lowText } from "../_shared/low-balance.js";
import { freelanceTax, isIncome } from "../_shared/freelance-tax.js";

const EB = "https://api.enablebanking.com";
const HUB = "https://bilysasorith.github.io/hub/";
const COUNTRY = "FR";
const DAY = 86400000;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const toHub = (result: "ok" | "none" | "ko") =>
  new Response(null, { status: 302, headers: { Location: `${HUB}#bank=${result}` } });

const env = (k: string) => Deno.env.get(k) || "";
const OWNER = env("FREELANCE_EMAIL").trim().toLowerCase();
const parisDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });

// deno-lint-ignore no-explicit-any
type Json = any;
// deno-lint-ignore no-explicit-any
function must<T>(r: { data: T; error: any }): T {
  if (r.error) throw new Error(`base : ${r.error.message}`);
  return r.data;
}

// ---------- Enable Banking ----------
class BankError extends Error {
  constructor(public status: number, public code: string, public detail: string) { super(`EB ${status} ${code}`); }
}

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
async function makeJwt() {
  const pem = env("EB_PRIVATE_KEY").replace(/\\n/g, "\n").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const appId = env("EB_APP_ID").trim().replace(/\.pem$/i, "");
  if (!pem || !appId) throw new Error("secrets Enable Banking manquants");
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const part = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const iat = Math.floor(Date.now() / 1000);
  const input = `${part({ typ: "JWT", alg: "RS256", kid: appId })}.${
    part({ iss: "enablebanking.com", aud: "api.enablebanking.com", iat, exp: iat + 3600 })}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

async function eb(jwt: string, path: string, body?: unknown): Promise<Json> {
  const r = await fetch(EB + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(45000),
  });
  const text = await r.text();
  if (r.ok) return JSON.parse(text);
  let e: Json = {};
  try { e = JSON.parse(text); } catch { /* réponse non JSON */ }
  throw new BankError(r.status, typeof e.error === "string" ? e.error.slice(0, 60) : "", text.slice(0, 500));
}

const EXPIRED = "Accès expiré, reconnecte la banque.";
function explain(e: unknown) {
  if (e instanceof BankError) {
    if (/EXPIRED_SESSION|CLOSED_SESSION|REVOKED|WRONG_SESSION_STATUS/.test(e.code)) return EXPIRED;
    if (e.code.includes("RATE_LIMIT") || e.status === 429) return "La banque limite les accès, réessai à la prochaine synchro.";
    if (e.status === 401) return "Clé Enable Banking refusée, vérifie EB_APP_ID et EB_PRIVATE_KEY.";
  }
  return "La banque n'a pas répondu correctement, réessai à la prochaine synchro.";
}
const logError = (where: string, e: unknown) => console.error(where, e instanceof Error ? e.message : "erreur");

async function listBanks(jwt: string) {
  const r = await eb(jwt, `/aspsps?country=${COUNTRY}`);
  return (r.aspsps || [])
    .filter((a: Json) => !a.psu_types || a.psu_types.includes("personal"))
    .map((a: Json) => ({ name: String(a.name), maxDays: Math.floor((a.maximum_consent_validity || 90 * 86400) / 86400) }))
    .sort((a: Json, b: Json) => a.name.localeCompare(b.name, "fr"));
}

// ---------- Connexion d'une banque ----------
async function start(userId: string, bankName: string) {
  const jwt = await makeJwt();
  const bank = (await listBanks(jwt)).find((b: Json) => b.name === bankName);
  if (!bank) return json({ error: "Banque introuvable." }, 404);
  const req = must(await db.from("bank_auth_requests").insert({ user_id: userId, bank: bank.name, country: COUNTRY }).select("state").single()) as Json;
  const days = Math.min(bank.maxDays, 180);
  const r = await eb(jwt, "/auth", {
    access: { valid_until: new Date(Date.now() + days * DAY - 60000).toISOString() },
    aspsp: { name: bank.name, country: COUNTRY },
    state: req.state,
    redirect_url: `${env("SUPABASE_URL")}/functions/v1/bank/callback`,
    psu_type: "personal",
  });
  return json({ url: r.url });
}

async function callback(url: URL) {
  const state = url.searchParams.get("state") || "", code = url.searchParams.get("code");
  if (!/^[0-9a-f-]{36}$/i.test(state)) return toHub("ko");
  // Consommée en une seule requête : un lien rejoué ou trop vieux ne donne rien.
  const [req] = must(await db.from("bank_auth_requests").update({ consumed_at: new Date().toISOString() })
    .eq("state", state).is("consumed_at", null).gte("created_at", new Date(Date.now() - 30 * 60000).toISOString())
    .select("user_id,bank,country")) as Json[];
  if (!req || !code) return toHub("ko");

  const s = await eb(await makeJwt(), "/sessions", { code });
  const accounts = mapAccounts(s.accounts);
  if (!accounts.length) return toHub("none");
  must(await db.from("bank_connections").upsert({
    session_id: s.session_id, user_id: req.user_id, bank: req.bank, country: req.country,
    valid_until: s.access?.valid_until || new Date(Date.now() + 90 * DAY).toISOString(),
  }));
  must(await db.from("bank_accounts").upsert(
    accounts.map((a: Json) => ({ ...a, user_id: req.user_id, session_id: s.session_id, bank: req.bank, last_error: null })),
    { onConflict: "user_id,account_key" },
  ));
  // Anciennes connexions qui ne servent plus à aucun compte.
  const used = (must(await db.from("bank_accounts").select("session_id").eq("user_id", req.user_id)) as Json[]).map((a) => a.session_id);
  const all = must(await db.from("bank_connections").select("session_id").eq("user_id", req.user_id)) as Json[];
  const stale = all.map((c) => c.session_id).filter((id) => !used.includes(id));
  if (stale.length) must(await db.from("bank_connections").delete().in("session_id", stale));

  // L'historique arrive en arrière-plan, sans faire attendre le retour au Hub.
  const job = sync(req.user_id, "connect", s.session_id).catch((e) => logError("synchro initiale", e));
  // @ts-ignore EdgeRuntime est fourni par Supabase
  EdgeRuntime.waitUntil(job);
  return toHub("ok");
}

// ---------- Synchro ----------
async function fetchTransactions(jwt: string, uid: string, from: string) {
  const out: Json[] = [];
  let next = "";
  do {
    const r: Json = await eb(jwt, `/accounts/${uid}/transactions?date_from=${from}${next ? `&continuation_key=${encodeURIComponent(next)}` : ""}`);
    out.push(...(r.transactions || []));
    next = r.continuation_key || "";
  } while (next);
  return out;
}

async function syncAccount(jwt: string, acc: Json) {
  const today = parisDay();
  const last = must(await db.from("bank_transactions").select("booked_on").eq("account_id", acc.id).eq("pending", false)
    .order("booked_on", { ascending: false }).limit(1).maybeSingle()) as Json;
  let from = syncFrom(today, last?.booked_on || null);
  // On lit tout avant d'écrire : un échec en route laisse les anciennes données intactes.
  const balance = pickBalance((await eb(jwt, `/accounts/${acc.uid}/balances`)).balances);
  let list: Json[];
  try {
    list = await fetchTransactions(jwt, acc.uid, from);
  } catch (e) {
    if (!(e instanceof BankError && e.code === "WRONG_TRANSACTIONS_PERIOD")) throw e;
    from = fallbackFrom(today, from, e.detail);
    list = await fetchTransactions(jwt, acc.uid, from);
  }
  const rows = await mapTransactions(list, today);
  must(await db.rpc("bank_replace_transactions", { p_account: acc.id, p_from: from, p_rows: rows }));
  const at = new Date().toISOString();
  must(await db.from("bank_accounts").update({
    last_sync_at: at, last_error: null,
    ...(balance ? { balance_cents: balance.cents, balance_at: at, currency: acc.currency || balance.currency } : {}),
  }).eq("id", acc.id));
}

// ---------- Notifs ----------
// Envoie une notif à tous les appareils, une seule fois par clé.
async function notify(userId: string, key: string, message: { title: string; body: string; tag: string }) {
  const mark = { user_id: userId, event_uid: key };
  if ((must(await db.from("push_sent").select("event_uid").match(mark)) as Json[]).length) return;
  const subs = must(await db.from("push_subscriptions").select("endpoint,p256dh,auth").eq("user_id", userId)) as Json[];
  webpush.setVapidDetails(HUB, env("VAPID_PUBLIC_KEY"), env("VAPID_PRIVATE_KEY"));
  const payload = JSON.stringify({ ...message, url: "./#finance" });
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 12 * 3600, urgency: "high" });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await db.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
      else console.error("push", code);
    }
  }
  if (sent) must(await db.from("push_sent").upsert(mark)); // rien d'envoyé : on réessaie à la prochaine synchro
}

// Solde bas, maintenant ou bientôt.
async function alertLow(userId: string) {
  const today = parisDay();
  const accounts = (must(await db.from("bank_accounts").select("id,bank,iban_last4,balance_cents,currency,last_error").eq("user_id", userId)) as Json[])
    .filter((a) => isWatched(a) && !a.last_error); // synchro ratée : le solde n'est plus sûr
  for (const a of accounts) {
    const txs = must(await db.from("bank_transactions").select("day,amount_cents,currency,label").eq("account_id", a.id)
      .gte("day", new Date(Date.now() - 75 * DAY).toISOString().slice(0, 10)).order("day", { ascending: false }).limit(1000)) as Json[];
    const low = lowBalance(a.balance_cents, txs, today);
    if (!low) continue;
    await notify(userId, `${lowKey(low)}|${a.id}`, { ...lowText(low), tag: "low-balance" });
  }
}

// ---------- Notifs freelance : déclaration URSSAF, formulaire CFE, fin de l'ACRE, plafond de TVA ----------
async function alertTax(userId: string) {
  const settings = must(await db.from("freelance_tax").select("start_on,acre_until,income_keys,salary,cfe_done").eq("user_id", userId).maybeSingle()) as Json;
  if (!settings) return;
  const rows = must(await db.from("freelance_months").select("month,revenue_cents,done").eq("user_id", userId)) as Json[];
  const txs = must(await db.from("bank_transactions").select("day,amount_cents,currency,label").eq("user_id", userId)
    .or("label.ilike.VIR*,label.ilike.*URSSAF*").order("day", { ascending: false }).limit(1000)) as Json[];
  const state = freelanceTax({ settings, rows, incomes: txs.filter((t) => isIncome(t, settings.income_keys)), urssaf: txs.filter((t) => /urssaf/i.test(t.label)) }, parisDay());
  for (const r of state.reminders) await notify(userId, r.key, { title: r.title, body: r.body, tag: `tax-${r.kind}` });
}

// Renvoie null si le budget du jour est atteint.
async function sync(userId: string, trigger: "auto" | "manual" | "connect", sessionId?: string) {
  let q = db.from("bank_accounts").select("id,uid,currency,bank_connections(valid_until)").eq("user_id", userId);
  if (sessionId) q = q.eq("session_id", sessionId);
  const accounts = must(await q) as Json[];
  if (!accounts.length) return { ok: true, errors: 0 };
  const jwt = await makeJwt();
  const run = must(await db.rpc("bank_claim_sync", { p_user: userId, p_trigger: trigger }));
  if (run === null) return null;

  const results = await Promise.all(accounts.map(async (acc) => {
    try {
      const until = acc.bank_connections?.valid_until;
      if (!until || Date.parse(until) <= Date.now()) {
        must(await db.from("bank_accounts").update({ last_error: EXPIRED }).eq("id", acc.id));
        return false;
      }
      await syncAccount(jwt, acc);
      return true;
    } catch (e) {
      logError("synchro d'un compte", e);
      await db.from("bank_accounts").update({ last_error: explain(e) }).eq("id", acc.id);
      return false;
    }
  }));
  const errors = results.filter((r) => !r).length;
  await db.from("bank_sync_runs").update({ finished_at: new Date().toISOString(), ok: !errors }).eq("id", run);
  await alertLow(userId).catch((e) => logError("alerte solde", e)); // ne doit jamais faire échouer la synchro
  await alertTax(userId).catch((e) => logError("alerte freelance", e));
  return { ok: !errors, errors };
}

// ---------- Qui appelle ? ----------
async function ownerFromJwt(req: Request): Promise<string | null> {
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt || !OWNER) return null;
  const { data } = await db.auth.getUser(jwt);
  return data?.user && (data.user.email || "").toLowerCase() === OWNER ? data.user.id : null;
}
async function isCron(req: Request) {
  const given = req.headers.get("x-cron-secret");
  if (!given) return false;
  const expected = must(await db.rpc("bank_cron_secret")) as string | null;
  return !!expected && given === expected;
}
async function ownerId(): Promise<string | null> {
  const { data } = await db.auth.admin.listUsers({ perPage: 200 });
  return (OWNER && data?.users.find((u: Json) => (u.email || "").toLowerCase() === OWNER)?.id) || null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const route = `${req.method} ${url.pathname.replace(/\/+$/, "").split("/").pop()}`;
  if (route === "GET callback") {
    try { return await callback(url); } catch (e) { logError("callback", e); return toHub("ko"); }
  }
  try {
    if (route === "POST sync" && await isCron(req)) {
      const id = await ownerId();
      if (!id) return json({ error: "FREELANCE_EMAIL inconnu" }, 500);
      return json(await sync(id, "auto") || { ok: true, skipped: true });
    }
    const user = await ownerFromJwt(req);
    if (!user) return json({ error: "Non autorisé." }, 403);
    if (route === "GET list") return json({ banks: await listBanks(await makeJwt()) });
    if (route === "POST start") {
      const body = await req.json().catch(() => ({}));
      return await start(user, String(body?.bank || ""));
    }
    if (route === "POST sync") {
      const r = await sync(user, "manual");
      return r ? json(r) : json({ error: "Synchro manuelle déjà faite aujourd'hui. Les synchros automatiques continuent." }, 429);
    }
    return json({ error: "Route inconnue." }, 404);
  } catch (e) {
    logError(route, e);
    return json({ error: e instanceof BankError ? explain(e) : "Erreur du serveur. Vérifie les secrets et le SQL bank.sql." }, 500);
  }
});
