import { clearToken, getToken, saveToken } from "./auth-storage";
import { publishBuddyReaction } from "./buddy-events";
import { publishAchievements } from "./achievement-events";

const BASE = process.env.EXPO_PUBLIC_BACKEND_URL as string;
const TZ_OFFSET = String(new Date().getTimezoneOffset());

let entitlementSync: (() => Promise<void>) | null = null;
export function registerEntitlementSync(sync: () => Promise<void>) {
  entitlementSync = sync;
  return () => { if (entitlementSync === sync) entitlementSync = null; };
}
const needsEntitlement = (path: string) => ["/ai/feed-me", "/food/suggestion", "/food/photo/analyze", "/food/describe", "/me/usage", "/buddy/cosmetics", "/buddy/equip", "/saved-meals"].includes(path.split("?")[0]);

export type Targets = { calories: number; protein_g: number; carbs_g: number; fat_g: number; water_ml: number };
export type TargetPreview = Targets & { rationale?: string[]; fiber_g?: number; warnings?: string[]; sources?: { id: string; title: string; url: string }[]; reference_weight_kg?: number; protein_g_per_kg?: number; macro_calories?: number; baseline_calories?: number; baseline_protein_g?: number; protein_energy_percent?: number };
export type Profile = {
  goal?: "lose" | "maintain" | "gain" | "improve"; age?: number; height_cm?: number; weight_kg?: number;
  goal_weight_kg?: number; sex?: "male" | "female" | "unspecified"; activity_level?: string;
  pace_lb_per_week?: number; diet?: string | null; allergies?: string[]; units?: "imperial" | "metric"; start_weight_kg?: number;
};
export type Equipped = { skin: string; hat: string; glasses: string; accessory: string; outfit: string; background: string; shape: string; shoes: string; effect: string };
export type LegalStatus = { terms_version: string | null; privacy_version: string | null; accepted_at: string | null; current_terms_version: string; current_privacy_version: string; update_required: boolean };
export type PublicUser = {
  id: string; email: string; auth_providers?: ("apple" | "google")[]; has_password?: boolean; name: string; username: string; plan: "free" | "premium"; nom_name: string; legal: LegalStatus; premium_grace?: boolean; exercise_adds_calories: boolean;
  onboarding_complete: boolean; profile: Profile; targets: Targets; streak_days: number; longest_streak: number; targets_rationale?: string[]; streak_freeze?: StreakFreeze; level?: number; leveled_today?: boolean;
  buddy: { equipped: Equipped }; unlocked_cosmetics: string[]; achievements: { id: string; unlocked_at: string }[];
  notifications: Record<string, boolean>; privacy: Record<string, boolean>; macro_mode?: "auto" | "manual";
};
export type Meal = "breakfast" | "lunch" | "dinner" | "snacks";
export type AiItem = { name: string; serving_label: string; calories: number; protein_g: number; carbs_g: number; fat_g: number; quantity: number; data_source: "ai_estimate" };
export type FoodEntry = {
  id: string; name: string; brand: string | null; meal: Meal; serving_label: string; quantity: number;
  calories: number; protein_g: number; carbs_g: number; fat_g: number; fiber_g?: number | null; sugar_g?: number | null; sodium_mg?: number | null;
  source: string; data_source: "database" | "ai_estimate" | "user"; user_corrected?: boolean; image_path: string | null; logged_at: string;
  // AI-logged meals: the detected foods (per-serving values × quantity). Entry totals are derived from these.
  ingredients?: AiItem[] | null; scan_id?: string | null;
};
export type FoodDay = { date: string; meals: Record<Meal, FoodEntry[]>; totals: { calories: number; protein_g: number; carbs_g: number; fat_g: number }; count: number };
export type FoodItemIn = {
  name: string; calories: number; protein_g?: number; carbs_g?: number; fat_g?: number; fiber_g?: number | null; sugar_g?: number | null; sodium_mg?: number | null;
  brand?: string | null; serving_label?: string; quantity?: number; meal?: Meal; source?: string; data_source?: string;
  barcode?: string | null; provider?: string | null; provider_id?: string | null; image_path?: string | null; logged_date?: string;
};
export type BuddyState = "neutral" | "doing_well" | "excellent" | "tired" | "celebrating" | "needs_hydration" | "needs_protein" | "full";
export type BuddyReaction = { id: string; date: string; kind: string; direction: "improved" | "worsened" | "noted"; change: number; message: string; summary: DaySummary };
export type ExerciseLevel = { key: string; met: number; label: string; display: string };
export type ExerciseActivity = { key: string; name: string; default: string; levels: ExerciseLevel[] };
export type ExerciseEntry = { id: string; activity: string; duration_min: number; calories_burned: number | null; activity_key: string | null; intensity: string | null; intensity_display: string | null; met: number | null; details: string | null; source: "manual" | "ai"; user_corrected: boolean; logged_at: string };
export type ExerciseIn = { activity: string; duration_min: number; calories_burned: number | null; activity_key?: string | null; intensity?: string | null; met?: number | null; details?: string | null; source?: "manual" | "ai"; user_corrected?: boolean };
export type ExerciseParse = { activity: string; activity_key: string; intensity: string; intensity_label: string; met: number; duration_min: number | null; needs_duration: boolean; needs_weight: boolean; distance_km: number | null; details: string; weight_kg: number | null; calories_burned: number | null; assumptions: string[]; method: string; levels: ExerciseLevel[] };
export type MoodOption = { id: string; label: string; icon: string };
export type MoodCheckin = { id: string; date: string; states: string[]; text: string | null; interpreted: string[]; method: string | null; created_at: string; updated_at: string };
export type LegalDoc = { title: string; version: string; effective: string; intro: string; sections: { h: string; p: string[] }[] };
export type DaySummary = {
  date: string; calories_in: number; calories_burned: number; protein_g: number; carbs_g: number; fat_g: number; water_ml: number;
  entries: number; meals_logged: number; targets: Targets; nutrition_score: number; day_label: string; moods?: string[];
  exercise_adds_calories: boolean; exercise_adjustment: number; base_calorie_goal: number; adjusted_calorie_goal: number; calories_remaining: number; exercise_sessions: number; nom?: import("./nom-state").NomState;
  buddy: { state: BuddyState; headline: string; message: string; nom?: import("./nom-state").NomState }; streak_days?: number; streak_freeze?: StreakFreeze; level?: number; leveled_today?: boolean; score_explanation?: string;
};
export type DbFood = {
  provider: string; provider_id: string; name: string; brand: string | null; serving_label: string; serving_g: number;
  per_serving: { calories: number; protein_g: number; carbs_g: number; fat_g: number; fiber_g?: number; sugar_g?: number; sodium_mg?: number };
  per_100g: DbFood["per_serving"]; image_url: string | null; barcode: string | null; data_source: "database";
  // Household portions (default first) — e.g. "1 large egg" 50.3 g, "1 cup, sliced" 150 g. Absent/one entry = label only.
  portions?: { label: string; grams: number }[] | null;
};
export type CosmeticAchievement = { id: string; name: string; requirement: string; progress?: { value: number; threshold: number; pct: number } };
export type Cosmetic = { id: string; name: string; category: string; asset: string; premium_required: boolean; unlock_type: string; sort_order: number; available: boolean; owned: boolean; achievement?: CosmeticAchievement | null; legendary?: boolean };
export type Achievement = { id: string; name: string; description: string; icon: string; group: string; unlocked: boolean; unlocked_at: string | null; reward_name: string | null; progress: { value: number; threshold: number; pct: number } };
export type Ingredient = { item: string; amount: string };
export type Suggestion = { name: string; description: string; reason: string; calories: number; protein_g: number; carbs_g: number; fat_g: number; servings?: number; ingredients?: Ingredient[]; recipe: string[] };
export type SavedMeal = Suggestion & { id: string; times_logged: number; created_at: string };
export type StreakFreeze = { available: boolean; used_on: string | null; resets_in_days: number; total_used: number };
export type SocialUser = { id: string; username: string; name: string; buddy: { equipped: Equipped }; streak_days: number | null; achievements_count: number | null; relationship?: "friends" | "incoming" | "outgoing" | null; request_id?: string | null };
export type ReactionType = "high_five" | "nice" | "fire";
export type SocialPost = { id: string; kind: string; text: string; meta: Record<string, unknown>; created_at: string; author: SocialUser; reactions: Record<ReactionType, number>; my_reaction: ReactionType | null; is_mine: boolean };
export type ProgressData = {
  range_days: number; series: { date: string; calories: number; protein_g: number; water_ml: number; burned: number; entries: number; weight_kg: number | null }[];
  targets: Targets; avg_calories: number; avg_protein_g: number; protein_pct: number; avg_water_ml: number; days_logged: number; days_in_range: number; days_with_known_goal: number; consistency_tolerance_kcal: number; exercise_adds_calories: boolean; consistency_note: string;
  weight_start_kg: number | null; weight_end_kg: number | null; weight_history: { date: string; weight_kg: number; is_start?: boolean }[]; streak_days: number; longest_streak: number; goal_weight_kg: number | null;
};

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const REQUEST_TIMEOUT_MS = 60_000;
const OFFLINE_MSG = "You appear to be offline. Check your connection and try again.";
const TIMEOUT_MSG = "That took too long. Check your connection and try again.";
const genericMsg = (status: number) => status >= 500 ? "Our servers are busy right now. Try again in a moment." : "Something went wrong. Please try again.";

