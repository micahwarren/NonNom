import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { freshDb, account, call, type TestDb } from "./harness";
import { reminderTick } from "../lib/routes/push";
import { notifyUserId } from "../lib/push";

let db: TestDb;
const realFetch = globalThis.fetch;
let sent: any[] = [];
let ticket: (to: string) => any = () => ({ status: "ok", id: "x" });
before(async () => {
  db = await freshDb();
  globalThis.fetch = (async (url: any, init: any) => {
    assert.equal(String(url), "https://exp.host/--/api/v2/push/send");
    const msgs = JSON.parse(init.body);
    sent.push(...msgs);
    return new Response(JSON.stringify({ data: msgs.map((m: any) => ticket(m.to)) }), { status: 200 });
  }) as typeof fetch;
});
after(async () => { globalThis.fetch = realFetch; await db.close(); });
beforeEach(() => { sent = []; ticket = () => ({ status: "ok", id: "x" }); });

const me = async (t: string) => (await call("GET", "/auth/me", { token: t })).data;

test("register-push stores the Expo token and marks the profile", async () => {
  const t = account("push@x.com");
  const u = await me(t);
  let r = await call("POST", "/register-push", { token: t, body: { user_id: "65a1b2c3d4e5f60718293a4b", platform: "ios", device_token: "abc" } });
  assert.equal(r.status, 403);
  r = await call("POST", "/register-push", { token: t, body: { user_id: u.id, platform: "ios", device_token: "apnsabc" } });
  assert.equal(r.status, 409);
  r = await call("POST", "/register-push", { token: t, tz: 300, body: { user_id: u.id, platform: "ios", device_token: "apnsabc", expo_push_token: "ExponentPushToken[aaa]" } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.data, { status: "registered" });
  // re-register same token: still one row
  r = await call("POST", "/register-push", { token: t, body: { user_id: u.id, platform: "ios", device_token: "ExponentPushToken[aaa]" } });
  assert.equal(r.status, 201);
  const rows = await db.sql`select * from push_tokens where user_id = ${u.id} and expo_token is not null`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].native_token, null);
  const [p] = await db.sql`select push_registered_at, push_platform, tz_offset from profiles where id = ${u.id}`;
  assert.ok(p.push_registered_at);
  assert.equal(p.push_platform, "ios");

  assert.equal(await notifyUserId(u.id, "friend_activity", "Hi", "There", "/friends"), true);
  assert.deepEqual(sent[0], { to: "ExponentPushToken[aaa]", title: "Hi", body: "There", sound: "default", data: { action_url: "/friends" } });

  // toggle off -> nothing sent
  await call("PATCH", "/me/notifications", { token: t, body: { friend_activity: false } });
  assert.equal(await notifyUserId(u.id, "friend_activity", "Hi", "There"), false);

  // dead token is removed
  ticket = () => ({ status: "error", details: { error: "DeviceNotRegistered" } });
  await notifyUserId(u.id, "streak", "x", "y");
  assert.equal((await db.sql`select 1 from push_tokens where expo_token = 'ExponentPushToken[aaa]'`).length, 0);

  // Sign-out removes this device's token.
  r = await call("POST", "/unregister-push", { token: t, body: { expo_push_token: "ExponentPushToken[aaa]" } });
  assert.deepEqual([r.status, r.data], [200, { status: "unregistered" }]);
  assert.equal((await db.sql`select 1 from push_tokens where expo_token = 'ExponentPushToken[aaa]'`).length, 0);
});

test("reminders: meal and streak windows, sent once per day", async () => {
  const t = account("remind@x.com");
  const u = await me(t);
  await call("PATCH", "/me/notifications", { token: t, body: { lunch: true } });
  await call("POST", "/register-push", { token: t, tz: 0, body: { user_id: u.id, platform: "ios", device_token: "ExponentPushToken[rem]" } });

  const lunch = new Date("2026-12-08T12:35:00Z");
  await reminderTick(lunch);
  let mine = sent.filter(m => m.to === "ExponentPushToken[rem]");
  assert.equal(mine.length, 1);
  assert.equal(mine[0].title, "Nom says: time for lunch! 🥗");
  assert.equal(mine[0].body, "Log your lunch when you're ready! 😋");
  await reminderTick(new Date("2026-12-08T12:40:00Z"));
  assert.equal(sent.filter(m => m.to === "ExponentPushToken[rem]").length, 1); // deduped

  await reminderTick(new Date("2026-12-08T12:55:00Z")); // outside window, nothing new
  await reminderTick(new Date("2026-12-08T20:31:00Z"));
  mine = sent.filter(m => m.to === "ExponentPushToken[rem]");
  assert.equal(mine.length, 2);
  assert.equal(mine[1].title, "Nom is waiting! 🔥");
  assert.equal(mine[1].body, "Log one thing today and start a streak! ✨");
  assert.deepEqual(mine[1].data, { action_url: "/(tabs)" });
});

test("cron endpoint needs CRON_SECRET", async () => {
  delete process.env.CRON_SECRET;
  assert.equal((await call("POST", "/cron/reminders")).status, 503);
  process.env.CRON_SECRET = "cron-secret-value";
  assert.equal((await call("POST", "/cron/reminders")).status, 401);
  assert.equal((await call("POST", "/cron/reminders", { token: "wrong" })).status, 401);
  const r = await call("POST", "/cron/reminders", { token: "cron-secret-value" });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
});
