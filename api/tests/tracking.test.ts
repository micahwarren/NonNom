import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, account, call, aiReplies, objects, type TestDb } from "./harness";
import { addDays, localToday } from "../lib/core";

let db: TestDb;
before(async () => { db = await freshDb(); });
after(() => db.close());

let n = 0;
async function newUser(meta: Record<string, unknown> = {}) {
  const token = account(`track${++n}_${Date.now()}@example.com`, meta);
  const me = await call("GET", "/auth/me", { token });
  assert.equal(me.status, 200);
  return { token, id: me.data.id as string };
}

test("water: log, list, undo with buddy reaction; validation and 404s", async () => {
  const { token } = await newUser();
  let r = await call("POST", "/water", { token, body: { amount_ml: 500 } });
  assert.equal(r.status, 201);
  assert.equal(r.data.amount_ml, 500);
  assert.match(r.data.logged_at, /\+00:00$/);
  assert.ok(Array.isArray(r.data.unlocked));
  assert.equal(r.data.buddy_reaction.kind, "water");
  assert.equal(r.data.buddy_reaction.direction, "improved");
  const id = r.data.id;
  r = await call("GET", "/water", { token });
  assert.deepEqual(r.data.map((w: any) => w.id), [id]);
  r = await call("POST", "/water", { token, body: { amount_ml: 10 } });
  assert.equal(r.status, 422);
  assert.deepEqual(r.data.detail[0].loc, ["body", "amount_ml"]);
  r = await call("DELETE", `/water/${id}`, { token });
  assert.equal(r.data.deleted, true);
  assert.equal(r.data.buddy_reaction.direction, "worsened");
  r = await call("DELETE", `/water/${id}`, { token });
  assert.deepEqual([r.status, r.data.detail], [404, "Not found"]);
  r = await call("DELETE", `/water/nope`, { token });
  assert.equal(r.status, 400);
  r = await call("GET", "/water");
  assert.equal(r.status, 401);
});

test("weight: back-dated log at local noon, profile weight updated; exercise", async () => {
  const { token, id } = await newUser();
  const tz = 300;
  const yesterday = addDays(localToday(tz), -1);
  let r = await call("POST", "/weight", { token, tz, body: { weight_kg: 80.456, logged_date: yesterday } });
  assert.equal(r.status, 201);
  assert.equal(r.data.weight_kg, 80.456);
  assert.equal(r.data.logged_at, `${yesterday}T17:00:00+00:00`);
  assert.equal(r.data.buddy_reaction.direction, "noted");
  const [p] = await db.sql`select profile, (select weight_kg from weight_logs where user_id = ${id}) w from profiles where id = ${id}`;
  assert.equal(p.profile.weight_kg, 80.46);
  assert.equal(p.w, 80.46);
  r = await call("POST", "/weight", { token, body: { weight_kg: 80, logged_date: "2026-13-01" } });
  assert.deepEqual([r.status, r.data.detail], [400, "Invalid date"]);
  r = await call("DELETE", `/weight/${"0".repeat(24)}`, { token });
  assert.equal(r.status, 404);

  r = await call("POST", "/exercise", { token, body: { activity: "Run", duration_min: 30, calories_burned: 300 } });
  assert.equal(r.status, 201);
  assert.deepEqual(Object.keys(r.data).slice(0, 4), ["id", "activity", "duration_min", "calories_burned"]);
  assert.equal(r.data.buddy_reaction.kind, "exercise");

  // Water and exercise can go on another day too (tomorrow here), at local noon.
  const tomorrow = addDays(localToday(tz), 1);
  r = await call("POST", "/exercise", { token, tz, body: { activity: "Walk", duration_min: 20, calories_burned: 80, logged_date: tomorrow } });
  assert.equal(r.status, 201);
  assert.equal(r.data.logged_at, `${tomorrow}T17:00:00+00:00`);
  r = await call("POST", "/water", { token, tz, body: { amount_ml: 250, logged_date: tomorrow } });
  assert.equal(r.status, 201);
  assert.equal(r.data.logged_at, `${tomorrow}T17:00:00+00:00`);
  r = await call("POST", "/water", { token, body: { amount_ml: 250, logged_date: "nope" } });
  assert.deepEqual([r.status, r.data.detail], [400, "Invalid date"]);
});

