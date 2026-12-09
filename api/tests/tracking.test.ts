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
  assert.equal(r.data.buddy_reaction.direction, "noted"); // the Oct pace model never scolds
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
  assert.deepEqual([r.status, r.data.detail], [400, "Invalid date; use YYYY-MM-DD"]);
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
  assert.deepEqual([r.status, r.data.detail], [400, "Invalid date; use YYYY-MM-DD"]);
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

  // Consistency is judged against the goal that applied that day, within ±300 kcal.
  r = await call("GET", "/progress", { token });
  assert.deepEqual([r.data.days_in_range, r.data.days_with_known_goal, r.data.consistency_tolerance_kcal, r.data.exercise_adds_calories],
    [0, 1, 300, false]);
  assert.equal(r.data.consistency_note, "Consistent days are days you finish within 300 calories of your goal.");
  // The weekly report was removed (Oct backend).
  r = await call("GET", "/reports/weekly", { token });
  assert.equal(r.status, 404);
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
  assert.equal(r.data.equipped.effect, "effect_none");
  assert.deepEqual(r.data.categories, ["shape", "skin", "hat", "glasses", "accessory", "outfit", "shoes", "background", "effect"]);
  // Achievement rewards carry their requirement and live progress; the 100-day ones are legendary.
  const headband = r.data.items.find((c: any) => c.id === "acc_headband");
  assert.deepEqual([headband.unlock_type, headband.achievement.id, headband.achievement.requirement, headband.achievement.progress.threshold],
    ["achievement", "streak_7", "Logged 7 days in a row", 7]);
  assert.equal(r.data.items.find((c: any) => c.id === "outfit_superhero").legendary, true);
  assert.equal(r.data.items.find((c: any) => c.id === "shape_round").achievement, null);
  r = await call("POST", "/buddy/equip", { token, body: { category: "skin", cosmetic_id: "skin_peach" } });
  assert.equal(r.data.equipped.skin, "skin_peach");
  r = await call("POST", "/buddy/equip", { token, body: { category: "shape", cosmetic_id: "shape_bean" } }); // Premium since Oct
  assert.deepEqual([r.status, r.data.detail], [402, "This item is part of NomNom Premium"]);
  r = await call("POST", "/buddy/equip", { token, body: { category: "effect", cosmetic_id: "effect_fire" } });
  assert.equal(r.status, 402);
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
  assert.deepEqual(Object.keys(first), ["id", "name", "description", "icon", "group", "unlocked", "unlocked_at", "reward_name", "progress"]);
  assert.deepEqual(first.progress, { value: 1, threshold: 1, pct: 1 });
});

test("analytics events drop sensitive props", async () => {
  const { token, id } = await newUser();
  const bad = await call("POST", "/analytics/events", { token, body: { events: [{ name: "open" }, { props: {} }] } });
  assert.deepEqual([bad.status, bad.data.detail[0].msg], [422, "Value error, event name must be 1-64 characters"]);
  const big = await call("POST", "/analytics/events", { token, body: { events: [{ name: "open", props: { s: "x".repeat(2100) } }] } });
  assert.deepEqual([big.status, big.data.detail[0].msg], [422, "Value error, event payload too large"]);
  const r = await call("POST", "/analytics/events", { token, body: { events: [{ name: "open", props: { weight: 80, screen: "home" }, ts: 123 }] } });
  assert.deepEqual([r.status, r.data], [202, { accepted: 1 }]);
  const [e] = await db.sql`select name, props, client_ts from analytics_events where user_id = ${id}`;
  assert.deepEqual([e.name, e.props, e.client_ts], ["open", { screen: "home" }, "123"]);
  const tooMany = await call("POST", "/analytics/events", { token, body: { events: Array.from({ length: 51 }, () => ({ name: "x" })) } });
  assert.equal(tooMany.status, 422);
});

