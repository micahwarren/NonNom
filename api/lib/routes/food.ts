// Food logging: CRUD, AI photo analysis, natural-language parsing, database search, barcode lookup (ported from routes_food.py).
import { randomUUID } from "node:crypto";
import {
  APP_NAME, HttpError, MEALS, USDA_API_KEY, dayBounds, inferMeal, localToday, log, newId, nowUtc, num, oid, parseDay,
  pyInt, pyIso, pyRound, sql, json, type Meal,
} from "../core";
import { del, get, invalid, patch, post, qStr, v, ValidationError } from "../router";
import type { User } from "../auth";
import { aiJson } from "../ai";
import { aiFinish, aiRecord, aiStart, aiUsageToday } from "../aiUsage";
import { putObject } from "../storage";
import { checkAchievements, touchStreak } from "../nutrition";
import { reactToLog } from "../buddyReactions";
import { claimPhotoScan, completeScanClaim, discardPhotoScan } from "../scanCredits";
import { aiFoodSearch, offBarcode, offSearch, rankResults, usdaSearch, type FoodItem, type SearchItem } from "../foodProviders";

type Body = Record<string, unknown>;
type Row = Record<string, any>;
const SOURCES = ["manual", "photo", "barcode", "search", "describe", "saved"] as const;
const DATA_SOURCES = ["database", "ai_estimate", "user"] as const;
const MACROS = ["calories", "protein_g", "carbs_g", "fat_g"] as const;

// --- input models ------------------------------------------------------------------
type FoodIn = Row & { logged_date?: string | null; scan_id?: string | null; image_path?: string | null; meal?: Meal | null };

function parseFood(b: Body): FoodIn {
  if (typeof b !== "object" || b === null || Array.isArray(b)) invalid("item", "Input should be a valid dictionary");
  return {
    name: v.str(b, "name", { min: 1, max: 120 }),
    calories: v.num(b, "calories", { min: 0, max: 10000 }),
    protein_g: v.num(b, "protein_g", { min: 0, max: 1000, default: 0 }),
    carbs_g: v.num(b, "carbs_g", { min: 0, max: 1500, default: 0 }),
    fat_g: v.num(b, "fat_g", { min: 0, max: 1000, default: 0 }),
    fiber_g: v.optNum(b, "fiber_g") ?? null,
    sugar_g: v.optNum(b, "sugar_g") ?? null,
    sodium_mg: v.optNum(b, "sodium_mg") ?? null,
    brand: v.optStr(b, "brand") ?? null,
    serving_label: v.optStr(b, "serving_label", { max: 80 }) ?? null,
    quantity: v.num(b, "quantity", { gt: 0, max: 100, default: 1 }),
    meal: v.optOneOf(b, "meal", MEALS) ?? null,
    source: v.oneOf(b, "source", SOURCES, "manual"),
    data_source: v.oneOf(b, "data_source", DATA_SOURCES, "user"),
    barcode: v.optStr(b, "barcode") ?? null,
    provider: v.optStr(b, "provider") ?? null,
    provider_id: v.optStr(b, "provider_id") ?? null,
    image_path: v.optStr(b, "image_path") ?? null,
    logged_date: v.optStr(b, "logged_date") ?? null,
    scan_id: v.optStr(b, "scan_id") ?? null,
  };
}

// --- output ------------------------------------------------------------------------
export function foodOut(d: Row, tz = 0) {
  const logged: unknown = d.logged_at;
  let meal = d.meal;
  if (!MEALS.includes(meal)) {
    const h = logged instanceof Date ? (((logged.getUTCHours() - Math.floor(tz / 60)) % 24) + 24) % 24 : 12;
    meal = h < 10.5 ? "breakfast" : h < 14.5 ? "lunch" : h < 20 ? "dinner" : "snacks";
  }
  return {
    id: d.id, name: d.name, brand: d.brand ?? null, meal,
    serving_label: d.serving_label || "1 serving", quantity: d.quantity ?? 1,
    calories: pyRound(num(d.calories)), protein_g: pyRound(num(d.protein_g), 1),
    carbs_g: pyRound(num(d.carbs_g), 1), fat_g: pyRound(num(d.fat_g), 1),
    fiber_g: d.fiber_g ?? null, sugar_g: d.sugar_g ?? null, sodium_mg: d.sodium_mg ?? null,
    source: d.source ?? "manual", data_source: d.data_source ?? "user",
    image_path: d.image_path ?? null, barcode: d.barcode ?? null,
    logged_at: logged instanceof Date ? pyIso(logged) : logged,
  };
}

