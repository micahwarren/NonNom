// Food database providers (ported from routes_food.py): USDA FoodData Central search and Open Food Facts search +
// barcode lookup, normalized to one item shape. Results are cached in search_cache (7 days) / product_cache (30 days)
// by the routes in routes/food.ts.
import { USDA_API_KEY, log, pyInt, pyRound } from "./core";
import { pyG } from "./pyfmt";

const UA = { "User-Agent": "NomNom/1.0 (nutrition buddy app)" };
const TIMEOUT_MS = 10_000;

export type Per = { calories: number; protein_g: number; carbs_g: number; fat_g: number; fiber_g: number; sugar_g: number; sodium_mg: number };
export type FoodItem = {
  provider: string; provider_id: string; name: string; brand: string | null; serving_label: string; serving_g: number;
  per_serving: Per; per_100g: Per; portions: Portion[]; image_url: string | null; barcode: string | null; data_source: "database";
};
/** A household serving the app offers as a chip ("1 large egg" = 50 g). */
export type Portion = { label: string; grams: number };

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
  servingG: number, per100: Per, imageUrl: string | null, barcode: string | null = null, portions: Portion[] | null = null): FoodItem {
  const f = servingG / 100;
  const perServing = Object.fromEntries(Object.entries(per100).map(([k, v]) => [k, pyRound(v * f, 1)])) as Per;
  perServing.calories = pyInt(pyRound(perServing.calories));
  return {
    provider, provider_id: pid, name: cpSlice(name, 100), brand: cleanBrand(brand),
    serving_label: cpSlice(servingLabel, 60), serving_g: servingG, per_serving: perServing, per_100g: per100,
    portions: portions?.length ? portions : [{ label: cpSlice(servingLabel, 60), grams: servingG }],
    image_url: imageUrl, barcode, data_source: "database",
  };
}

async function getJson(url: string, params: [string, string][], timeoutMs = TIMEOUT_MS): Promise<{ status: number; data: any }> {
  const u = new URL(url);
  for (const [k, v] of params) u.searchParams.append(k, v);
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
  return { status: r.status, data: r.ok ? await r.json() : null };
}
const ok = (r: { status: number; data: any }, what: string) => {
  if (r.status >= 400) throw new Error(`${what} HTTP ${r.status}`);
  return r.data;
};

