import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, account, call, aiReplies, objects, type TestDb } from "./harness";

let db: TestDb;
const realFetch = globalThis.fetch;
const fetched: string[] = [];
let fakeResponses: (url: URL) => { status: number; body: unknown } = () => ({ status: 500, body: {} });

before(async () => {
  db = await freshDb();
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    fetched.push(url.toString());
    const r = fakeResponses(url);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});
after(async () => { globalThis.fetch = realFetch; await db.close(); });

const food = (over: Record<string, unknown> = {}) => ({ name: "Toast", calories: 120.4, protein_g: 4.26, carbs_g: 20, fat_g: 2, meal: "breakfast", ...over });

test("log, list by day, edit with quantity scaling, duplicate, delete", async () => {
  const t = account("food1@x.com");
  const r = await call("POST", "/food", { token: t, body: food() });
  assert.equal(r.status, 201);
  assert.equal(r.data.name, "Toast");
  assert.equal(r.data.calories, 120);
  assert.equal(r.data.protein_g, 4.3);
  assert.equal(r.data.serving_label, "1 serving");
  assert.match(r.data.logged_at, /\+00:00$/);
  assert.ok(Array.isArray(r.data.unlocked));
  assert.equal(r.data.buddy_reaction.kind, "food");
  assert.equal(r.data.buddy_reaction.direction, "improved");
  const id = r.data.id;

  const day = await call("GET", "/food", { token: t });
  assert.equal(day.data.count, 1);
  assert.equal(day.data.meals.breakfast.length, 1);
  assert.deepEqual(Object.keys(day.data.meals), ["breakfast", "lunch", "dinner", "snacks"]);
  assert.deepEqual(day.data.totals, { calories: 120, protein_g: 4.3, carbs_g: 20, fat_g: 2 });

  const e = await call("PATCH", `/food/${id}`, { token: t, body: { quantity: 2 } });
  assert.equal(e.status, 200);
  assert.equal(e.data.calories, 241);
  assert.equal(e.data.protein_g, 8.5);
  assert.equal(e.data.quantity, 2);

  const dup = await call("POST", `/food/${id}/duplicate?meal=lunch`, { token: t });
  assert.equal(dup.status, 201);
  assert.equal(dup.data.meal, "lunch");
  assert.notEqual(dup.data.id, id);
  assert.equal((await call("POST", `/food/${id}/duplicate?meal=brunch`, { token: t })).status, 422);

  const recent = await call("GET", "/food/recent", { token: t });
  assert.equal(recent.data.length, 1);

  const d = await call("DELETE", `/food/${id}`, { token: t });
  assert.equal(d.data.deleted, true);
  assert.ok(d.data.buddy_reaction);
  assert.equal((await call("DELETE", `/food/${id}`, { token: t })).status, 404);
  assert.deepEqual((await call("DELETE", "/food/nope", { token: t })).data, { detail: "Invalid log id" });

  // Another user can't touch it.
  const other = account("food1b@x.com");
  assert.equal((await call("PATCH", `/food/${dup.data.id}`, { token: other, body: { name: "x" } })).status, 404);
});

test("validation and past-day logging", async () => {
  const t = account("food2@x.com");
  let r = await call("POST", "/food", { token: t, body: food({ calories: -1 }) });
  assert.equal(r.status, 422);
  assert.deepEqual(r.data.detail[0].loc, ["body", "calories"]);
  r = await call("POST", "/food", { token: t, body: food({ logged_date: "2026-02-30" }) });
  assert.deepEqual([r.status, r.data.detail], [400, "Invalid date; use YYYY-MM-DD"]);
  r = await call("POST", "/food", { token: t, body: food({ logged_date: "2026-01-05" }), tz: 300 });
  assert.equal(r.data.logged_at, "2026-01-05T17:00:00+00:00"); // local noon (UTC-5)
  r = await call("POST", "/food", { token: t, body: food({ logged_date: "2026-01-05" }), tz: -600 });
  assert.equal(r.data.logged_at, "2026-01-05T02:00:00+00:00"); // local noon (UTC+10), same local day
  const day = await call("GET", "/food?date=2026-01-05", { token: t, tz: -600 });
  assert.equal(day.data.count, 1);
  assert.equal((await call("GET", "/food?date=bad", { token: t })).status, 400);
  r = await call("POST", "/food/batch", { token: t, body: { items: [food(), food({ name: "" })] } });
  assert.equal(r.status, 422);
  assert.deepEqual(r.data.detail[0].loc, ["body", "items", 1, "name"]);
  r = await call("POST", "/food/batch", { token: t, body: { items: [] } });
  assert.equal(r.status, 422);
});