/** Today → now; another day → local noon of that day. */
/** Photos are uploaded by /food/photo/analyze as "<app>/uploads/<user id>/<uuid>.jpg". A log may only point at one of
 *  the person's own photos: otherwise a guessed path would let them view (and on account deletion, delete) someone else's. */
export function checkOwnPhoto(userId: string, path: string | null | undefined) {
  if (path == null) return;
  if (!new RegExp(`^[a-z0-9_-]+/uploads/${userId}/[0-9a-f-]{36}\\.jpg$`).test(path)) throw new HttpError(400, "Invalid image");
}

export function loggedAtFor(loggedDate: string | null | undefined, tz: number): Date {
  if (!loggedDate) return nowUtc();
  const day = parseDay(loggedDate);
  if (day === localToday(tz)) return nowUtc();
  const [start] = dayBounds(day, tz);
  return new Date(start.getTime() + 12 * 3_600_000);
}

function docFrom(item: FoodIn, user: User, tz: number, mealOverride?: string | null, imagePath?: string | null): Row {
  const { logged_date, ...rest } = item;
  return {
    ...rest, id: newId(), user_id: user.id, meal: mealOverride || item.meal || inferMeal(tz),
    logged_at: loggedAtFor(logged_date, tz), health_score: 5, image_path: imagePath || item.image_path || null,
  };
}

async function afterLog(user: User, tz: number) {
  await touchStreak(user, tz);
  return checkAchievements(user, tz);
}

async function insertFoods(docs: Row[]) {
  const db = sql();
  await db`insert into food_logs ${db(docs as never)}`;
}

const notFound = () => new HttpError(404, "Entry not found");

// --- CRUD (static paths before /food/:id) ------------------------------------------
get("/food", async ({ user, query, tz }) => {
  const u = await user();
  const raw = query.get("date");
  const day = raw ? parseDay(raw) : localToday(tz);
  const [start, end] = dayBounds(day, tz);
  const logs = await sql()<Row[]>`select * from food_logs where user_id = ${u.id} and logged_at >= ${start} and logged_at < ${end}
    order by logged_at asc, id asc limit 300`;
  const items = logs.map(l => foodOut(l, tz));
  const meals = Object.fromEntries(MEALS.map(m => [m, items.filter(i => i.meal === m)]));
  const totals: Record<string, number> = {};
  for (const k of MACROS) totals[k] = pyRound(items.reduce((s, i) => s + i[k], 0), 1);
  totals.calories = pyInt(totals.calories);
  return { date: day, meals, totals, count: items.length };
});

post("/food", async ({ user, body, tz }) => {
  const u = await user();
  const item = parseFood(await body());
  checkOwnPhoto(u.id, item.image_path);
  return reactToLog("food", u, tz, async () => {
    const d = docFrom(item, u, tz);
    const claim = await claimPhotoScan(u, item.scan_id, item.image_path);
    if (claim) d.scan_id = claim.id;
    try { await insertFoods([d]); }
    catch (e) { await completeScanClaim(claim, false); throw e; }
    await completeScanClaim(claim, true);
    const unlocked = await afterLog(u, tz);
    return { ...foodOut(d, tz), unlocked };
  });
}, 201);

