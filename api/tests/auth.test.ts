import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setPremiumLookupForTests } from "../lib/routes/billing";
import { freshDb, account, call, objects, type TestDb } from "./harness";
import { setSupabaseForTests } from "../lib/core";
import { retryPendingDeletions, setRevenueCatDeleteForTests } from "../lib/revenuecatErase";
import { setAppleForTests } from "../lib/apple";

let db: TestDb;
const deletedAuth: string[] = [];
before(async () => {
  db = await freshDb();
  setSupabaseForTests({ auth: { admin: { deleteUser: async (id: string) => { deletedAuth.push(id); return { error: null }; } } } } as never);
});
after(async () => { setSupabaseForTests(null); await db.close(); });

test("first request creates a profile from sign-up metadata", async () => {
  const t = account("new@x.com", { name: "Newbie" });
  const r = await call("GET", "/auth/me", { token: t });
  assert.equal(r.status, 200);
  assert.equal(r.data.name, "Newbie");
  assert.equal(r.data.plan, "free");
  assert.match(r.data.id, /^[0-9a-f]{24}$/);
  assert.equal(r.data.legal.update_required, false);
  const again = await call("GET", "/auth/me", { token: t });
  assert.equal(again.data.id, r.data.id);
});

test("a migrated profile is claimed by email and keeps its ID", async () => {
  const id = "65a1b2c3d4e5f60718293a4b";
  await db.sql`insert into profiles (id, email, name, plan) values (${id}, 'Old@X.com', 'Old', 'premium')`;
  // An unconfirmed sign-up with the same email can't take the account.
  let r = await call("GET", "/auth/me", { token: account("OLD@x.com", {}, { confirmed: false }) });
  assert.equal(r.status, 403);
  r = await call("GET", "/auth/me", { token: account("old@x.com") });
  assert.equal(r.data.id, id);
  assert.equal(r.data.plan, "premium");
});

test("no or bad token -> 401", async () => {
  assert.equal((await call("GET", "/auth/me")).status, 401);
  assert.equal((await call("GET", "/auth/me", { token: "garbage" })).status, 401);
});

test("PATCH /me validates and saves", async () => {
  const t = account("p@x.com");
  let r = await call("PATCH", "/me", { token: t, body: { username: "Bad Name!" } });
  assert.equal(r.status, 400);
  r = await call("PATCH", "/me", { token: t, body: { profile: { age: 5 } } });
  assert.equal(r.status, 422);
  r = await call("PATCH", "/me", { token: t, body: { name: " Pat ", nom_name: "Nommy", profile: { weight_kg: 80 }, targets: { calories: 2200 } } });
  assert.equal(r.status, 200);
  assert.equal(r.data.name, "Pat");
  assert.equal(r.data.nom_name, "Nommy");
  assert.equal(r.data.targets.calories, 2200);
  assert.equal(r.data.macro_mode, "auto");
  assert.equal(r.data.profile.start_weight_kg, 80);
  const [{ n }] = await db.sql`select count(*)::int n from weight_logs w join profiles p on p.id = w.user_id where p.email = 'p@x.com'`;
  assert.equal(n, 1);
  r = await call("PATCH", "/me", { token: t, body: { targets: { protein_g: 100 } } });
  assert.equal(r.data.macro_mode, "manual");
  assert.equal(r.data.targets.protein_g, 100);
});

test("onboarding computes targets", async () => {
  const t = account("o@x.com");
  const r = await call("POST", "/me/onboarding", { token: t, body: { profile: { goal: "lose", age: 30, height_cm: 170, weight_kg: 80, sex: "female", activity_level: "light", pace_lb_per_week: 1 } } });
  assert.equal(r.status, 200);
  assert.equal(r.data.onboarding_complete, true);
  assert.ok(r.data.targets.calories >= 1000);
  assert.equal((await call("POST", "/me/onboarding", { token: t, body: {} })).status, 422);
});

test("notifications, privacy, entitlement", async () => {
  const t = account("n@x.com");
  let r = await call("PATCH", "/me/notifications", { token: t, body: { breakfast: true, bogus: true } });
  assert.equal(r.data.breakfast, true);
  assert.equal("bogus" in r.data, false);
  r = await call("PATCH", "/me/privacy", { token: t, body: { show_streak: false } });
  assert.equal(r.data.show_streak, false);
  // The app can't grant itself Premium: only RevenueCat's answer counts.
  setPremiumLookupForTests(async () => null);
  r = await call("POST", "/me/entitlement", { token: t, body: { premium: true } });
  assert.equal(r.data.plan, "free");
  setPremiumLookupForTests(async () => true);
  r = await call("POST", "/me/entitlement", { token: t, body: { premium: false } });
  assert.equal(r.data.plan, "premium");
  setPremiumLookupForTests(async () => false);
  r = await call("POST", "/me/entitlement", { token: t, body: { premium: true } });
  assert.equal(r.data.plan, "free");
  setPremiumLookupForTests(async () => null);
  r = await call("GET", "/me/usage", { token: t });
  assert.equal(r.status, 200);
});

