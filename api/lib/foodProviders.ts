// Food database providers (ported from routes_food.py): USDA FoodData Central search and Open Food Facts search +
// barcode lookup, normalized to one item shape. Results are cached in search_cache (7 days) / product_cache (30 days)
// by the routes in routes/food.ts.
import { USDA_API_KEY, log, pyInt, pyRound } from "./core";

const UA = { "User-Agent": "NomNom/1.0 (nutrition buddy app)" };
const TIMEOUT_MS = 10_000;

export type Per = { calories: number; protein_g: number; carbs_g: number; fat_g: number; fiber_g: number; sugar_g: number; sodium_mg: number };
export type FoodItem = {
  provider: string; provider_id: string; name: string; brand: string | null; serving_label: string; serving_g: number;
  per_serving: Per; per_100g: Per; image_url: string | null; barcode: string | null; data_source: "database";
};

/** Python _num: round(float(v), 1), or the default when v isn't a number. */
export function pnum(v: unknown, d = 0): number {
  if (v === null || v === undefined) return d;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? pyRound(n, 1) : d;
}
/** Slice by code points, like Python's s[:n]. */
const cpSlice = (s: string, n: number) => Array.from(s).slice(0, n).join("");
/** Python str.title(): a letter is uppercased after a non-letter, lowercased after a letter. */
export function pyTitle(s: string): string {
  let out = "";
  let prevCased = false;
  for (const ch of s) {
    const cased = ch.toLowerCase() !== ch.toUpperCase();
    out += cased ? (prevCased ? ch.toLowerCase() : ch.toUpperCase()) : ch;
    prevCased = cased;
  }
  return out;
}

/** First brand only, without Open Food Facts' language tags ("xx:old-el-paso" -> "Old El Paso"). */
export function cleanBrand(brand: string | null | undefined): string | null {
  let b = (brand || "").split(",")[0].trim().replace(/^[a-z]{2}:/i, "").trim();
  if (b && b === b.toLowerCase() && /[-_]/.test(b)) b = b.replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
  return b || null;
}

function normalize(provider: string, pid: string, name: string, brand: string | null | undefined, servingLabel: string,
  servingG: number, per100: Per, imageUrl: string | null, barcode: string | null = null): FoodItem {
  const f = servingG / 100;
  const perServing = Object.fromEntries(Object.entries(per100).map(([k, v]) => [k, pyRound(v * f, 1)])) as Per;
  perServing.calories = pyInt(pyRound(perServing.calories));
  return {
    provider, provider_id: pid, name: cpSlice(name, 100), brand: cleanBrand(brand),
    serving_label: cpSlice(servingLabel, 60), serving_g: servingG, per_serving: perServing, per_100g: per100,
    image_url: imageUrl, barcode, data_source: "database",
  };
}

async function getJson(url: string, params: [string, string][]): Promise<{ status: number; data: any }> {
  const u = new URL(url);
  for (const [k, v] of params) u.searchParams.append(k, v);
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: r.status, data: r.ok ? await r.json() : null };
}
const ok = (r: { status: number; data: any }, what: string) => {
  if (r.status >= 400) throw new Error(`${what} HTTP ${r.status}`);
  return r.data;
};