post("/food/batch", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const rawItems = v.list<Body>(b, "items", { min: 1, max: 30 });
  const items = rawItems.map((it, i) => {
    try { return parseFood(it); }
    catch (e) {
      if (e instanceof ValidationError) throw new ValidationError(e.errors.map(x => ({ ...x, loc: ["body", "items", i, ...x.loc.slice(1)] })));
      throw e;
    }
  });
  const meal = v.optOneOf(b, "meal", MEALS) ?? null;
  const imagePath = v.optStr(b, "image_path") ?? null;
  const scanId = v.optStr(b, "scan_id") ?? null;
  const batchDate = v.optStr(b, "logged_date") ?? null; // the day being viewed (YYYY-MM-DD); items may also carry their own
  if (batchDate) parseDay(batchDate);
  checkOwnPhoto(u.id, imagePath);
  for (const i of items) checkOwnPhoto(u.id, i.image_path);
  return reactToLog("food", u, tz, async () => {
    const docs = items.map(i => docFrom({ ...i, logged_date: i.logged_date ?? batchDate }, u, tz, meal, imagePath));
    const ids = new Set(docs.map(d => d.scan_id).filter(Boolean));
    if (scanId) ids.add(scanId);
    if (ids.size > 1) throw new HttpError(400, "Log one photo scan at a time");
    const paths = new Set(docs.map(d => d.image_path).filter(Boolean));
    if (paths.size > 1) throw new HttpError(400, "Log one photo image at a time");
    const claim = await claimPhotoScan(u, [...ids][0] ?? null, [...paths][0] ?? null);
    if (claim) for (const d of docs) d.scan_id = claim.id;
    try { await insertFoods(docs); }
    catch (e) { await completeScanClaim(claim, false); throw e; }
    await completeScanClaim(claim, true);
    const unlocked = await afterLog(u, tz);
    return { items: docs.map(d => foodOut(d, tz)), unlocked };
  });
}, 201);

get("/food/recent", async ({ user, tz }) => {
  // Distinct recently logged foods for quick re-logging.
  const u = await user();
  const logs = await sql()<Row[]>`select * from food_logs where user_id = ${u.id} order by logged_at desc, id desc limit 120`;
  const seen = new Set<string>();
  const out = [];
  for (const l of logs) {
    const key = String(l.name).trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(foodOut(l, tz));
    if (out.length >= 20) break;
  }
  return out;
});

// --- AI: photo analysis (estimate only, confirm before logging) -------------------
// The JSON shape is unchanged (the app and tests depend on it); the guidance around it is what makes estimates good.
const ITEM_SHAPE =
  "{\"name\": str, \"serving_label\": str (quantity + unit, e.g. '6 oz', '1 cup', '2 slices', '1 burrito'), " +
  "\"calories\": int, \"protein_g\": number, \"carbs_g\": number, \"fat_g\": number}";
const ESTIMATE_RULES =
  "Rules: Always give your best estimate; never refuse or ask questions. " +
  "For restaurant, fast-food and packaged items you recognize (by name, logo, packaging or plating), use the published nutrition of that exact item and size, and put the restaurant or brand in the name (e.g. 'Chipotle Chicken Burrito Bowl'). " +
  "Otherwise use typical US portions and USDA-style values for the food as prepared (cooked weights; include cooking oil, butter, dressings and sauces). " +
  "Make calories agree with the macros (about 4 kcal per g protein or carbs, 9 per g fat, 7 per g alcohol). " +
  "Use short, specific names in Title Case, one entry per distinct food or drink.";

const PHOTO_SYSTEM =
  "You are an expert dietitian estimating nutrition from a meal photo. Identify every food and drink visible, including " +
  "sides, sauces, toppings, dressings and beverages. Judge portion size from visual cues (a dinner plate is about 10-11 in, " +
  "a fork about 7 in, a can 12 oz) and from how much of the plate each food covers. " + ESTIMATE_RULES + " " +
  "Respond ONLY with JSON: {\"items\": [" + ITEM_SHAPE + "], \"confidence\": \"low\"|\"medium\"|\"high\"}. " +
  "Return {\"items\": [], \"confidence\": \"low\"} only when the image clearly contains no food or drink.";