test("DELETE /me removes data, photos and the login", async () => {
  const t = account("d@x.com");
  const me = (await call("GET", "/auth/me", { token: t })).data;
  const photo = `nomnom/uploads/${me.id}/11111111-2222-3333-4444-555555555555.jpg`;
  await db.sql`insert into food_logs (id, user_id, name, image_path) values ('65b000000000000000000009', ${me.id}, 'Toast', ${photo})`;
  objects.set(photo, { data: new Uint8Array([1]), contentType: "image/jpeg" });
  // A scan that was never logged still leaves a photo in the upload folder: it goes too.
  const stray = `nomnom/uploads/${me.id}/99999999-2222-3333-4444-555555555555.jpg`;
  objects.set(stray, { data: new Uint8Array([2]), contentType: "image/jpeg" });
  await db.sql`update profiles set apple_refresh_token = 'rt-123' where id = ${me.id}`;
  const erased: string[] = [];
  setRevenueCatDeleteForTests(async id => { erased.push(id); return [true, "deleted"]; });
  const revoked: string[] = [];
  setAppleForTests({ revoke: async tok => { revoked.push(tok); return true; } });
  const r = await call("DELETE", "/me", { token: t });
  assert.deepEqual(r.data, { deleted: true, photos_erased: 2, revenuecat: "deleted" });
  assert.equal((await db.sql`select 1 from profiles where id = ${me.id}`).length, 0);
  assert.equal((await db.sql`select 1 from food_logs where user_id = ${me.id}`).length, 0);
  assert.equal(objects.has(photo), false);
  assert.equal(objects.has(stray), false);
  assert.equal(deletedAuth.length, 1);
  assert.deepEqual(erased, [me.id]); // RevenueCat app user ID == account id
  assert.deepEqual(revoked, ["rt-123"]);
});

test("RevenueCat erasure: queued when RevenueCat fails, retried by the cron sweep with backoff", async () => {
  const t = account("d2@x.com");
  const me = (await call("GET", "/auth/me", { token: t })).data;
  setRevenueCatDeleteForTests(async () => [false, "http_503"]);
  setAppleForTests({ revoke: async () => { throw new Error("apple down"); } }); // never blocks the deletion
  const r = await call("DELETE", "/me", { token: t });
  assert.deepEqual(r.data, { deleted: true, photos_erased: 0, revenuecat: "pending" });
  const [row] = await db.sql`select attempts, last_error, next_attempt_at from deletion_retry where app_user_id = ${me.id}`;
  assert.deepEqual([row.attempts, row.last_error], [1, "http_503"]);
  assert.ok(row.next_attempt_at > new Date());
  assert.equal(await retryPendingDeletions(), 0); // backoff not elapsed yet
  await db.sql`update deletion_retry set next_attempt_at = now() - interval '1 minute' where app_user_id = ${me.id}`;
  setRevenueCatDeleteForTests(async () => [true, "deleted"]);
  assert.equal(await retryPendingDeletions(), 1);
  assert.equal((await db.sql`select 1 from deletion_retry where app_user_id = ${me.id}`).length, 0);
  setAppleForTests({ revoke: async () => true });
});

test("Apple sign-in: claims a migrated Apple profile by subject id; stores the refresh token", async () => {
  const id = "65a1b2c3d4e5f60718293a99";
  await db.sql`insert into profiles (id, email, name, plan, apple_sub, has_password, apple_link_open, auth_providers)
    values (${id}, 'abc@privaterelay.appleid.com', 'Appler', 'free', '001234.abcd', false, true, ${db.sql.json([{ provider: "apple", subject: "001234.abcd" }])})`;
  // Supabase gave this Apple identity a different email than Emergent stored: the subject id still finds the profile.
  const t = account("other@icloud.com", {}, { auth: {
    app_metadata: { provider: "apple", providers: ["apple"] },
    identities: [{ provider: "apple", id: "001234.abcd", identity_data: { sub: "001234.abcd", email: "other@icloud.com" } }],
  } });
  const r = await call("GET", "/auth/me", { token: t });
  assert.equal(r.data.id, id);
  assert.deepEqual([r.data.auth_providers, r.data.has_password], [["apple"], false]);
  const [p] = await db.sql`select apple_link_open, auth_user_id from profiles where id = ${id}`;
  assert.equal(p.apple_link_open, false);
  assert.ok(p.auth_user_id);
  // A different Apple identity can't take it afterwards.
  const t2 = account("thief@x.com", {}, { auth: { app_metadata: { provider: "apple" }, identities: [{ provider: "apple", id: "001234.abcd", identity_data: { sub: "001234.abcd" } }] } });
  assert.notEqual((await call("GET", "/auth/me", { token: t2 })).data.id, id);

  setAppleForTests({ exchange: async code => (code === "good-code-123456" ? "rt-new" : null) });
  let x = await call("POST", "/me/apple/authorization-code", { token: t, body: { authorization_code: "good-code-123456" } });
  assert.deepEqual([x.status, x.data], [200, { stored: true }]);
  assert.equal((await db.sql`select apple_refresh_token from profiles where id = ${id}`)[0].apple_refresh_token, "rt-new");
  x = await call("POST", "/me/apple/authorization-code", { token: t, body: { authorization_code: "bad-code-1234567" } });
  assert.deepEqual(x.data, { stored: false });
});
