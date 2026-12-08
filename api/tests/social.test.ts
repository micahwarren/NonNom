import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, account, call, type TestDb } from "./harness";

let db: TestDb;
before(async () => { db = await freshDb(); });
after(() => db.close());

async function user(email: string, username: string, meta: Record<string, unknown> = {}) {
  const token = account(email, meta);
  await call("GET", "/auth/me", { token });
  const r = await call("PATCH", "/me", { token, body: { username } });
  return { token, id: r.data.id as string };
}

test("friends: search, request, accept, list, remove", async () => {
  const a = await user("a@x.com", "alice");
  const b = await user("b@x.com", "bobby");
  let r = await call("GET", "/social/users/search?q=bo", { token: a.token });
  assert.equal(r.data.results.length, 1);
  assert.equal(r.data.results[0].relationship, null);
  assert.equal(r.data.results[0].streak_days, null);
  assert.equal((await call("GET", "/social/users/search?q=b", { token: a.token })).status, 422);

  assert.equal((await call("POST", "/social/friends/request", { token: a.token, body: { username: "nobody" } })).status, 404);
  assert.equal((await call("POST", "/social/friends/request", { token: a.token, body: { username: "@alice" } })).data.detail, "That's you!");
  r = await call("POST", "/social/friends/request", { token: a.token, body: { username: "@Bobby" } });
  assert.equal(r.status, 201);
  assert.equal(r.data.status, "outgoing");
  const rid = r.data.request_id;
  assert.equal((await call("POST", "/social/friends/request", { token: a.token, body: { username: "bobby" } })).status, 409);
  assert.equal((await call("GET", "/social/users/search?q=al", { token: b.token })).data.results[0].relationship, "incoming");
  assert.equal((await call("GET", "/social/friends", { token: b.token })).data.incoming.length, 1);
  assert.equal((await call("POST", `/social/friends/${rid}/accept`, { token: a.token })).status, 404); // requester can't accept
  r = await call("POST", `/social/friends/${rid}/accept`, { token: b.token });
  assert.deepEqual(r.data, { status: "friends" });
  r = await call("GET", "/social/friends", { token: a.token });
  assert.equal(r.data.friends.length, 1);
  assert.equal(r.data.friends[0].id, b.id);
  assert.equal(typeof r.data.friends[0].streak_days, "number");
  r = await call("GET", "/social/buddies", { token: a.token });
  assert.equal(r.data.me.id, a.id);
  assert.equal(r.data.friends.length, 1);
  assert.equal((await call("POST", "/social/friends/request", { token: b.token, body: { username: "alice" } })).data.detail, "You're already friends");
  assert.equal((await call("DELETE", "/social/friends/bad", { token: a.token })).status, 400);
  assert.equal((await call("DELETE", `/social/friends/${rid}`, { token: a.token })).data.deleted, true);
  assert.equal((await call("DELETE", `/social/friends/${rid}`, { token: a.token })).status, 404);
});

test("mutual request auto-accepts; blocks", async () => {
  const c = await user("c@x.com", "carol");
  const d = await user("d@x.com", "danny");
  await call("POST", "/social/friends/request", { token: c.token, body: { username: "danny" } });
  const r = await call("POST", "/social/friends/request", { token: d.token, body: { username: "carol" } });
  assert.equal(r.data.status, "friends");
  assert.equal((await call("POST", "/social/block", { token: c.token, body: { user_id: c.id } })).status, 400);
  assert.equal((await call("POST", "/social/block", { token: c.token, body: { user_id: d.id } })).status, 201);
  assert.equal((await call("POST", "/social/block", { token: c.token, body: { user_id: d.id } })).status, 201);
  assert.equal((await call("GET", "/social/friends", { token: c.token })).data.friends.length, 0);
  assert.equal((await call("GET", "/social/blocks", { token: c.token })).data.blocked[0].id, d.id);
  assert.equal((await call("GET", "/social/users/search?q=dan", { token: c.token })).data.results.length, 0);
  assert.equal((await call("POST", "/social/friends/request", { token: d.token, body: { username: "carol" } })).status, 403);
  assert.deepEqual((await call("DELETE", `/social/block/${d.id}`, { token: c.token })).data, { unblocked: true });
  assert.equal((await call("GET", "/social/blocks", { token: c.token })).data.blocked.length, 0);
});