test("summaries, progress and weekly report", async () => {
  const { token, id } = await newUser();
  await db.sql`insert into food_logs (id, user_id, name, calories, protein_g, carbs_g, fat_g, meal, logged_at)
    values ('aaaaaaaaaaaaaaaaaaaaaaa1', ${id}, 'Toast', 300.7, 10.25, 40, 5, 'breakfast', now())`;
  await call("POST", "/water", { token, body: { amount_ml: 2000 } });
  await call("POST", "/water", { token, body: { amount_ml: 1000 } });
  let r = await call("GET", "/summary/today", { token });
  assert.equal(r.data.entries, 1);
  assert.equal(r.data.water_ml, 3000);
  for (const k of ["streak_days", "streak_freeze", "level", "leveled_today", "score_explanation"]) assert.ok(k in r.data, k);
  r = await call("GET", "/summary/history?days=3", { token });
  assert.equal(r.data.length, 3);
  r = await call("GET", "/summary/history?days=31", { token });
  assert.equal(r.status, 422);

  r = await call("GET", "/progress?range=30", { token });
  assert.equal(r.data.range_days, 30);
  assert.equal(r.data.series.length, 30);
  const today = r.data.series.at(-1);
  assert.equal(today.calories, 300); // int() per entry, like Python
  assert.equal(today.protein_g, 10.2); // round(10.25, 1) half-even on the binary value
  assert.equal(r.data.days_logged, 1);
  assert.equal(r.data.avg_water_ml, 3000);
  r = await call("GET", "/progress?range=12", { token });
  assert.equal(r.data.range_days, 7);

  r = await call("GET", "/reports/weekly", { token });
  assert.equal(r.data.this_week.days_logged, 1);
  assert.equal(r.data.headline, "Building momentum");
  assert.equal(r.data.insights[0], "You stayed close to your calorie goal on 0 of 1 logged days.");
  assert.ok(r.data.insights.includes("Water goal reached on 1 day."));
  r = await call("GET", "/reports/weekly?offset=13", { token });
  assert.equal(r.status, 422);
});

test("progress weight journey starts from the starting weight", async () => {
  const { token } = await newUser();
  await call("POST", "/me/onboarding", { token, body: { profile: { weight_kg: 90, height_cm: 180, age: 30, sex: "male", goal: "lose" } } });
  await call("POST", "/weight", { token, body: { weight_kg: 88 } });
  const r = await call("GET", "/progress", { token });
  assert.equal(r.data.weight_start_kg, 90);
  assert.equal(r.data.weight_end_kg, 88);
  assert.equal(r.data.weight_history.at(-1).weight_kg, 88);
});

const meal = (name: string, calories = 500) => ({
  name, description: "Tasty", reason: "Fits your protein", calories, protein_g: 30, carbs_g: 50, fat_g: 15, servings: 1,
  ingredients: [{ item: "chicken", amount: "6 oz" }, { item: "rice", amount: "1 cup" }, { item: "oil", amount: "1 tbsp" }],
  recipe: ["Cook", "Serve", "Eat"],
});

