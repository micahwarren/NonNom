import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, account, call, aiReplies, type TestDb } from "./harness";
import { TERMS_VERSION, PRIVACY_VERSION } from "../lib/legalDocs";

let db: TestDb;
before(async () => { db = await freshDb(); });
after(() => db.close());

test("mood check-in: create, upsert, history, clear", async () => {
  const t = account("mood@x.com");
  let r = await call("GET", "/mood/today", { token: t });
  assert.equal(r.status, 200);
  assert.equal(r.data.checkin, null);
  assert.ok(r.data.options.length > 5);

  r = await call("POST", "/mood/checkin", { token: t, body: { states: [] } });
  assert.equal(r.status, 400);
  assert.equal(r.data.detail, "Pick at least one feeling or describe how you feel.");

  r = await call("POST", "/mood/checkin", { token: t, body: { states: ["happy", "bogus"] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.checkin.states, ["happy"]);
  assert.equal(r.data.checkin.method, "none");
  assert.equal(r.data.unmatched_text, false);
  assert.ok("buddy_reaction" in r.data);
  assert.match(r.data.checkin.created_at, /\+00:00$/);
  const id = r.data.checkin.id;

  aiReplies.push('{"states": ["anxious", "nope"]}');
  r = await call("POST", "/mood/checkin", { token: t, body: { text: "zzz qqq" } });
  assert.equal(r.data.checkin.id, id); // same day = same row
  assert.deepEqual(r.data.checkin.interpreted, ["anxious"]);
  assert.equal(r.data.checkin.method, "ai");

  r = await call("GET", "/mood/history?days=7", { token: t });
  assert.equal(r.data.items.length, 1);
  assert.deepEqual(r.data.counts, Object.fromEntries(r.data.items[0].states.map((s: string) => [s, 1])));
  assert.equal((await call("GET", "/mood/history?days=0", { token: t })).status, 422);

  r = await call("POST", "/mood/checkin", { token: t, body: { states: Array(11).fill("happy") } });
  assert.equal(r.status, 422);

  r = await call("DELETE", "/mood/today", { token: t });
  assert.equal(r.data.deleted, true);
  assert.equal((await call("GET", "/mood/today", { token: t })).data.checkin, null);
});

test("legal docs and acceptance", async () => {
  let r = await call("GET", "/legal/versions");
  assert.deepEqual(r.data, { terms_version: TERMS_VERSION, privacy_version: PRIVACY_VERSION });
  r = await call("GET", "/legal/terms");
  assert.equal(r.status, 200);
  assert.ok(r.data.title);
  assert.equal((await call("GET", "/legal/nope")).status, 404);
  assert.equal((await call("GET", "/legal/constructor")).status, 404);

  const t = account("legal@x.com", { terms_version: "old", privacy_version: "old" });
  r = await call("GET", "/auth/me", { token: t });
  assert.equal(r.data.legal.update_required, true);
  r = await call("POST", "/me/legal/accept", { token: t });
  assert.equal(r.data.update_required, false);
  assert.match(r.data.accepted_at, /\+00:00$/);
  const [p] = await db.sql`select legal_acceptance_history h from profiles where email = 'legal@x.com'`;
  assert.equal(p.h.length, 2);
  assert.equal((await call("GET", "/auth/me", { token: t })).data.legal.update_required, false);
});