export async function usdaSearch(q: string): Promise<FoodItem[]> {
  const data = ok(await getJson("https://api.nal.usda.gov/fdc/v1/foods/search", [
    ["api_key", USDA_API_KEY()], ["query", q], ["pageSize", "15"],
    ["dataType", "Foundation"], ["dataType", "SR Legacy"], ["dataType", "Branded"],
  ]), "USDA");
  const out: FoodItem[] = [];
  for (const f of data?.foods ?? []) {
    const n: Record<string, unknown> = {};
    for (const x of f.foodNutrients ?? []) n[String(x?.nutrientId)] = x?.value;
    const per100: Per = {
      calories: pnum(n["1008"]), protein_g: pnum(n["1003"]), carbs_g: pnum(n["1005"]), fat_g: pnum(n["1004"]),
      fiber_g: pnum(n["1079"]), sugar_g: pnum(n["2000"]), sodium_mg: pnum(n["1093"]),
    };
    const unit = String(f.servingSizeUnit || "").toLowerCase();
    const servingG = unit === "g" || unit === "ml" ? pnum(f.servingSize, 0) : 0;
    const label = f.householdServingFullText || (servingG ? `${pyInt(servingG)} g` : "100 g");
    out.push(normalize("usda", String(f.fdcId ?? "None"), pyTitle(String(f.description ?? "")), f.brandOwner || f.brandName,
      String(label), servingG || 100, per100, null));
  }
  out.sort((a, b) => Number(a.brand !== null) - Number(b.brand !== null)); // generic foods first, branded after (stable)
  return out;
}

export function offProductToItem(p: Record<string, any>): FoodItem | null {
  const n = p.nutriments || {};
  const name = p.product_name || p.generic_name;
  if (!name) return null;
  const per100: Per = {
    calories: pnum(n["energy-kcal_100g"]), protein_g: pnum(n.proteins_100g), carbs_g: pnum(n.carbohydrates_100g),
    fat_g: pnum(n.fat_100g), fiber_g: pnum(n.fiber_100g), sugar_g: pnum(n.sugars_100g),
    sodium_mg: pnum(Number(n.sodium_100g || 0) * 1000),
  };
  const servingG = pnum(p.serving_quantity, 0) || 100;
  const label = p.serving_size || `${pyInt(servingG)} g`;
  let brands = p.brands;
  if (Array.isArray(brands)) brands = brands.join(", ");
  const code = p.code == null ? "None" : String(p.code);
  return normalize("openfoodfacts", code, String(name), brands, String(label), servingG, per100, p.image_front_small_url ?? null, p.code ? String(p.code) : "");
}

const OFF_FIELDS = "code,product_name,generic_name,brands,serving_size,serving_quantity,nutriments,image_front_small_url";

export async function offSearch(q: string): Promise<FoodItem[]> {
  let products: any[];
  try { // primary: search-a-licious (fast, stable)
    products = ok(await getJson("https://search.openfoodfacts.org/search", [["q", q], ["page_size", "15"], ["fields", OFF_FIELDS]]), "OFF")?.hits ?? [];
  } catch (e) {
    log.warn("OFF search-a-licious failed, falling back", e);
    products = ok(await getJson("https://world.openfoodfacts.org/cgi/search.pl", [
      ["search_terms", q], ["search_simple", "1"], ["action", "process"], ["json", "1"], ["page_size", "15"], ["fields", OFF_FIELDS],
    ]), "OFF")?.products ?? [];
  }
  return products.map(p => offProductToItem(p || {})).filter((i): i is FoodItem => !!i && i.per_100g.calories > 0);
}

export async function offBarcode(code: string): Promise<FoodItem | null> {
  const r = await getJson(`https://world.openfoodfacts.org/api/v2/product/${code}`, [["fields", OFF_FIELDS]]);
  if (r.status === 404) return null;
  const data = ok(r, "OFF barcode");
  if (data?.status !== 1 || !data?.product) return null;
  return offProductToItem(data.product);
}

// --- AI-backed search: restaurant menus, chains and anything the databases don't carry --------------------------
// USDA and Open Food Facts have almost no restaurant items, so every search also asks the AI for matching items,
// using published menu nutrition where it knows it. These are labeled "Nom estimate" in the app.
export type SearchItem = Omit<FoodItem, "data_source"> & { data_source: "database" | "ai_estimate" };