const DESCRIBE_SYSTEM =
  "You are an expert dietitian turning what someone says they ate into food log entries. The text may be casual, dictated " +
  "by voice, misspelled or run-on (e.g. 'had like 2 eggs n toast w butter and a venti latte'). Capture every food and drink " +
  "mentioned with its quantity, size, brand or restaurant and how it was prepared; split combos into separate items " +
  "(a burger meal = burger + fries + drink); when no quantity is given, assume one typical serving. " + ESTIMATE_RULES + " " +
  "Respond ONLY with JSON: {\"items\": [" + ITEM_SHAPE + "]}. Return {\"items\": []} only when no food or drink is mentioned at all.";

const AI_SEARCHES_PER_DAY = 150;

const cpSlice = (s: string, n: number) => Array.from(s).slice(0, n).join("");

export function cleanItems(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const it of raw.slice(0, 20)) {
    if (!it || typeof it !== "object" || Array.isArray(it) || !(it as Row).name) continue;
    const r = it as Row;
    out.push({
      name: cpSlice(String(r.name), 80), serving_label: cpSlice(String(r.serving_label || "1 serving"), 60),
      calories: Math.max(0, pyInt(num(r.calories || 0) || 4 * num(r.protein_g || 0) + 4 * num(r.carbs_g || 0) + 9 * num(r.fat_g || 0))),
      protein_g: Math.max(0, pyRound(num(r.protein_g || 0), 1)),
      carbs_g: Math.max(0, pyRound(num(r.carbs_g || 0), 1)),
      fat_g: Math.max(0, pyRound(num(r.fat_g || 0), 1)),
      quantity: 1, data_source: "ai_estimate",
    });
  }
  return out;
}

/** Python base64.b64decode (non-validating): drops non-alphabet characters, fails on bad padding. */
function decodeBase64(raw: string): Uint8Array | null {
  const clean = raw.replace(/[^A-Za-z0-9+/=]/g, "");
  if (clean.length % 4 !== 0 || /=[^=]/.test(clean)) return null;
  return new Uint8Array(Buffer.from(clean, "base64"));
}