/** Parses a response body defensively. Only trusts JSON when the server says it's JSON; anything else (proxy HTML error
 *  pages, empty bodies, truncated JSON) is logged for debugging and never surfaced to the user. */
function parseBody(r: Response, text: string, path: string): { data: any; valid: boolean } {
  const ct = r.headers.get("content-type") ?? "";
  if (!text) return { data: {}, valid: r.ok };
  if (ct.includes("application/json")) {
    try { return { data: JSON.parse(text), valid: true }; } catch { /* fall through */ }
  }
  console.warn(`[api] ${r.status} non-JSON response from ${path} (${ct || "no content-type"}): ${text.slice(0, 120).replace(/\s+/g, " ")}`);
  return { data: {}, valid: false };
}

async function request<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  // Finish subscription verification before starting a gated request.
  if (needsEntitlement(path) && entitlementSync) {
    try { await entitlementSync(); }
    catch (error) {
      // The server independently verifies access. A billing outage must not block free features.
      if (!(error instanceof ApiError) || error.status !== 503) throw error;
    }
  }
  const token = await getToken();
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  headers.set("X-TZ-Offset", TZ_OFFSET);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let r: Response;
  let text: string;
  try {
    r = await fetch(`${BASE}/api${path}`, { ...init, headers, signal: controller.signal });
    text = await r.text();
  } catch (e: any) {
    const timedOut = e?.name === "AbortError";
    console.warn(`[api] ${timedOut ? "timeout" : "network error"} on ${path}: ${e?.message ?? e}`);
    throw new ApiError(0, timedOut ? TIMEOUT_MSG : OFFLINE_MSG);
  } finally {
    clearTimeout(timer);
  }
  const { data, valid } = parseBody(r, text, path);
  if (!r.ok) {
    // A request started before login must never clear a newly issued session.
    if (r.status === 401 && token && await getToken() === token) await clearToken();
    const detail = valid && typeof data.detail === "string" && !data.detail.trimStart().startsWith("<") ? data.detail
      : valid && Array.isArray(data.detail) ? data.detail[0]?.msg ?? "Invalid input"
      : genericMsg(r.status);
    if (!valid || typeof data.detail !== "string") console.warn(`[api] ${r.status} from ${path}`);
    throw new ApiError(r.status, detail);
  }
  if (!valid) throw new ApiError(r.status, genericMsg(500));
  if (data.buddy_reaction && token === await getToken()) publishBuddyReaction(data.buddy_reaction);
  // Only write endpoints return `unlocked` (the backend computes *newly* earned badges), so this never fires on reads/refresh.
  if (Array.isArray(data.unlocked) && data.unlocked.length && token === await getToken()) publishAchievements(data.unlocked);
  return data as T;
}