const SEARCH_SYSTEM =
  "You are a nutrition database. Given a search query, return up to 6 specific foods a person most likely means, best " +
  "match first. Include restaurant and fast-food menu items (any chain: McDonald's, Chipotle, Starbucks, Chick-fil-A, " +
  "Subway, Taco Bell, Panera, Sweetgreen, etc.), packaged brands and generic foods. For restaurant and branded items use " +
  "the published nutrition for that exact item and size; for generic foods use USDA values for one typical serving. " +
  "If the query names a restaurant only, return its most popular items. Make calories agree with the macros. " +
  "Respond ONLY with JSON: {\"items\": [{\"name\": str (Title Case, no brand), \"brand\": str or null (restaurant or brand), " +
  "\"serving_label\": str (e.g. '1 burrito', '1 medium', '1 cup'), \"serving_g\": number (grams of that serving), " +
  "\"calories\": int, \"protein_g\": number, \"carbs_g\": number, \"fat_g\": number, \"fiber_g\": number, \"sugar_g\": number, \"sodium_mg\": number}]}.";

export async function aiFoodSearch(q: string, ask: (system: string, text: string) => Promise<any>): Promise<SearchItem[]> {
  const parsed = await ask(SEARCH_SYSTEM, `Search query: ${q}`);
  const raw: any[] = Array.isArray(parsed?.items) ? parsed.items : [];
  const out: SearchItem[] = [];
  for (const it of raw.slice(0, 6)) {
    if (!it?.name) continue;
    const servingG = pnum(it.serving_g, 0) > 0 ? pnum(it.serving_g) : 100;
    const f = 100 / servingG;
    const per100: Per = {
      calories: pnum(it.calories) * f, protein_g: pnum(it.protein_g) * f, carbs_g: pnum(it.carbs_g) * f, fat_g: pnum(it.fat_g) * f,
      fiber_g: pnum(it.fiber_g) * f, sugar_g: pnum(it.sugar_g) * f, sodium_mg: pnum(it.sodium_mg) * f,
    };
    for (const k of Object.keys(per100) as (keyof Per)[]) per100[k] = pyRound(per100[k], 1);
    if (per100.calories <= 0) continue;
    const brand = typeof it.brand === "string" && it.brand.trim() ? it.brand.trim() : null;
    const name = String(it.name).trim();
    const item = normalize("nom_ai", `ai:${(brand ? brand + " " : "") + name}`.toLowerCase().slice(0, 120), name, brand,
      String(it.serving_label || "1 serving"), servingG, per100, null);
    // Keep the AI's per-serving numbers exactly (normalize recomputes them from per-100 g, which can drift by rounding).
    item.per_serving = { ...item.per_serving, calories: Math.round(pnum(it.calories)), protein_g: pnum(it.protein_g), carbs_g: pnum(it.carbs_g), fat_g: pnum(it.fat_g) };
    out.push({ ...item, data_source: "ai_estimate" });
  }
  return out;
}

/** Orders merged results by how well they match the query, and drops duplicates and empty entries. */
export function rankResults(q: string, items: SearchItem[], limit = 25): SearchItem[] {
  const query = q.toLowerCase().trim();
  const tokens = query.split(/[^a-z0-9']+/).filter(t => t.length > 1);
  const seen = new Set<string>();
  const scored: { item: SearchItem; score: number; i: number }[] = [];
  items.forEach((item, i) => {
    const name = item.name.toLowerCase();
    const brand = (item.brand || "").toLowerCase();
    const key = `${brand}|${name.replace(/[^a-z0-9]+/g, " ").trim()}`;
    if (seen.has(key) || item.per_serving.calories <= 0) return;
    seen.add(key);
    const text = `${brand} ${name}`;
    const hits = tokens.filter(t => text.includes(t)).length;
    let score = tokens.length ? (hits / tokens.length) * 100 : 50;
    if (name === query || `${brand} ${name}`.trim() === query) score += 60;
    else if (name.startsWith(query) || text.includes(query)) score += 30;
    if (item.provider === "nom_ai") score += 20;                 // written for this exact query (restaurant items included)
    else if (item.provider === "usda" && !item.brand && hits) score += 10; // trusted generic foods
    score -= Math.min(name.length / 8, 12);                      // long, over-specific names last
    scored.push({ item, score, i });
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.slice(0, limit).map(s => s.item);
}
