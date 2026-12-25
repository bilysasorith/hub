// Requête réseau des robots : réessaie sur coupure, délai dépassé, 429 ou erreur serveur (5xx).
// Le corps est lu ici, car la connexion peut aussi tomber pendant la lecture.
export async function request(url, opts = {}, { waits = [2000, 8000, 20000], timeout = 30000, fetchFn = fetch } = {}) {
  for (let i = 0; ; i++) {
    const last = i >= waits.length;
    try {
      const res = await fetchFn(url, { ...opts, signal: AbortSignal.timeout(timeout) });
      const text = await res.text();
      if (last || !(res.status === 429 || res.status >= 500)) return { ok: res.ok, status: res.status, text };
    } catch (e) {
      if (last) throw e;
    }
    await new Promise((r) => setTimeout(r, waits[i]));
  }
}
