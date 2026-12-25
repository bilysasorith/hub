// node --test scripts/net.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { request } from "./net.mjs";

const run = (steps) => {
  let n = 0;
  const fetchFn = async () => { const s = steps[n++]; if (s instanceof Error) throw s; return new Response("corps", { status: s }); };
  return { go: () => request("https://x.test", {}, { waits: [0, 0], fetchFn }), calls: () => n };
};

test("coupure puis réponse : réessaie", async () => {
  const r = run([new TypeError("fetch failed"), 503, 200]);
  assert.deepEqual(await r.go(), { ok: true, status: 200, text: "corps" });
  assert.equal(r.calls(), 3);
});
test("refus (401) : un seul essai", async () => {
  const r = run([401, 200]);
  assert.equal((await r.go()).status, 401);
  assert.equal(r.calls(), 1);
});
test("coupure persistante : l'erreur remonte", async () => {
  const r = run([1, 2, 3].map(() => new TypeError("fetch failed")));
  await assert.rejects(r.go(), /fetch failed/);
  assert.equal(r.calls(), 3);
});