/** First candidate that reads like a product name: Open Food Facts sometimes stores the barcode or a placeholder as the name. */
export function realName(...cands: unknown[]): string | null {
  for (const c of cands) if (typeof c === "string" && c.trim().length >= 2 && !/^[\d\s\-_.#]+$/.test(c.trim())) return c.trim();
  return null;
}

const usdaNutrients = (f: any): Per => {
  const n: Record<string, unknown> = {};
  for (const x of f?.foodNutrients ?? []) n[String(x?.nutrientId)] = x?.value;
  // Foundation foods often publish energy only as Atwater (2048/2047) rather than nutrient 1008.
  const kcal = n["1008"] || n["2048"] || n["2047"];
  return {
    calories: pnum(kcal), protein_g: pnum(n["1003"]), carbs_g: pnum(n["1005"]), fat_g: pnum(n["1004"]),
    fiber_g: pnum(n["1079"]), sugar_g: pnum(n["2000"]), sodium_mg: pnum(n["1093"]),
  };
};

/** Python str.isupper(): at least one cased character and no lowercase ones. */
const isUpper = (s: string) => s !== s.toLowerCase() && s === s.toUpperCase();

/** Label serving size from a USDA (Branded) food: grams + a household label that always shows the weight. */
export function usdaServing(f: any): [number, string] | null {
  if (!f?.servingSize) return null;
  let g = Number(f.servingSize);
  const unit = String(f.servingSizeUnit || "g").toLowerCase();
  if (unit === "oz") g *= 28.35;
  if (!(g >= 1 && g <= 2000)) return null;
  let house = String(f.householdServingFullText || "").trim().replace(/\bONZ\b/gi, "oz").replace(/\bGRM\b/gi, "g");
  if (isUpper(house)) house = house.toLowerCase();
  if (["none", "n/a", "na", "-"].includes(house.toLowerCase())) house = "";
  const hasG = /\d\s*(g|oz|ml)\b/i.test(house);
  return [pyRound(g, 1), hasG ? house : house ? `${house} (${pyRound(g)} g)` : `${pyRound(g)} g`];
}

// Household portions (USDA foodPortions). Search results only carry per-100 g nutrients, so details are fetched (and
// cached in usda_portions) and the most natural everyday portion becomes the default; 100 g is the last resort.
const SKIP_PORTION = ["nlea serving", "racc", "quantity not specified", "guideline amount"];
const PORTION_PRIORITY = ["medium", "slice", "piece", "egg", "whole", "breast", "fillet", "patty", "cup", "large", "small", "tbsp", "tablespoon", "oz", "serving"];

export function portionLabel(p: any): string | null {
  const amount = p?.amount || 1;
  const unit = String(p?.measureUnit?.name || "").trim();
  const mod = String(p?.modifier || p?.portionDescription || "").replace(/\s*\([^)]*\)/g, "").replace(/^[ ,]+|[ ,]+$/g, "");
  const text = (["undetermined", ""].includes(unit.toLowerCase()) ? mod
    : unit + (mod && !["whole", "whole without shell"].includes(mod.toLowerCase()) ? `, ${mod}` : "")).replace(/^[ ,]+|[ ,]+$/g, "");
  if (!text || SKIP_PORTION.some(k => text.toLowerCase().includes(k))) return null;
  return cpSlice(`${pyG(Number(amount))} ${text}`, 60);
}

export function usdaPortions(food: any, description = ""): Portion[] {
  const out: Portion[] = [];
  const seen = new Set<string>();
  const sorted = [...(food?.foodPortions ?? [])].sort((a, b) => (a?.sequenceNumber || 99) - (b?.sequenceNumber || 99));
  for (const p of sorted) {
    const g = Number(p?.gramWeight);
    const label = portionLabel(p);
    if (!p?.gramWeight || !(g > 0) || !label || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push({ label, grams: pyRound(g, 1) });
  }
  const desc = description.toLowerCase();
  // Foundation egg entries are described as "Large" but the portion is just "1 egg": surface the size in the label.
  if (desc.includes("egg") && out.length && out[0].label.toLowerCase() === "1 egg")
    for (const size of ["jumbo", "extra large", "large", "medium", "small"]) if (desc.includes(size)) { out[0].label = `1 ${size} egg`; break; }
  return out.slice(0, 6);
}

export function defaultPortion(portions: Portion[]): Portion | null {
  if (!portions.length) return null;
  for (const key of PORTION_PRIORITY) for (const p of portions) if (p.label.toLowerCase().includes(key)) return p;
  return portions[0];
}

/** Portion cache (usda_portions); replaceable so food search works without a database in unit tests. */
export type PortionCache = { get(ids: number[]): Promise<Map<number, Portion[]>>; put(id: number, portions: Portion[]): Promise<void> };
const noCache: PortionCache = { get: async () => new Map(), put: async () => {} };

async function usdaPortionsFor(ids: number[]): Promise<Map<number, Portion[] | null>> {
  const out = new Map<number, Portion[] | null>();
  await Promise.all(ids.map(async fid => {
    try {
      const r = await getJson(`https://api.nal.usda.gov/fdc/v1/food/${fid}`, [["api_key", USDA_API_KEY()], ["format", "full"], ["nutrients", "1008"]], 6_000);
      const full = ok(r, "USDA food");
      out.set(fid, usdaPortions(full, String(full?.description || "")));
    } catch { out.set(fid, null); }
  }));
  return out;
}

async function usdaSearchRaw(q: string): Promise<any[]> {
  let last: unknown = new Error("usda");
  for (let attempt = 0; attempt < 3; attempt++) { // transient connection hiccups are common; one retry usually lands
    try {
      return ok(await getJson("https://api.nal.usda.gov/fdc/v1/foods/search", [
        ["api_key", USDA_API_KEY()], ["query", q], ["pageSize", "15"],
        ["dataType", "Foundation"], ["dataType", "SR Legacy"], ["dataType", "Branded"],
      ]), "USDA")?.foods ?? [];
    } catch (e) {
      last = e;
      if (/HTTP \d/.test(String((e as Error)?.message))) throw e; // an HTTP answer isn't a connection problem
      await new Promise(res => setTimeout(res, 400 * (attempt + 1)));
    }
  }
  throw last;
}

export async function usdaSearch(q: string, cache: PortionCache = noCache): Promise<FoodItem[]> {
  const foods = await usdaSearchRaw(q);
  const genericIds: number[] = foods.filter(f => f?.dataType !== "Branded" && f?.fdcId).map(f => Number(f.fdcId));
  const portionsById = new Map<number, Portion[]>();
  if (genericIds.length) {
    for (const [k, p] of await cache.get(genericIds).catch(() => new Map<number, Portion[]>())) portionsById.set(k, p);
    const missing = genericIds.filter(i => !portionsById.has(i));
    if (missing.length) for (const [fid, portions] of await usdaPortionsFor(missing)) {
      if (portions === null) continue; // transient failure: no cache write, falls back to 100 g this time
      portionsById.set(fid, portions);
      await cache.put(fid, portions).catch(() => {});
    }
  }
  const out: FoodItem[] = [];
  for (const f of foods) {
    let portions = [...(portionsById.get(Number(f.fdcId)) ?? [])];
    const def = defaultPortion(portions);
    let servingG: number, label: string;
    if (def) {
      [servingG, label] = [def.grams, def.label];
      portions = [def, ...portions.filter(p => p !== def)]; // default first, so the editor chips match the result
    } else [servingG, label] = usdaServing(f) ?? [100.0, "100 g"];
    const name = realName(pyTitle(String(f.description ?? "")));
    if (!name) continue;
    out.push(normalize("usda", String(f.fdcId ?? "None"), name, f.brandOwner || f.brandName, label, servingG, usdaNutrients(f), null, null, portions));
  }
  // Generic staples with a real household portion first (raw/whole before dried/powdered/baby food), then generic
  // 100 g entries, then branded products.
  const ql = q.toLowerCase();
  const processed = ["dried", "dehydrated", "powder", "babyfood", "juice", "canned", "frozen", "baby food"];
  const rank = (i: FoodItem): boolean[] => {
    const nm = i.name.toLowerCase();
    const part = ["white", "yolk", "skin only", "peel"].some(w => nm.includes(w)) && !["white", "yolk", "skin", "peel"].some(w => ql.includes(w));
    return [i.brand !== null, i.serving_label === "100 g", !nm.startsWith(ql.slice(0, 4)), processed.some(w => nm.includes(w)), part, !nm.includes("raw"), i.per_serving.calories <= 0];
  };
  const keyed = out.map((item, idx) => ({ item, idx, k: rank(item) }));
  keyed.sort((a, b) => { for (let j = 0; j < a.k.length; j++) if (a.k[j] !== b.k[j]) return Number(a.k[j]) - Number(b.k[j]); return a.idx - b.idx; });
  return keyed.map(x => x.item);
}

/** Best-effort serving size from Open Food Facts: serving_quantity, else the free-text serving_size ("2 cookies (28g)"),
 *  else per-serving nutriments; 100 g only when nothing is usable. */
export function offServing(p: Record<string, any>, n: Record<string, any>): [number, string] {
  let label = String(p.serving_size || "").trim();
  let g = pnum(p.serving_quantity, 0);
  const unit = String(p.serving_quantity_unit || "").toLowerCase();
  if (g && unit === "oz") g *= 28.35;
  if (!g && label) {
    const m = label.match(/(\d+(?:[.,]\d+)?)\s*(g|gr|grams?|ml|mls?|oz|fl\.? ?oz)\b/i);
    if (m) {
      g = Number(m[1].replace(",", "."));
      if (/^(oz|fl)/i.test(m[2])) g *= 28.35;
    }
  }
  if (!g) {
    const kcalS = pnum(n["energy-kcal_serving"], 0), kcal100 = pnum(n["energy-kcal_100g"], 0);
    if (kcalS && kcal100) {
      const derived = (kcalS / kcal100) * 100;
      if (derived >= 3 && derived <= 600) { g = derived; label = label || `1 serving (${pyRound(g)} g)`; }
    }
  }
  if (!g || !(g >= 1 && g <= 2000)) return [100.0, "100 g"];
  g = pyRound(g, 1);
  return [g, label || `${pyRound(g)} g`];
}

export function offProductToItem(p: Record<string, any>): FoodItem | null {
  const n = p.nutriments || {};
  const name = realName(p.product_name, p.product_name_en, p.generic_name, p.abbreviated_product_name);
  if (!name) return null;
  const per100: Per = {
    calories: pnum(n["energy-kcal_100g"]), protein_g: pnum(n.proteins_100g), carbs_g: pnum(n.carbohydrates_100g),
    fat_g: pnum(n.fat_100g), fiber_g: pnum(n.fiber_100g), sugar_g: pnum(n.sugars_100g),
    sodium_mg: pnum(Number(n.sodium_100g || 0) * 1000),
  };
  const [servingG, label] = offServing(p, n);
  let brands = p.brands;
  if (Array.isArray(brands)) brands = brands.join(", ");
  const code = p.code == null ? "None" : String(p.code);
  return normalize("openfoodfacts", code, name, brands, label, servingG, per100, p.image_front_small_url ?? null, p.code ? String(p.code) : "");
}

const OFF_FIELDS = "code,product_name,product_name_en,generic_name,abbreviated_product_name,brands,serving_size,serving_quantity,serving_quantity_unit,nutriments,image_front_small_url";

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

// --- barcodes ---------------------------------------------------------------------------------------------------
/** Well-formed but impossible codes (e.g. 000000000000) can't be a real product. */
export const plausibleBarcode = (code: string) => code.length >= 6 && code.length <= 14 && new Set(code).size > 1;

/** Scanners report the same label as UPC-A (12), EAN-13 (leading 0) or GTIN-14; try each spelling. */
export function barcodeVariants(code: string): string[] {
  const out = [code];
  if (code.length === 13 && code.startsWith("0")) out.push(code.slice(1));
  if (code.length === 12) out.push("0" + code);
  if (code.length === 14 && code.startsWith("0")) { out.push(code.slice(1)); out.push(code.startsWith("00") ? code.slice(2) : code.slice(1)); }
  if (code.length === 8) out.push(code.padStart(13, "0")); // EAN-8 / UPC-E: OFF indexes both as typed
  return [...new Set(out)];
}

/** USDA Branded Foods entry for a UPC/EAN (label name + serving size); fills gaps in Open Food Facts data. */
async function usdaBrandedForUpc(code: string): Promise<any | null> {
  const key = USDA_API_KEY();
  if (!key || key === "DEMO_KEY" || !plausibleBarcode(code)) return null;
  for (const q of [...new Set([code, code.replace(/^0+/, ""), code.padStart(13, "0"), code.padStart(14, "0")])]) {
    if (q.length < 6) continue; // a short GTIN filter would make USDA return an arbitrary product
    try {
      const r = await getJson("https://api.nal.usda.gov/fdc/v1/foods/search", [["api_key", key], ["query", `gtinUpc:${q}`], ["dataType", "Branded"], ["pageSize", "1"]], 8_000);
      const f = (ok(r, "USDA UPC")?.foods ?? [])[0];
      if (f) return f;
    } catch { continue; }
  }
  return null;
}

/** Whole product from USDA Branded when Open Food Facts has never heard of the barcode (common for US store brands). */
async function usdaItemForUpc(code: string): Promise<FoodItem | null> {
  const f = await usdaBrandedForUpc(code);
  if (!f) return null;
  const per100 = usdaNutrients({ foodNutrients: (f.foodNutrients ?? []).filter((x: any) => [1008, 1003, 1005, 1004, 1079, 2000, 1093].includes(Number(x?.nutrientId))) });
  const name = realName(pyTitle(String(f.description || "")));
  if (!name || (per100.calories <= 0 && per100.protein_g <= 0 && per100.carbs_g <= 0 && per100.fat_g <= 0)) return null;
  const [servingG, label] = usdaServing(f) ?? [100.0, "100 g"];
  return normalize("usda", String(f.fdcId), name, f.brandOwner || f.brandName, label, servingG, per100, null, code);
}

export async function offBarcode(code: string): Promise<FoodItem | null> {
  let data: any = null;
  for (const variant of barcodeVariants(code)) {
    const r = await getJson(`https://world.openfoodfacts.org/api/v2/product/${variant}`, [["fields", OFF_FIELDS]]);
    if (r.status === 404) continue;
    const body = ok(r, "OFF barcode");
    if (body?.status === 1 && body?.product) { data = body; break; }
  }
  if (!data) return usdaItemForUpc(code);
  const p = data.product;
  let item = offProductToItem(p);
  const nameMissing = item === null && Boolean(p.nutriments);
  if (item === null && !nameMissing) return null;
  if (nameMissing || item!.serving_label === "100 g") {
    // OFF is missing the name and/or serving: fill from the USDA label database before settling for less.
    const f = await usdaBrandedForUpc(code);
    if (nameMissing) {
      const name = f ? realName(pyTitle(String(f.description || ""))) : null;
      if (!name) return null;
      item = offProductToItem({ ...p, product_name: name });
      if (!item) return null;
      item.brand = item.brand || cleanBrand(String(f.brandOwner || f.brandName || "").split(",")[0].trim() || null);
    }
    const serving = f ? usdaServing(f) : null;
    if (serving && item!.serving_label === "100 g")
      item = normalize(item!.provider, item!.provider_id, item!.name, item!.brand, serving[1], serving[0], item!.per_100g, item!.image_url, item!.barcode);
  }
  return item;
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