test("files: owner only, via ?token=", async () => {
  const a = await newUser();
  const b = await newUser();
  const path = `nomnom/uploads/${a.id}/11111111-2222-3333-4444-555555555555.jpg`;
  objects.set(path, { data: new Uint8Array([1, 2, 3]), contentType: "image/jpeg" });
  const { dispatch } = await import("../lib/router");
  let res = await dispatch(new Request(`http://t/api/files/${path}?token=${encodeURIComponent(a.token)}`));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.match(res.headers.get("cache-control") ?? "", /private/);
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [1, 2, 3]);
  res = await dispatch(new Request(`http://t/api/files/${path}?token=${encodeURIComponent(b.token)}`));
  assert.equal(res.status, 404);
  res = await dispatch(new Request(`http://t/api/files/nomnom/uploads/${a.id}/99999999-2222-3333-4444-555555555555.jpg?token=${encodeURIComponent(a.token)}`));
  assert.deepEqual([res.status, (await res.json()).detail], [404, "Image not found"]);
  res = await dispatch(new Request(`http://t/api/files/${path}`));
  assert.equal(res.status, 401);
  // Path tricks that would reach another object in the bucket are refused.
  for (const trick of [`nomnom/uploads/${b.id}/x.jpg%3F%2Fuploads%2F${a.id}%2F`, `nomnom/uploads/${a.id}/x%2F..%2F..%2F${b.id}%2F${"0".repeat(8)}.jpg`]) {
    res = await dispatch(new Request(`http://t/api/files/${trick}?token=${encodeURIComponent(a.token)}`));
    assert.equal(res.status, 404);
  }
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

test("water/remove: newest first, shrinks the last entry, any day up to tomorrow, no reaction", async () => {
  const { token, id } = await newUser();
  for (const ml of [250, 500, 300]) await call("POST", "/water", { token, body: { amount_ml: ml } });
  let r = await call("POST", "/water/remove", { token, body: { amount_ml: 400 } });
  assert.deepEqual([r.status, r.data], [200, { removed_ml: 400, water_ml: 650 }]);
  assert.ok(!("buddy_reaction" in r.data));
  const left = (await db.sql`select amount_ml from water_logs where user_id = ${id} order by logged_at, id`).map(x => x.amount_ml);
  assert.deepEqual(left, [250, 400]);
  r = await call("POST", "/water/remove", { token, body: { amount_ml: 2000 } });
  assert.deepEqual(r.data, { removed_ml: 650, water_ml: 0 });
  // A past day, picked in the app.
  const yesterday = addDays(localToday(0), -1);
  await call("POST", "/water", { token, body: { amount_ml: 500, logged_date: yesterday } });
  r = await call("POST", "/water/remove", { token, body: { amount_ml: 250, logged_date: yesterday } });
  assert.deepEqual(r.data, { removed_ml: 250, water_ml: 250 });
  r = await call("POST", "/water/remove", { token, body: { amount_ml: 250, logged_date: addDays(localToday(0), 2) } });
  assert.equal(r.status, 400);
  r = await call("POST", "/water/remove", { token, body: { amount_ml: 10 } });
  assert.equal(r.status, 422);
});

test("weight and water accept tomorrow, refuse the day after", async () => {
  const { token } = await newUser();
  const tomorrow = addDays(localToday(0), 1);
  let r = await call("POST", "/weight", { token, body: { weight_kg: 80, logged_date: tomorrow } });
  assert.deepEqual([r.status, r.data.logged_at], [201, `${tomorrow}T12:00:00+00:00`]);
  r = await call("POST", "/weight", { token, body: { weight_kg: 80, logged_date: addDays(tomorrow, 1) } });
  assert.equal(r.status, 400);
  r = await call("POST", "/water", { token, body: { amount_ml: 250, logged_date: addDays(tomorrow, 1) } });
  assert.equal(r.status, 400);
});

test("exercise: catalog, MET estimate, AI parse, log/list/edit/delete", async () => {
  const { token } = await newUser();
  let r = await call("GET", "/exercise/catalog", { token });
  const walking = r.data.activities.find((a: any) => a.key === "walking");
  assert.deepEqual([walking.name, walking.default], ["Walking", "moderate"]);
  // No weight on file: no personal estimate, ever.
  r = await call("POST", "/exercise/estimate", { token, body: { activity_key: "running", intensity: "hard", duration_min: 30 } });
  assert.deepEqual([r.data.intensity, r.data.needs_weight, r.data.calories_burned], ["vigorous", true, null]);
  await call("POST", "/weight", { token, body: { weight_kg: 70 } });
  r = await call("POST", "/exercise/estimate", { token, body: { activity_key: "running", intensity: "hard", duration_min: 30 } });
  assert.deepEqual([r.data.met, r.data.weight_kg, r.data.calories_burned, r.data.intensity_display], [11.8, 70, 413, "very intense"]);
  r = await call("POST", "/exercise/estimate", { token, body: { activity_key: "running", duration_min: 0 } });
  assert.equal(r.status, 422);

  // AI only maps the words; calories come from MET × kg × hours. Distance + time set the pace.
  aiReplies.push('{"activity_key": "running", "intensity": null, "duration_min": 30, "distance_km": 5, "details": "5k"}');
  r = await call("POST", "/exercise/parse", { token, body: { text: "ran a 5k in 30 minutes" } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.activity, r.data.activity_key, r.data.intensity, r.data.duration_min, r.data.needs_duration, r.data.calories_burned],
    ["Running", "running", "moderate", 30, false, 343]);
  assert.deepEqual(r.data.assumptions, ["Pace from your distance and time → ~6 mph / 10 min per mile."]);
  aiReplies.push('{"activity_key": "underwater_hockey", "duration_min": null}');
  r = await call("POST", "/exercise/parse", { token, body: { text: "underwater hockey" } });
  assert.deepEqual([r.data.activity_key, r.data.needs_duration, r.data.calories_burned], ["other", true, null]);
  assert.ok(r.data.assumptions.includes("Activity not in our table — using a general effort value."));
  aiReplies.push("garbage", "garbage");
  r = await call("POST", "/exercise/parse", { token, body: { text: "ran far" } });
  assert.deepEqual([r.status, r.data.detail], [503, "Couldn't understand that workout. Try 'walked 45 minutes' or pick an activity manually."]);
  const usage = await call("GET", "/me/usage", { token });
  assert.deepEqual(usage.data.exercise_parse, { used: 2, limit: 3 }); // the failure didn't count
  assert.equal((await call("POST", "/exercise/parse", { token, body: { text: "ran far" } })).status, 200);
  assert.equal((await call("POST", "/exercise/parse", { token, body: { text: "ran far" } })).status, 402); // 3 free a day

  r = await call("POST", "/exercise", { token, body: { activity: "Running", duration_min: 30, calories_burned: 343, activity_key: "running", intensity: "moderate", met: 9.8, source: "ai", details: "5k" } });
  assert.equal(r.status, 201);
  assert.deepEqual([r.data.intensity_display, r.data.source, r.data.user_corrected], ["moderate", "ai", false]);
  assert.ok(Array.isArray(r.data.unlocked) && r.data.buddy_reaction);
  const exId = r.data.id;
  r = await call("POST", "/exercise", { token, body: { activity: "Yoga", duration_min: 20 } }); // no estimate yet
  assert.deepEqual([r.status, r.data.calories_burned], [201, null]);
  r = await call("POST", "/exercise", { token, body: { activity: "Yoga", duration_min: 20, logged_date: addDays(localToday(0), 2) } });
  assert.equal(r.status, 400);
  r = await call("GET", "/exercise", { token });
  assert.deepEqual([r.data.items.length, r.data.total_burned], [2, 343]);

  // Duration change re-derives calories from MET; typed calories are the person's correction.
  r = await call("PATCH", `/exercise/${exId}`, { token, body: { duration_min: 60 } });
  assert.deepEqual([r.data.duration_min, r.data.calories_burned, r.data.user_corrected], [60, 686, false]);
  r = await call("PATCH", `/exercise/${exId}`, { token, body: { intensity: "brisk" } });
  assert.deepEqual([r.data.intensity, r.data.calories_burned], ["brisk", 770]);
  r = await call("PATCH", `/exercise/${exId}`, { token, body: { calories_burned: 500 } });
  assert.deepEqual([r.data.calories_burned, r.data.user_corrected], [500, true]);
  r = await call("DELETE", `/exercise/${exId}`, { token });
  assert.equal(r.data.deleted, true);
  assert.equal((await call("DELETE", `/exercise/${exId}`, { token })).status, 404);
});