const json = (body: unknown) => JSON.stringify(body);

export const api = {
  signup: (email: string, password: string, name: string, invite_code?: string) => request<{ access_token: string; user: PublicUser }>("/auth/signup", { method: "POST", body: json({ email, password, name, invite_code: invite_code || undefined, accept_terms: true }) }),
  appleLogin: (identity_token: string, authorization_code: string | null, full_name: string | null) => request<{ access_token: string; user: PublicUser; created: boolean }>("/auth/apple", { method: "POST", body: json({ identity_token, authorization_code, full_name, accept_terms: true }) }),
  login: (email: string, password: string) => request<{ access_token: string; user: PublicUser }>("/auth/login", { method: "POST", body: json({ email, password }) }),
  forgotPassword: (email: string) => request<{ message: string }>("/auth/forgot-password", { method: "POST", body: json({ email }) }),
  resetPassword: (email: string, code: string, password: string) => request<{ message: string }>("/auth/reset-password", { method: "POST", body: json({ email, code, password }) }),
  me: () => request<PublicUser>("/auth/me"),
  usage: () => request<Record<string, { used: number; limit: number | null }>>("/me/usage"),
  updateMe: (payload: { name?: string; username?: string; nom_name?: string; exercise_adds_calories?: boolean; profile?: Profile; targets?: Partial<Targets>; auto_macros?: boolean }) => request<PublicUser>("/me", { method: "PATCH", body: json(payload) }),
  onboarding: (profile: Profile, name?: string) => request<PublicUser>("/me/onboarding", { method: "POST", body: json({ profile, name }) }),
  previewTargets: (profile: Profile, calories?: number) => request<TargetPreview>("/me/targets/preview", { method: "POST", body: json({ ...profile, calories }) }),
  updateNotifications: (prefs: Record<string, boolean>) => request<Record<string, boolean>>("/me/notifications", { method: "PATCH", body: json(prefs) }),
  unregisterPush: () => request<{ status: string }>("/register-push", { method: "DELETE" }),
  updatePrivacy: (prefs: Record<string, boolean>) => request<Record<string, boolean>>("/me/privacy", { method: "PATCH", body: json(prefs) }),
  syncEntitlement: (force = false) => request<PublicUser>("/me/entitlement", { method: "POST", body: json({ force }) }),
  deleteAccount: () => request("/me", { method: "DELETE" }),
  legalDoc: (doc: "terms" | "privacy") => request<LegalDoc>(`/legal/${doc}`),
  acceptLegal: () => request<LegalStatus>("/me/legal/accept", { method: "POST" }),
  moodToday: () => request<{ checkin: MoodCheckin | null; options: MoodOption[] }>("/mood/today"),
  moodCheckin: (states: string[], text?: string) => request<{ checkin: MoodCheckin; unmatched_text: boolean }>("/mood/checkin", { method: "POST", body: json({ states, text: text || undefined }) }),
  clearMood: () => request<{ deleted: boolean }>("/mood/today", { method: "DELETE" }),
  moodHistory: (days = 30) => request<{ items: MoodCheckin[]; counts: Record<string, number>; days: number }>(`/mood/history?days=${days}`),

  foodDay: (date?: string) => request<FoodDay>(`/food${date ? `?date=${date}` : ""}`),
  logFood: (item: FoodItemIn) => request<FoodEntry & { unlocked: Achievement[] }>("/food", { method: "POST", body: json(item) }),
  logFoodBatch: (items: FoodItemIn[], meal?: Meal, image_path?: string | null, scan_id?: string, group?: { title?: string }) => request<{ items: FoodEntry[]; unlocked: Achievement[] }>("/food/batch", { method: "POST", body: json({ items, meal, image_path, scan_id, group: !!group, title: group?.title || undefined }) }),
  editFood: (id: string, patch: Partial<Pick<FoodEntry, "name" | "calories" | "protein_g" | "carbs_g" | "fat_g" | "serving_label" | "quantity" | "meal" | "ingredients">>) => request<FoodEntry>(`/food/${id}`, { method: "PATCH", body: json(patch) }),
  duplicateFood: (id: string, meal?: Meal) => request<FoodEntry>(`/food/${id}/duplicate${meal ? `?meal=${meal}` : ""}`, { method: "POST" }),
  deleteFood: (id: string) => request(`/food/${id}`, { method: "DELETE" }),
  recentFoods: () => request<FoodEntry[]>("/food/recent"),
  food: (id: string) => request<FoodEntry>(`/food/${id}`),
  analyzePhoto: (image_base64: string) => request<{ scan_id: string; title: string; items: AiItem[]; confidence: string; image_path: string | null; suggested_meal: Meal }>("/food/photo/analyze", { method: "POST", body: json({ image_base64 }) }),
  discardPhoto: (scanId: string) => request<{ scan_id: string; refunded: boolean; already_refunded: boolean; usage: { used: number; limit: number | null } }>(`/food/photo/${encodeURIComponent(scanId)}/discard`, { method: "POST" }),
  describeMeal: (text: string) => request<{ title: string; items: AiItem[]; suggested_meal: Meal }>("/food/describe", { method: "POST", body: json({ text }) }),
  searchFood: (q: string) => request<{ results: DbFood[]; providers: string[] }>(`/food/search?q=${encodeURIComponent(q)}`),
  barcode: (code: string) => request<{ product: DbFood }>(`/food/barcode/${encodeURIComponent(code)}`),

  logWater: (amount_ml: number) => request<{ id: string; unlocked: Achievement[] }>("/water", { method: "POST", body: json({ amount_ml }) }),
  removeWater: (amount_ml: number) => request<{ removed_ml: number; water_ml: number }>("/water/remove", { method: "POST", body: json({ amount_ml }) }),
  undoWater: (id: string) => request(`/water/${id}`, { method: "DELETE" }),
  refineAi: (text: string, items: AiItem[], scan_id?: string | null) => request<{ title: string; items: AiItem[]; note: string }>("/food/ai/refine", { method: "POST", body: json({ text, items, scan_id: scan_id ?? null }) }),
  waterToday: () => request<{ id: string; amount_ml: number; logged_at: string }[]>("/water"),
  logWeight: (weight_kg: number) => request("/weight", { method: "POST", body: json({ weight_kg }) }),
  logExercise: (payload: ExerciseIn) => request<ExerciseEntry & { buddy_reaction?: BuddyReaction; unlocked?: any[] }>("/exercise", { method: "POST", body: json(payload) }),
  parseExercise: (text: string) => request<ExerciseParse>("/exercise/parse", { method: "POST", body: json({ text }) }),
  estimateExercise: (activity_key: string, intensity: string | null, duration_min: number) => request<{ activity_key: string; intensity: string; intensity_label: string; met: number; weight_kg: number | null; needs_weight: boolean; calories_burned: number | null }>("/exercise/estimate", { method: "POST", body: json({ activity_key, intensity, duration_min }) }),
  exerciseCatalog: () => request<{ activities: ExerciseActivity[] }>("/exercise/catalog"),
  exerciseList: (date?: string) => request<{ items: ExerciseEntry[]; total_burned: number }>(`/exercise${date ? `?date=${date}` : ""}`),
  editExercise: (id: string, patch: Partial<Pick<ExerciseEntry, "activity" | "duration_min" | "calories_burned" | "intensity" | "details">>) => request<ExerciseEntry & { buddy_reaction?: BuddyReaction }>(`/exercise/${id}`, { method: "PATCH", body: json(patch) }),
  deleteExercise: (id: string) => request<{ deleted: boolean; buddy_reaction?: BuddyReaction }>(`/exercise/${id}`, { method: "DELETE" }),

  summaryToday: () => request<DaySummary>("/summary/today"),
  summaryHistory: (days = 7) => request<DaySummary[]>(`/summary/history?days=${days}`),
  progress: (range: 7 | 30 | 90 | 365) => request<ProgressData>(`/progress?range=${range}`),
  savedMeals: () => request<{ items: SavedMeal[] }>("/saved-meals"),
  saveMeal: (m: Suggestion) => request<SavedMeal>("/saved-meals", { method: "POST", body: json({ ...m, servings: m.servings ?? 1, ingredients: m.ingredients ?? [] }) }),
  deleteSavedMeal: (id: string) => request<{ deleted: boolean }>(`/saved-meals/${id}`, { method: "DELETE" }),
  logSavedMeal: (id: string, meal?: Meal) => request<{ entry: FoodEntry; unlocked: Achievement[] }>(`/saved-meals/${id}/log`, { method: "POST", body: json({ meal }) }),
  // social
  searchUsers: (q: string) => request<{ results: SocialUser[] }>(`/social/users/search?q=${encodeURIComponent(q)}`),
  friends: () => request<{ friends: SocialUser[]; incoming: SocialUser[]; outgoing: SocialUser[] }>("/social/friends"),
  sendFriendRequest: (username: string) => request<{ status: string; request_id: string }>("/social/friends/request", { method: "POST", body: json({ username }) }),
  acceptFriend: (requestId: string) => request<{ status: string }>(`/social/friends/${requestId}/accept`, { method: "POST" }),
  removeFriend: (requestId: string) => request<{ deleted: boolean }>(`/social/friends/${requestId}`, { method: "DELETE" }),
  blockUser: (userId: string) => request<{ blocked: boolean }>("/social/block", { method: "POST", body: json({ user_id: userId }) }),
  invite: () => request<{ code: string; url: string | null; friends_joined: number }>("/social/invite"),
  redeemInvite: (code: string) => request<{ connected: boolean }>("/social/invite/redeem", { method: "POST", body: json({ code }) }),
  feed: (cursor?: string | null) => request<{ items: SocialPost[]; next_cursor: string | null; friends_count: number }>(`/social/feed${cursor ? `?cursor=${cursor}` : ""}`),
  react: (postId: string, type: ReactionType) => request<{ my_reaction: ReactionType | null }>(`/social/posts/${postId}/react`, { method: "POST", body: json({ type }) }),
  buddies: () => request<{ me: SocialUser; friends: SocialUser[] }>("/social/buddies"),
  devAdvanceDay: () => request<{ ok: boolean; today: string; streak_days: number; level: number }>("/dev/advance-day", { method: "POST" }),
  feedMe: (exclude: string[] = []) => request<{ remaining: Targets; suggestions: Suggestion[] }>("/ai/feed-me", { method: "POST", body: json({ exclude: exclude.slice(-12) }) }),
  // Logging a Feed-Me idea is what counts toward the free meal-recommendation allowance (server-gated); browsing is free.
  logSuggestion: (payload: { name: string; calories: number; protein_g: number; carbs_g: number; fat_g: number; serving_label: string; meal: Meal }) => request<FoodEntry & { unlocked?: any[] }>("/food/suggestion", { method: "POST", body: json(payload) }),

  cosmetics: () => request<{ items: Cosmetic[]; equipped: Equipped; categories: string[] }>("/buddy/cosmetics"),
  equip: (category: string, cosmetic_id: string) => request<{ equipped: Equipped }>("/buddy/equip", { method: "POST", body: json({ category, cosmetic_id }) }),
  achievements: () => request<{ achievements: Achievement[]; unlocked_count: number; total: number }>("/achievements"),
  sendEvents: (events: { name: string; props?: Record<string, unknown>; ts: number }[]) => request("/analytics/events", { method: "POST", body: json({ events }) }),
};

export const fileUrl = (path: string, token?: string | null) => `${BASE}/api/files/${path}${token ? `?token=${encodeURIComponent(token)}` : ""}`;
export async function saveAuthToken(t: string) { await saveToken(t); }
export async function clearAuthToken() { await clearToken(); }
export async function getAuthToken() { return await getToken(); }