test("photo scan: analyze, log with the scan, refund rules", async () => {
  const t = account("food3@x.com");
  aiReplies.push('Sure! {"items": [{"name": "Rice", "serving_label": "1 cup", "calories": "205.9", "protein_g": 4.25, "carbs_g": 45, "fat_g": -1}, {"oops": 1}], "confidence": "high"}');
  const img = "data:image/jpeg;base64," + Buffer.from("fake-jpeg").toString("base64");
  const a = await call("POST", "/food/photo/analyze", { token: t, body: { image_base64: img } });
  assert.equal(a.status, 200);
  assert.equal(a.data.confidence, "high");
  assert.deepEqual(a.data.items, [{ name: "Rice", serving_label: "1 cup", calories: 205, protein_g: 4.2, carbs_g: 45, fat_g: 0, quantity: 1, data_source: "ai_estimate" }]);
  assert.match(a.data.image_path, /^nomnom\/uploads\/[0-9a-f]{24}\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(Buffer.from(objects.get(a.data.image_path)!.data).toString(), "fake-jpeg");

  const batch = await call("POST", "/food/batch", { token: t, body: { items: [{ ...a.data.items[0], source: "photo", data_source: "ai_estimate" }], image_path: a.data.image_path, scan_id: a.data.scan_id, meal: "dinner" } });
  assert.equal(batch.status, 201);
  assert.equal(batch.data.items[0].meal, "dinner");
  assert.equal(batch.data.items[0].image_path, a.data.image_path);
  // Someone else's photo path is refused.
  const stolen = a.data.image_path.replace(/uploads\/[0-9a-f]{24}\//, "uploads/65a1b2c3d4e5f60718293a4b/");
  const bad = await call("POST", "/food", { token: t, body: { name: "x", calories: 1, image_path: stolen } });
  assert.deepEqual([bad.status, bad.data.detail], [400, "Invalid image"]);
  const [row] = await db.sql`select scan_id from food_logs where id = ${batch.data.items[0].id}`;
  assert.equal(row.scan_id, a.data.scan_id);

  // A logged scan can't be refunded.
  const dis = await call("POST", `/food/photo/${a.data.scan_id}/discard`, { token: t });
  assert.equal(dis.status, 409);

  // An unused scan is refunded once.
  aiReplies.push('{"items": []}');
  const b = await call("POST", "/food/photo/analyze", { token: t, body: { image_base64: Buffer.from("x2").toString("base64") } });
  let d = await call("POST", `/food/photo/${b.data.scan_id}/discard`, { token: t });
  assert.deepEqual(d.data, { scan_id: b.data.scan_id, refunded: true, already_refunded: false, usage: { used: 1, limit: 3 } });
  d = await call("POST", `/food/photo/${b.data.scan_id}/discard`, { token: t });
  assert.equal(d.data.already_refunded, true);

  assert.deepEqual((await call("POST", "/food/photo/analyze", { token: t, body: { image_base64: "abc" } })).data, { detail: "Invalid image data" });
});

test("scan-and-discard can't be looped for free scans", async () => {
  const t = account("food3loop@x.com");
  const img = "data:image/jpeg;base64," + Buffer.from("fake-jpeg").toString("base64");
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) {
    aiReplies.push('{"items": [{"name": "Rice", "calories": 200}]}');
    const a = await call("POST", "/food/photo/analyze", { token: t, body: { image_base64: img } });
    statuses.push(a.status);
    if (a.status === 200) await call("POST", `/food/photo/${a.data.scan_id}/discard`, { token: t });
  }
  // The first discard of the day is free; after that discards count, so the 3 free scans run out.
  assert.deepEqual(statuses, [200, 200, 200, 200, 402, 402]);
  aiReplies.length = 0;
});

test("free AI limit and AI failure", async () => {
  const t = account("food4@x.com");
  for (let i = 0; i < 3; i++) {
    aiReplies.push('{"items": [{"name": "Egg", "calories": 70}]}');
    const r = await call("POST", "/food/describe", { token: t, body: { text: "two eggs" } });
    assert.equal(r.status, 200);
    assert.equal(r.data.items[0].serving_label, "1 serving");
  }
  const r = await call("POST", "/food/describe", { token: t, body: { text: "two eggs" } });
  assert.equal(r.status, 402);
  const t2 = account("food4b@x.com");
  // One unusable reply is retried automatically...
  aiReplies.push("no json here", '{"items": [{"name": "Egg", "serving_label": "2 eggs", "protein_g": 12, "carbs_g": 1, "fat_g": 10}]}');
  const ok = await call("POST", "/food/describe", { token: t2, body: { text: "two eggs" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.items[0].calories, 142); // filled in from the macros when the model leaves calories out
  // ...two in a row is a real failure.
  aiReplies.push("no json here", "still no json");
  const f = await call("POST", "/food/describe", { token: t2, body: { text: "two eggs" } });
  assert.equal(f.status, 503);
  assert.equal(f.data.detail, "Nom couldn't understand that. Try rephrasing or add items manually.");
  const [{ n }] = await db.sql`select count(*)::int n from ai_usage a join profiles p on p.id = a.user_id where p.email = 'food4b@x.com' and a.status = 'error'`;
  assert.equal(n, 1);

  // Five requests at once still only get the three free ones.
  const t3 = account("food4c@x.com");
  await call("GET", "/auth/me", { token: t3 });
  for (let i = 0; i < 5; i++) aiReplies.push('{"items": [{"name": "Egg", "calories": 70}]}');
  const burst = await Promise.all(Array.from({ length: 5 }, () => call("POST", "/food/describe", { token: t3, body: { text: "two eggs" } })));
  assert.deepEqual(burst.map(x => x.status).sort(), [200, 200, 200, 402, 402]);
  aiReplies.length = 0;
});

test("search: USDA + Open Food Facts, normalized and cached", async () => {
  const t = account("food5@x.com");
  fakeResponses = url => {
    if (url.hostname === "api.nal.usda.gov") return { status: 200, body: { foods: [
      { fdcId: 1, description: "PEANUT BUTTER, SMOOTH", brandOwner: "Jif, Inc", servingSize: 32, servingSizeUnit: "g", householdServingFullText: "2 Tbsp",
        foodNutrients: [{ nutrientId: 1008, value: 588 }, { nutrientId: 1003, value: 22.5 }, { nutrientId: 1093, value: 426 }] },
      { fdcId: 2, description: "apple, raw", foodNutrients: [{ nutrientId: 1008, value: 52 }] },
    ] } };
    if (url.hostname === "search.openfoodfacts.org") return { status: 500, body: {} };
    if (url.pathname === "/cgi/search.pl") return { status: 200, body: { products: [
      { code: "123456", product_name: "Crunchy PB", brands: "Brand A,Brand B", serving_quantity: 30, nutriments: { "energy-kcal_100g": 600, sodium_100g: 0.4 } },
      { code: "999", product_name: "Water", nutriments: { "energy-kcal_100g": 0 } },
    ] } };
    return { status: 404, body: {} };
  };
  aiReplies.push(JSON.stringify({ items: [
    { name: "Peanut Butter Cup", brand: "Reese's", serving_label: "2 cups", serving_g: 42, calories: 210, protein_g: 5, carbs_g: 24, fat_g: 13, sodium_mg: 150 },
    { name: "Nothing", calories: 0 },
  ] }));
  const r = await call("GET", "/food/search?q=%20Peanut%20", { token: t });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.providers, ["nom_ai", "usda", "openfoodfacts"]);
  assert.equal(r.data.cached, false);
  assert.equal(r.data.usda_enabled, false);
  // Ranked by match: AI restaurant/brand item first, foods without the word last, zero-calorie items dropped.
  assert.deepEqual(r.data.results.slice(0, 2).map((x: any) => x.name), ["Peanut Butter Cup", "Peanut Butter, Smooth"]);
  assert.deepEqual(r.data.results.slice(2).map((x: any) => x.name).sort(), ["Apple, Raw", "Crunchy PB"]);
  const ai = r.data.results[0];
  assert.deepEqual([ai.provider, ai.brand, ai.data_source, ai.serving_label, ai.per_serving.calories, ai.per_serving.fat_g], ["nom_ai", "Reese's", "ai_estimate", "2 cups", 210, 13]);
  const pb = r.data.results[1];
  assert.equal(pb.brand, "Jif");
  assert.equal(pb.serving_label, "2 Tbsp (32 g)"); // label servings always show their weight
  assert.deepEqual(pb.portions, [{ label: "2 Tbsp (32 g)", grams: 32 }]);
  assert.deepEqual(pb.per_serving, { calories: 188, protein_g: 7.2, carbs_g: 0, fat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 136.3 });
  assert.equal(r.data.results.find((x: any) => x.name === "Apple, Raw").serving_label, "100 g");
  const off = r.data.results.find((x: any) => x.name === "Crunchy PB");
  assert.deepEqual([off.provider, off.brand, off.serving_label, off.per_100g.sodium_mg, off.per_serving.calories, off.barcode], ["openfoodfacts", "Brand A", "30 g", 400, 180, "123456"]);
  assert.ok(fetched.some(u => u.includes("dataType=Foundation&dataType=SR+Legacy&dataType=Branded")));

  const n = fetched.length;
  const again = await call("GET", "/food/search?q=peanut", { token: t });
  assert.equal(again.data.cached, true);
  assert.equal(again.data.results.length, 4);
  assert.equal(fetched.length, n);

  assert.equal((await call("GET", "/food/search?q=a", { token: t })).status, 422);
  fakeResponses = () => ({ status: 500, body: {} });
  const down = await call("GET", "/food/search?q=zzz", { token: t });
  assert.deepEqual([down.status, down.data.detail], [503, "Food database is unreachable right now. Try again or enter manually."]);
});

test("barcode lookup with negative caching", async () => {
  const t = account("food6@x.com");
  fakeResponses = url => {
    if (url.pathname.endsWith("/0123456789")) return { status: 200, body: { status: 1, product: { code: "0123456789", product_name: "Oat Bar", serving_size: "1 bar (40 g)", serving_quantity: 40, nutriments: { "energy-kcal_100g": 400, proteins_100g: 10 } } } };
    return { status: 404, body: {} };
  };
  const r = await call("GET", "/food/barcode/0123-456789", { token: t });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.product.name, r.data.product.serving_label, r.data.product.per_serving.calories, r.data.cached], ["Oat Bar", "1 bar (40 g)", 160, false]);
  assert.equal((await call("GET", "/food/barcode/0123456789", { token: t })).data.cached, true);
  assert.equal((await call("GET", "/food/barcode/12", { token: t })).status, 400);
  // Well-formed but impossible codes are refused without a lookup.
  let before = fetched.length;
  const z = await call("GET", "/food/barcode/000000000000", { token: t });
  assert.deepEqual([z.status, z.data.detail, fetched.length], [404, "We couldn't find this product.", before]);
  const n1 = await call("GET", "/food/barcode/123123", { token: t });
  assert.deepEqual([n1.status, n1.data.detail], [404, "We couldn't find this product."]);
  before = fetched.length;
  assert.equal((await call("GET", "/food/barcode/123123", { token: t })).status, 404);
  assert.equal(fetched.length, before); // served from the cache
  fakeResponses = () => ({ status: 500, body: {} });
  assert.equal((await call("GET", "/food/barcode/223344", { token: t })).status, 503);
});