post("/food/photo/analyze", async ({ user, body, tz }) => {
  const u = await user();
  const imageBase64 = v.str(await body(), "image_base64");
  const raw = imageBase64.startsWith("data:") && imageBase64.includes(",") ? imageBase64.slice(imageBase64.indexOf(",") + 1) : imageBase64;
  const bytes = decodeBase64(raw);
  if (!bytes) throw new HttpError(400, "Invalid image data");
  const scanId = await aiStart(u, "meal_photo_scan", tz);
  let parsed: any;
  try {
    parsed = await aiJson(PHOTO_SYSTEM, "Identify the foods and estimate nutrition as JSON only.", { image: raw });
  } catch (e) {
    log.error("photo analysis failed", e);
    await aiFinish(scanId, "error", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    throw new HttpError(502, "Couldn't read this photo. Try another one, or search for the food instead.");
  }
  const isObj = parsed && typeof parsed === "object" && !Array.isArray(parsed);
  const items = cleanItems(isObj ? parsed.items ?? [] : parsed);
  let imagePath: string | null = `${APP_NAME()}/uploads/${u.id}/${randomUUID()}.jpg`;
  try { await putObject(imagePath, bytes, "image/jpeg"); }
  catch (e) { log.warn("Image upload failed (continuing)", e); imagePath = null; }
  await aiFinish(scanId, "ok", { items: items.length, image_path: imagePath, refundable: true, scan_state: "unused" });
  return {
    scan_id: scanId, items, confidence: isObj ? parsed.confidence ?? "medium" : "medium", image_path: imagePath,
    suggested_meal: inferMeal(tz), data_source: "ai_estimate",
  };
});

post("/food/photo/:scan_id/discard", async ({ user, params, tz }) => {
  const u = await user();
  const restored = await discardPhotoScan(u, params.scan_id);
  const usage = await aiUsageToday(u, tz);
  const s = usage.meal_photo_scan ?? { used: 0, limit: null };
  return { scan_id: params.scan_id, refunded: true, already_refunded: !restored, usage: { used: s.used, limit: s.limit } };
});

post("/food/describe", async ({ user, body, tz }) => {
  const u = await user();
  const text = v.str(await body(), "text", { min: 3, max: 1000 });
  const usageId = await aiStart(u, "natural_language_parse", tz);
  let parsed: any;
  try {
    parsed = await aiJson(DESCRIBE_SYSTEM, text, { model: "gpt-5.4-mini" });
  } catch (e) {
    log.error("describe failed", e);
    await aiFinish(usageId, "error", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    throw new HttpError(502, "Couldn't work that out. Try saying it another way, or add the items yourself.");
  }
  const items = cleanItems(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.items ?? [] : parsed);
  await aiFinish(usageId, "ok", { items: items.length });
  return { items, suggested_meal: inferMeal(tz), data_source: "ai_estimate" };
});

// --- food database -----------------------------------------------------------------
const ageDays = (dt: Date | string) => Math.floor((nowUtc().getTime() - new Date(dt).getTime()) / 86_400_000);

get("/food/search", async ({ user, query, tz }) => {
  const u = await user();
  const q = qStr(query, "q", { min: 2, max: 80, required: true })!.trim();
  const key = `v3:${q.toLowerCase()}`; // v3: AI items (restaurants) and clean brand names; older cache rows are ignored
  const db = sql();
  const [cached] = await db<Row[]>`select results, providers, cached_at from search_cache where q = ${key}`;
  if (cached && ageDays(cached.cached_at) < 7) return { results: cached.results, providers: cached.providers, cached: true };
  // All three sources at once. AI lookups are capped per person per day; cached queries cost nothing.
  const [{ n: aiToday }] = await db<{ n: number }[]>`select count(*)::int as n from ai_usage
    where user_id = ${u.id} and type = 'food_search' and created_at >= ${dayBounds(localToday(tz), tz)[0]}`;
  const aiAllowed = aiToday < AI_SEARCHES_PER_DAY;
  const [usda, off, ai] = await Promise.allSettled([
    USDA_API_KEY() ? usdaSearch(q) : Promise.resolve([] as FoodItem[]),
    offSearch(q),
    aiAllowed ? aiFoodSearch(q, (system, text) => aiJson(system, text, { model: "gpt-5.4-mini" })) : Promise.resolve([] as SearchItem[]),
  ]);
  const providers: string[] = [];
  let results: SearchItem[] = [];
  if (ai.status === "fulfilled" && ai.value.length) { results = results.concat(ai.value); providers.push("nom_ai"); }
  else if (ai.status === "rejected") log.warn("AI food search failed", ai.reason);
  if (usda.status === "fulfilled") { results = results.concat(usda.value); if (USDA_API_KEY()) providers.push("usda"); }
  else log.warn("USDA search failed", usda.reason);
  if (off.status === "fulfilled") { results = results.concat(off.value.slice(0, 12)); providers.push("openfoodfacts"); }
  else log.warn("OFF search failed", off.reason);
  if (aiAllowed && ai.status !== "rejected") await aiRecord(u, "food_search", "ok", { q: q.slice(0, 80) }).catch(() => {});
  if (!providers.length) throw new HttpError(503, "Food database is unreachable right now. Try again or enter manually.");
  results = rankResults(q, results);
  // Don't cache a result set that is missing the AI items because of a hiccup or the daily cap.
  if (providers.includes("nom_ai"))
    await db`insert into search_cache (q, results, providers, cached_at) values (${key}, ${json(results)}, ${json(providers)}, ${nowUtc()})
      on conflict (q) do update set results = excluded.results, providers = excluded.providers, cached_at = excluded.cached_at`;
  return { results, providers, cached: false, usda_enabled: USDA_API_KEY() !== "DEMO_KEY" };
});

get("/food/barcode/:code", async ({ user, params }) => {
  await user();
  const code = params.code.replace(/\D/g, "");
  if (code.length < 6 || code.length > 14) throw new HttpError(400, "Invalid barcode");
  const db = sql();
  const [cached] = await db<Row[]>`select product, cached_at from product_cache where barcode = ${code}`;
  if (cached && ageDays(cached.cached_at) < 30) {
    if (cached.product == null) throw new HttpError(404, "We couldn't find this product.");
    return { product: cached.product, cached: true };
  }
  let product: FoodItem | null;
  try { product = await offBarcode(code); }
  catch (e) {
    log.warn("barcode lookup failed", e);
    throw new HttpError(503, "Product database is unreachable. Try again in a moment.");
  }
  await db`insert into product_cache (barcode, product, cached_at) values (${code}, ${product ? json(product) : null}, ${nowUtc()})
    on conflict (barcode) do update set product = excluded.product, cached_at = excluded.cached_at`;
  if (!product) throw new HttpError(404, "We couldn't find this product.");
  return { product, cached: false };
});

// --- single entry (/food/:id) ------------------------------------------------------
patch("/food/:log_id", async ({ user, params, body, tz }) => {
  const u = await user();
  const id = oid(params.log_id, "log id");
  const b = await body();
  const updates: Row = Object.fromEntries(Object.entries({
    name: v.optStr(b, "name", { min: 1, max: 120 }),
    calories: v.optNum(b, "calories", { min: 0, max: 10000 }),
    protein_g: v.optNum(b, "protein_g", { min: 0 }),
    carbs_g: v.optNum(b, "carbs_g", { min: 0 }),
    fat_g: v.optNum(b, "fat_g", { min: 0 }),
    serving_label: v.optStr(b, "serving_label"),
    quantity: v.optNum(b, "quantity", { gt: 0, max: 100 }),
    meal: v.optOneOf(b, "meal", MEALS),
  }).filter(([, x]) => x !== undefined));
  return reactToLog("food", u, tz, async () => {
    const db = sql();
    const [existing] = await db<Row[]>`select * from food_logs where id = ${id} and user_id = ${u.id}`;
    if (!existing) throw notFound();
    // Changing quantity scales macros proportionally when macros aren't explicitly provided.
    if ("quantity" in updates && !MACROS.some(k => k in updates)) {
      const f = updates.quantity / (existing.quantity || 1);
      for (const k of [...MACROS, "fiber_g", "sugar_g", "sodium_mg"]) if (existing[k] != null) updates[k] = pyRound(existing[k] * f, 1);
    }
    if (Object.keys(updates).length) await db`update food_logs set ${db(updates as never)} where id = ${id}`;
    const [row] = await db<Row[]>`select * from food_logs where id = ${id}`;
    return foodOut(row, tz);
  });
});

post("/food/:log_id/duplicate", async ({ user, params, query, tz }) => {
  const u = await user();
  const id = oid(params.log_id, "log id");
  const mealQ = query.get("meal");
  const dateQ = query.get("date"); // log the copy on this day (YYYY-MM-DD) instead of now
  if (dateQ) parseDay(dateQ);
  if (mealQ !== null && !MEALS.includes(mealQ as Meal))
    throw new ValidationError([{ loc: ["query", "meal"], msg: `Input should be ${MEALS.map(m => `'${m}'`).join(", ")}`, type: "literal_error" }]);
  return reactToLog("food", u, tz, async () => {
    const db = sql();
    const [existing] = await db<Row[]>`select * from food_logs where id = ${id} and user_id = ${u.id}`;
    if (!existing) throw notFound();
    const d = { ...existing, id: newId(), logged_at: loggedAtFor(dateQ, tz), meal: mealQ || inferMeal(tz) };
    await insertFoods([d]);
    const unlocked = await afterLog(u, tz);
    return { ...foodOut(d, tz), unlocked };
  });
}, 201);

del("/food/:log_id", async ({ user, params, tz }) => {
  const u = await user();
  const id = oid(params.log_id, "log id");
  return reactToLog("food", u, tz, async () => {
    const r = await sql()`delete from food_logs where id = ${id} and user_id = ${u.id}`;
    if (!r.count) throw notFound();
    return { deleted: true };
  });
});