test("feed me: suggestions, one corrected retry, 502 on bad AI output, free limit", async () => {
  const { token } = await newUser();
  aiReplies.push(JSON.stringify({ suggestions: [meal("Bowl"), meal("Wrap"), meal("Salad")] }));
  let r = await call("POST", "/ai/feed-me", { token, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.suggestions.length, 3);
  assert.equal(r.data.data_source, "ai_estimate");
  assert.equal(r.data.remaining.calories, 2000);

  aiReplies.push(JSON.stringify({ suggestions: [{ name: "Bad" }] }), JSON.stringify({ suggestions: [meal("Fixed")] }));
  r = await call("POST", "/ai/feed-me", { token, body: { exclude: ["Bowl"] } });
  assert.equal(r.status, 200);
  assert.equal(r.data.suggestions[0].name, "Fixed");

  r = await call("POST", "/ai/feed-me", { token, body: {} }); // 2 free per day by default
  assert.equal(r.status, 402);

  const other = await newUser();
  aiReplies.push(JSON.stringify({ suggestions: [] }), JSON.stringify({ suggestions: [] }));
  r = await call("POST", "/ai/feed-me", { token: other.token, body: {} });
  assert.equal(r.status, 502);
  const usage = await db.sql`select status from ai_usage where user_id = ${other.id}`;
  assert.deepEqual(usage.map(u => u.status), ["error"]);
});

test("saved meals: save, list, log (streak + reaction), delete", async () => {
  const { token, id } = await newUser();
  let r = await call("POST", "/saved-meals", { token, body: { ...meal("Bowl"), ingredients: [{ item: "x".repeat(100), amount: 3 }] } });
  assert.equal(r.status, 201);
  assert.equal(r.data.ingredients[0].item.length, 80);
  assert.equal(r.data.ingredients[0].amount, "3");
  assert.match(r.data.created_at, /\+00:00$/);
  const mid = r.data.id;
  r = await call("GET", "/saved-meals", { token });
  assert.equal(r.data.items.length, 1);
  r = await call("POST", `/saved-meals/${mid}/log`, { token, body: { meal: "lunch" } });
  assert.equal(r.status, 201);
  assert.equal(r.data.entry.meal, "lunch");
  assert.equal(r.data.entry.source, "saved");
  assert.equal(r.data.entry.calories, 500);
  assert.equal(r.data.buddy_reaction.kind, "food");
  assert.ok(r.data.unlocked.some((a: any) => a.id === "first_meal"));
  const [p] = await db.sql`select streak_days, (select times_logged from saved_meals where id = ${mid}) t from profiles where id = ${id}`;
  assert.deepEqual([p.streak_days, p.t], [1, 1]);
  r = await call("POST", `/saved-meals/${mid}/log`, { token, body: { meal: "brunch" } });
  assert.equal(r.status, 422);
  r = await call("DELETE", `/saved-meals/${mid}`, { token });
  assert.equal(r.data.deleted, true);
  r = await call("DELETE", `/saved-meals/${mid}`, { token });
  assert.deepEqual([r.status, r.data.detail], [404, "Saved meal not found"]);
  r = await call("POST", `/saved-meals/${mid}/log`, { token, body: {} });
  assert.equal(r.status, 404);
});

test("cosmetics, equip and achievements", async () => {
  const { token, id } = await newUser();
  let r = await call("GET", "/buddy/cosmetics", { token });
  assert.equal(r.data.items[0].category, "accessory");
  assert.equal(r.data.equipped.shape, "shape_round");
  r = await call("POST", "/buddy/equip", { token, body: { category: "shape", cosmetic_id: "shape_bean" } });
  assert.equal(r.data.equipped.shape, "shape_bean");
  r = await call("POST", "/buddy/equip", { token, body: { category: "shape", cosmetic_id: "shape_cloud" } });
  assert.deepEqual([r.status, r.data.detail], [402, "This item is part of NomNom Premium"]);
  r = await call("POST", "/buddy/equip", { token, body: { category: "hat", cosmetic_id: "shape_bean" } });
  assert.equal(r.status, 404);
  r = await call("POST", "/buddy/equip", { token, body: { category: "wings", cosmetic_id: "shape_bean" } });
  assert.equal(r.status, 422);

  await db.sql`insert into food_logs (id, user_id, name, calories, logged_at) values ('bbbbbbbbbbbbbbbbbbbbbbb1', ${id}, 'Apple', 95, now())`;
  r = await call("GET", "/achievements", { token });
  const first = r.data.achievements.find((a: any) => a.id === "first_meal");
  assert.equal(first.unlocked, true);
  assert.match(first.unlocked_at, /\+00:00$/);
  assert.equal(r.data.unlocked_count, 1);
  assert.equal(r.data.total, r.data.achievements.length);
});

test("analytics events drop sensitive props", async () => {
  const { token, id } = await newUser();
  const r = await call("POST", "/analytics/events", { token, body: { events: [{ name: "open", props: { weight: 80, screen: "home" }, ts: 123 }, { props: {} }] } });
  assert.deepEqual([r.status, r.data], [202, { accepted: 1 }]);
  const [e] = await db.sql`select name, props, client_ts from analytics_events where user_id = ${id}`;
  assert.deepEqual([e.name, e.props, e.client_ts], ["open", { screen: "home" }, "123"]);
  const tooMany = await call("POST", "/analytics/events", { token, body: { events: Array.from({ length: 51 }, () => ({ name: "x" })) } });
  assert.equal(tooMany.status, 422);
});

test("files: owner only, via ?token=", async () => {
  const a = await newUser();
  const b = await newUser();
  const path = `nomnom/uploads/${a.id}/photo.jpg`;
  objects.set(path, { data: new Uint8Array([1, 2, 3]), contentType: "image/jpeg" });
  const { dispatch } = await import("../lib/router");
  let res = await dispatch(new Request(`http://t/api/files/${path}?token=${encodeURIComponent(a.token)}`));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.match(res.headers.get("cache-control") ?? "", /private/);
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [1, 2, 3]);
  res = await dispatch(new Request(`http://t/api/files/${path}?token=${encodeURIComponent(b.token)}`));
  assert.equal(res.status, 404);
  res = await dispatch(new Request(`http://t/api/files/nomnom/uploads/${a.id}/missing.jpg?token=${encodeURIComponent(a.token)}`));
  assert.deepEqual([res.status, (await res.json()).detail], [404, "Image not found"]);
  res = await dispatch(new Request(`http://t/api/files/${path}`));
  assert.equal(res.status, 401);
});

test("dev advance-day is off unless ENABLE_DEV_TOOLS=true", async () => {
  const { token, id } = await newUser();
  let r = await call("POST", "/dev/advance-day", { token });
  assert.equal(r.status, 404);
  process.env.ENABLE_DEV_TOOLS = "true";
  try {
    await call("POST", "/water", { token, body: { amount_ml: 250 } });
    await db.sql`update profiles set last_logged_day = ${localToday(0)} where id = ${id}`;
    r = await call("POST", "/dev/advance-day", { token });
    assert.equal(r.data.ok, true);
    assert.equal(r.data.last_logged_day, addDays(localToday(0), -1));
    const w = await call("GET", "/water", { token });
    assert.equal(w.data.length, 0);
  } finally {
    delete process.env.ENABLE_DEV_TOOLS;
  }
});