test("logging up to tomorrow is allowed; further ahead is refused", async () => {
  const t = account("food7@x.com");
  const { addDays, localToday } = await import("../lib/core");
  const today = localToday(0);
  let r = await call("POST", "/food", { token: t, body: food({ logged_date: addDays(today, 1) }) });
  assert.equal(r.status, 201);
  assert.equal(r.data.logged_at, `${addDays(today, 1)}T12:00:00+00:00`);
  r = await call("POST", "/food", { token: t, body: food({ logged_date: addDays(today, 2) }) });
  assert.deepEqual([r.status, r.data.detail], [400, "You can log up to tomorrow, not further ahead."]);
  r = await call("POST", "/food/batch", { token: t, body: { items: [food()], logged_date: addDays(today, 2) } });
  assert.equal(r.status, 400);
  r = await call("POST", "/food/batch", { token: t, body: { items: [food()], logged_date: addDays(today, -40) } });
  assert.equal(r.data.items[0].logged_at, `${addDays(today, -40)}T12:00:00+00:00`);
});

test("grouped AI meal: one entry with ingredients, editable; macro edits mark the entry as corrected", async () => {
  const t = account("food8@x.com");
  const { addDays, localToday } = await import("../lib/core");
  const day = addDays(localToday(0), -1);
  const items = [
    { name: "Egg", serving_label: "1 large", calories: 140, protein_g: 12.5, carbs_g: 1, fat_g: 10, quantity: 2, source: "describe", data_source: "ai_estimate" },
    { name: "Toast", calories: 80, protein_g: 3, carbs_g: 15, fat_g: 1, source: "describe", data_source: "ai_estimate" },
  ];
  let r = await call("POST", "/food/batch", { token: t, body: { items, group: true, title: "Eggs on toast", meal: "breakfast", logged_date: day } });
  assert.equal(r.status, 201);
  assert.equal(r.data.items.length, 1);
  const e = r.data.items[0];
  assert.deepEqual([e.name, e.serving_label, e.calories, e.protein_g, e.carbs_g, e.fat_g, e.meal, e.data_source, e.user_corrected, e.logged_at],
    ["Eggs on toast", "2 ingredients", 220, 15.4, 16, 11, "breakfast", "ai_estimate", false, `${day}T12:00:00+00:00`]);
  // Ingredients are stored per serving (batch items arrive already multiplied by quantity).
  assert.deepEqual(e.ingredients[0], { name: "Egg", serving_label: "1 large", quantity: 2, calories: 70, protein_g: 6.2, carbs_g: 0.5, fat_g: 5 });
  assert.ok(Array.isArray(r.data.unlocked) && r.data.buddy_reaction);
  // No title: named after its foods.
  r = await call("POST", "/food/batch", { token: t, body: { items: [items[1], { ...items[1], name: "Jam" }, { ...items[1], name: "Tea" }], group: true } });
  assert.equal(r.data.items[0].name, "Toast, Jam & Tea");

  const got = await call("GET", `/food/${e.id}`, { token: t });
  assert.deepEqual(got.data, { ...e, logged_at: got.data.logged_at });
  assert.equal((await call("GET", `/food/${e.id}`, { token: account("food8b@x.com") })).status, 404);

  // Editing the ingredient list recomputes the totals; explicit macros are ignored.
  r = await call("PATCH", `/food/${e.id}`, { token: t, body: { calories: 5, ingredients: [{ name: "Egg", calories: 70, protein_g: 6, carbs_g: 0.5, fat_g: 5, quantity: 3 }] } });
  assert.deepEqual([r.data.calories, r.data.protein_g, r.data.serving_label, r.data.user_corrected, r.data.ingredients.length], [210, 18, "1 ingredient", true, 1]);
  r = await call("PATCH", `/food/${e.id}`, { token: t, body: { ingredients: [] } });
  assert.equal(r.status, 422);
  r = await call("PATCH", `/food/${e.id}`, { token: t, body: { ingredients: [{ name: "Egg", calories: -1, protein_g: 0, carbs_g: 0, fat_g: 0 }] } });
  assert.deepEqual(r.data.detail[0].loc, ["body", "ingredients", 0, "calories"]);

  // A plain AI item whose calories are edited becomes the person's own value.
  r = await call("POST", "/food", { token: t, body: food({ data_source: "ai_estimate" }) });
  r = await call("PATCH", `/food/${r.data.id}`, { token: t, body: { calories: 150 } });
  assert.deepEqual([r.data.calories, r.data.data_source, r.data.user_corrected], [150, "user", true]);
  const [row] = await db.sql`select corrected_at from food_logs where id = ${r.data.id}`;
  assert.ok(row.corrected_at);
  r = await call("PATCH", `/food/${r.data.id}`, { token: t, body: { name: "Bread" } });
  assert.equal(r.data.name, "Bread");
});

