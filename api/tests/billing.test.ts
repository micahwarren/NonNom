import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, type TestDb } from "./harness";
import { setPremiumLookupForTests } from "../lib/routes/billing";

let db: TestDb;
const U = "65a1b2c3d4e5f60718293a4b";
before(async () => {
  db = await freshDb();
  process.env.REVENUECAT_WEBHOOK_AUTH = "s3cret-webhook";
  await db.sql`insert into profiles (id, email, name) values (${U}, 'a@x.com', 'A')`;
});
after(() => db.close());

async function fetchHook(event: Record<string, unknown>, auth = "Bearer s3cret-webhook") {
  const { dispatch } = await import("../lib/router");
  const res = await dispatch(new Request("http://t/api/webhooks/revenuecat", { method: "POST", headers: { Authorization: auth, "Content-Type": "application/json" }, body: JSON.stringify({ event }) }));
  return { status: res.status, data: await res.json() };
}
const plan = async () => (await db.sql`select plan, last_billing_event from profiles where id = ${U}`)[0];

test("rejects a wrong secret", async () => {
  const r = await fetchHook({ id: "e0", type: "INITIAL_PURCHASE", app_user_id: U }, "Bearer nope");
  assert.equal(r.status, 401);
});

test("purchase -> premium, expiration -> free, duplicates ignored", async () => {
  setPremiumLookupForTests(async () => null);
  let r = await fetchHook({ id: "e1", type: "INITIAL_PURCHASE", app_user_id: U, entitlement_ids: ["pro"], price: 4.99 });
  assert.deepEqual(r.data, { ok: true, premium: true });
  assert.equal((await plan()).plan, "premium");
  r = await fetchHook({ id: "e1", type: "INITIAL_PURCHASE", app_user_id: U });
  assert.deepEqual(r.data, { ok: true, duplicate: true });
  r = await fetchHook({ id: "e2", type: "CANCELLATION", app_user_id: U, expiration_at_ms: Date.now() + 86_400_000 });
  assert.equal((await plan()).plan, "premium"); // cancelled, but paid up until it expires
  r = await fetchHook({ id: "e3", type: "EXPIRATION", app_user_id: U, entitlement_ids: ["pro"] });
  assert.deepEqual(r.data, { ok: true, premium: false });
  assert.deepEqual(await plan(), { plan: "free", last_billing_event: "EXPIRATION" });
  const [{ n }] = await db.sql`select count(*)::int n from billing_events`;
  assert.equal(n, 3);
});

test("anonymous ids and other entitlements are skipped; live lookup wins", async () => {
  let r = await fetchHook({ id: "e4", type: "RENEWAL", app_user_id: "$RCAnonymousID:abc" });
  assert.equal(r.data.skipped, "no NomNom user id on event");
  r = await fetchHook({ id: "e5", type: "RENEWAL", app_user_id: U, entitlement_ids: ["other"] });
  assert.equal(r.data.skipped, "other entitlement");
  setPremiumLookupForTests(async () => false);
  r = await fetchHook({ id: "e6", type: "RENEWAL", app_user_id: "$RCAnonymousID:abc", aliases: [U] });
  assert.deepEqual(r.data, { ok: true, premium: false });
  setPremiumLookupForTests(async () => null);
});

test("a refund ends Premium now; a transfer with no live answer changes nothing", async () => {
  setPremiumLookupForTests(async () => null);
  await fetchHook({ id: "r1", type: "INITIAL_PURCHASE", app_user_id: U, entitlement_ids: ["pro"] });
  assert.equal((await plan()).plan, "premium");
  let r = await fetchHook({ id: "r2", type: "CANCELLATION", app_user_id: U, cancel_reason: "CUSTOMER_SUPPORT", expiration_at_ms: Date.now() - 1000 });
  assert.deepEqual(r.data, { ok: true, premium: false });
  assert.equal((await plan()).plan, "free");
  r = await fetchHook({ id: "r3", type: "TRANSFER", transferred_from: ["65a1b2c3d4e5f60718293a4c"], transferred_to: [U] });
  assert.equal((await plan()).plan, "free");
});
