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

function normalize(provider: string, pid: string, name: string, brand: string | null | undefined, servingLabel: string,
  servingG: number, per100: Per, imageUrl: string | null, barcode: string | null = null): FoodItem {
  const f = servingG / 100;
  const perServing = Object.fromEntries(Object.entries(per100).map(([k, v]) => [k, pyRound(v * f, 1)])) as Per;
  perServing.calories = pyInt(pyRound(perServing.calories));
  return {
    provider, provider_id: pid, name: cpSlice(name, 100), brand: (brand || "").split(",")[0].trim() || null,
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