test("photo and describe return a meal title; AI failure is a 503 in Nom's voice", async () => {
  const t = account("food9@x.com");
  aiReplies.push('{"title": "Rice bowl", "items": [{"name": "Rice", "calories": 200}], "confidence": "high"}');
  const a = await call("POST", "/food/photo/analyze", { token: t, body: { image_base64: Buffer.from("jpeg").toString("base64") } });
  assert.deepEqual([a.status, a.data.title], [200, "Rice bowl"]);
  aiReplies.push("nope", "still nope");
  const n = objects.size;
  const f = await call("POST", "/food/photo/analyze", { token: t, body: { image_base64: Buffer.from("jpeg2").toString("base64") } });
  assert.deepEqual([f.status, f.data.detail], [503, "Nom couldn't recognize this meal. Try another photo or enter it manually."]);
  assert.equal(objects.size, n); // the failed scan's upload is not kept
  aiReplies.push('{"items": [{"name": "Egg", "calories": 70}]}');
  const d = await call("POST", "/food/describe", { token: t, body: { text: "an egg" } });
  assert.deepEqual([d.data.title, d.data.items.length], ["", 1]);
  aiReplies.length = 0;
});

test("AI corrections: per-photo and per-day caps, never charged to the AI-log allowance", async () => {
  const t = account("food10@x.com");
  aiReplies.push('{"items": [{"name": "Eggs", "calories": 140}]}');
  const img = Buffer.from("jpeg").toString("base64");
  const a = await call("POST", "/food/photo/analyze", { token: t, body: { image_base64: img } });
  const items = [{ name: "Eggs", calories: 140, protein_g: 12, carbs_g: 1, fat_g: 10 }];
  let seenImage = 0;
  const { setAiTextForTests } = await import("../lib/ai");
  setAiTextForTests(async (_s, text, image) => {
    if (image) seenImage++;
    assert.match(text, /User's correction: it's mac and cheese/);
    return '{"title": "Mac and cheese", "items": [{"name": "Mac and Cheese", "serving_label": "1 cup", "calories": 310, "protein_g": 12, "carbs_g": 35, "fat_g": 13}], "note": "Swapped the eggs for mac and cheese."}';
  });
  for (let i = 0; i < 5; i++) {
    const r = await call("POST", "/food/ai/refine", { token: t, body: { text: "it's mac and cheese", items, scan_id: a.data.scan_id } });
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.title, r.data.items[0].name, r.data.note, r.data.data_source], ["Mac and cheese", "Mac and Cheese", "Swapped the eggs for mac and cheese.", "ai_estimate"]);
  }
  assert.equal(seenImage, 5); // the scan's photo goes along
  let r = await call("POST", "/food/ai/refine", { token: t, body: { text: "it's mac and cheese", items, scan_id: a.data.scan_id } });
  assert.deepEqual([r.status, r.data.detail], [429, "Nom can take up to 5 corrections per photo. Edit the items directly to fine-tune further."]);
  r = await call("POST", "/food/ai/refine", { token: account("food10b@x.com"), body: { text: "it's mac and cheese", items, scan_id: a.data.scan_id } });
  assert.equal(r.status, 404);
  // Text-only corrections: 12 a day.
  for (let i = 0; i < 12; i++) assert.equal((await call("POST", "/food/ai/refine", { token: t, body: { text: "it's mac and cheese", items } })).status, 200);
  r = await call("POST", "/food/ai/refine", { token: t, body: { text: "it's mac and cheese", items } });
  assert.deepEqual([r.status, r.data.detail], [429, "Nom has taken a lot of corrections today. Edit the items directly to fine-tune further."]);
  const usage = await call("GET", "/me/usage", { token: t });
  assert.equal(usage.data.ai_log.used, 1); // only the photo scan
  setAiTextForTests(async () => { throw new Error("down"); });
  r = await call("POST", "/food/ai/refine", { token: account("food10c@x.com"), body: { text: "it's mac and cheese", items } });
  assert.deepEqual([r.status, r.data.detail], [503, "Nom couldn't apply that correction. Try rephrasing, or edit the item directly."]);
  setAiTextForTests(async () => aiReplies.shift() ?? '{"items": []}');
});