test("invites: code, redeem, signup with invite", async () => {
  const e = await user("e@x.com", "erin");
  const r = await call("GET", "/social/invite", { token: e.token });
  assert.match(r.data.code, /^[A-Z0-9]{7}$/);
  assert.equal((await call("GET", "/social/invite", { token: e.token })).data.code, r.data.code);
  const code = r.data.code;

  const f = await user("f@x.com", "frank");
  assert.equal((await call("POST", "/social/invite/redeem", { token: f.token, body: { code: "ZZZZZZ" } })).status, 404);
  assert.deepEqual((await call("POST", "/social/invite/redeem", { token: f.token, body: { code: code.toLowerCase() } })).data, { connected: true });
  assert.equal((await call("POST", "/social/invite/redeem", { token: f.token, body: { code } })).status, 409);
  assert.equal((await call("GET", "/social/friends", { token: f.token })).data.friends[0].id, e.id);

  // invite code passed in Supabase sign-up metadata
  const g = account("g@x.com", { invite_code: code.toLowerCase() });
  await call("GET", "/auth/me", { token: g });
  const inv = await call("GET", "/social/invite", { token: e.token });
  assert.equal(inv.data.friends_joined, 2);
  const [fr] = await db.sql`select via, status from friendships where requester = ${e.id} order by id desc limit 1`;
  assert.deepEqual({ ...fr }, { via: "invite", status: "accepted" });
});

test("feed and reactions", async () => {
  const h = await user("h@x.com", "harry");
  const i = await user("i@x.com", "irene");
  await call("POST", "/social/friends/request", { token: h.token, body: { username: "irene" } });
  const req = (await call("GET", "/social/friends", { token: i.token })).data.incoming[0].request_id;
  await call("POST", `/social/friends/${req}/accept`, { token: i.token });
  for (let n = 0; n < 22; n++) {
    await db.sql`insert into social_posts (id, user_id, kind, text, meta, dedupe_key, created_at)
      values (${"66" + String(n).padStart(22, "0")}, ${h.id}, 'streak', ${"post " + n}, ${db.sql.json({ key: "k", days: n })}, ${"k" + n}, now())`;
  }
  let r = await call("GET", "/social/feed", { token: i.token });
  assert.equal(r.data.items.length, 20);
  assert.equal(r.data.friends_count, 1);
  assert.equal(r.data.items[0].text, "post 21");
  assert.deepEqual(r.data.items[0].meta, { days: 21 });
  assert.deepEqual(r.data.items[0].reactions, { high_five: 0, nice: 0, fire: 0 });
  assert.equal(r.data.items[0].is_mine, false);
  assert.ok(r.data.next_cursor);
  const r2 = await call("GET", `/social/feed?cursor=${r.data.next_cursor}`, { token: i.token });
  assert.equal(r2.data.items.length, 2);
  assert.equal(r2.data.next_cursor, null);

  const pid = r.data.items[0].id;
  assert.equal((await call("POST", `/social/posts/${pid}/react`, { token: i.token, body: { type: "wow" } })).status, 422);
  assert.deepEqual((await call("POST", `/social/posts/${pid}/react`, { token: i.token, body: { type: "fire" } })).data, { my_reaction: "fire" });
  assert.deepEqual((await call("POST", `/social/posts/${pid}/react`, { token: i.token, body: { type: "nice" } })).data, { my_reaction: "nice" });
  r = await call("GET", "/social/feed", { token: i.token });
  assert.deepEqual(r.data.items[0].reactions, { high_five: 0, nice: 1, fire: 0 });
  assert.equal(r.data.items[0].my_reaction, "nice");
  assert.deepEqual((await call("POST", `/social/posts/${pid}/react`, { token: i.token, body: { type: "nice" } })).data, { my_reaction: null });

  const stranger = await user("j@x.com", "jacky");
  assert.equal((await call("POST", `/social/posts/${pid}/react`, { token: stranger.token, body: { type: "fire" } })).status, 403);
  assert.equal((await call("POST", `/social/posts/${"0".repeat(24)}/react`, { token: stranger.token, body: { type: "fire" } })).status, 404);
});

test("report a user: stored, blocks by default, not yourself", async () => {
  const e = await user("rep-e@x.com", "reporter_e");
  const f = await user("rep-f@x.com", "reported_f");
  await call("POST", "/social/friends/request", { token: e.token, body: { username: "reported_f" } });
  await call("POST", "/social/friends/request", { token: f.token, body: { username: "reporter_e" } });
  let r = await call("POST", "/social/report", { token: e.token, body: { user_id: f.id, reason: "harassment", details: "rude name" } });
  assert.deepEqual([r.status, r.data], [201, { reported: true, blocked: true }]);
  const [rep] = await db.sql`select reporter, reported, reason, details from reports where reporter = ${e.id}`;
  assert.deepEqual({ ...rep }, { reporter: e.id, reported: f.id, reason: "harassment", details: "rude name" });
  assert.equal((await db.sql`select 1 from blocks where blocker = ${e.id} and blocked = ${f.id}`).length, 1);
  assert.equal((await db.sql`select 1 from friendships where ${e.id} = any(users) and ${f.id} = any(users)`).length, 0);
  r = await call("POST", "/social/report", { token: e.token, body: { user_id: e.id } });
  assert.equal(r.status, 400);
});