test("search: generic USDA foods get household portions (cached); USDA outage isn't cached", async () => {
  const t = account("food11@x.com");
  fakeResponses = url => {
    if (url.hostname === "api.nal.usda.gov" && url.pathname === "/fdc/v1/food/747997") return { status: 200, body: { description: "Eggs, Grade A, Large, egg whole", foodPortions: [
      { amount: 1, measureUnit: { name: "undetermined" }, modifier: "egg", gramWeight: 50, sequenceNumber: 1 },
      { amount: 1, measureUnit: { name: "cup" }, gramWeight: 243, sequenceNumber: 2 },
    ] } };
    if (url.hostname === "api.nal.usda.gov") return { status: 200, body: { foods: [
      { fdcId: 747997, dataType: "Foundation", description: "Eggs, Grade A, Large, egg whole", foodNutrients: [{ nutrientId: 2048, value: 148 }, { nutrientId: 1003, value: 12.4 }] },
    ] } };
    if (url.hostname === "search.openfoodfacts.org") return { status: 200, body: { hits: [] } };
    return { status: 404, body: {} };
  };
  aiReplies.push('{"items": []}');
  const r = await call("GET", "/food/search?q=eggs", { token: t });
  const egg = r.data.results.find((x: any) => x.provider === "usda");
  assert.ok(egg, JSON.stringify(r.data));
  assert.deepEqual([egg.serving_label, egg.serving_g, egg.per_serving.calories], ["1 large egg", 50, 74]); // Atwater energy fallback
  assert.deepEqual(egg.portions, [{ label: "1 large egg", grams: 50 }, { label: "1 cup", grams: 243 }]);
  const [cached] = await db.sql`select portions from usda_portions where fdc_id = 747997`;
  assert.deepEqual(cached.portions, egg.portions);
  // USDA down: OFF-only results are served but not cached.
  fakeResponses = url => (url.hostname === "search.openfoodfacts.org"
    ? { status: 200, body: { hits: [{ code: "77", product_name: "Egg Bites", serving_size: "2 bites (130g)", nutriments: { "energy-kcal_100g": 200 } }] } }
    : { status: 500, body: {} });
  aiReplies.push('{"items": [{"name": "Starbucks Egg Bites", "calories": 300}]}');
  const d = await call("GET", "/food/search?q=egg%20bites", { token: t });
  assert.deepEqual(d.data.providers, ["nom_ai", "openfoodfacts"]);
  assert.equal(d.data.results.find((x: any) => x.provider === "openfoodfacts").serving_label, "2 bites (130g)");
  assert.equal((await db.sql`select 1 from search_cache where q like '%egg bites'`).length, 0);
  aiReplies.length = 0;
});
