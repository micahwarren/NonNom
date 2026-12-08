// Account + profile routes (ported from routes_auth.py). Sign up / log in / passwords are Supabase Auth now,
// so /auth/signup and /auth/login are gone; everything else keeps the same paths, inputs and responses.
import { HttpError, json, newId, nowUtc, pyRound, sql, supabaseAdmin, log } from "../core";
import { del, get, invalid, patch, post, v } from "../router";
import { DEFAULT_NOTIFICATIONS, DEFAULT_PRIVACY, reloadUser, type User } from "../auth";
import { publicUser } from "../publicUser";
import { aiUsageToday } from "../aiUsage";
import { computeTargets, userTargets } from "../nutrition";
import { MacroInputError, recommendMacros } from "../macroTargets";
import { removeObjects } from "../storage";
import { premiumFromRevenueCat } from "./billing";

type Body = Record<string, unknown>;
const GOALS = ["lose", "maintain", "gain", "improve"] as const;
const SEXES = ["male", "female", "unspecified"] as const;
const ACTIVITY = ["sedentary", "light", "moderate", "active", "very_active"] as const;
const UNITS = ["imperial", "metric"] as const;

/** ProfileIn. Returns only the keys that were sent (explicit nulls included, like pydantic's exclude_unset). */
function parseProfile(b: Body): Record<string, any> {
  const out: Record<string, any> = {};
  const set = (k: string, val: unknown) => { if (k in b) out[k] = val ?? null; };
  set("goal", v.optOneOf(b, "goal", GOALS));
  set("age", v.optNum(b, "age", { int: true, min: 13, max: 110 }));
  set("height_cm", v.optNum(b, "height_cm", { min: 100, max: 250 }));
  set("weight_kg", v.optNum(b, "weight_kg", { min: 30, max: 350 }));
  set("goal_weight_kg", v.optNum(b, "goal_weight_kg", { min: 30, max: 350 }));
  set("sex", v.optOneOf(b, "sex", SEXES));
  set("activity_level", v.optOneOf(b, "activity_level", ACTIVITY));
  set("pace_lb_per_week", v.optNum(b, "pace_lb_per_week", { min: 0.25, max: 2 }));
  set("diet", v.optStr(b, "diet", { max: 40 }));
  if ("allergies" in b) {
    const a = b.allergies == null ? null : v.list(b, "allergies", { max: 20 });
    if (a && a.some(x => typeof x !== "string" || x.length > 40)) invalid("allergies", "Input should be a short string");
    out.allergies = a;
  }
  set("units", v.optOneOf(b, "units", UNITS));
  return out;
}
const withoutNulls = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== null && x !== undefined));

function parseTargets(b: Body) {
  return withoutNulls({
    calories: v.optNum(b, "calories", { int: true, min: 1000, max: 6000 }),
    protein_g: v.optNum(b, "protein_g", { int: true, min: 20, max: 400 }),
    carbs_g: v.optNum(b, "carbs_g", { int: true, min: 0, max: 1000 }),
    fat_g: v.optNum(b, "fat_g", { int: true, min: 10, max: 300 }),
    water_ml: v.optNum(b, "water_ml", { int: true, min: 500, max: 6000 }),
  });
}

async function save(user: User, updates: Record<string, any>) {
  const jsonCols = new Set(["profile", "targets", "targets_rationale", "notifications", "privacy"]);
  const row = Object.fromEntries(Object.entries(updates).map(([k, x]) => [k, jsonCols.has(k) ? json(x) : x]));
  const db = sql();
  await db`update profiles set ${db(row as never)} where id = ${user.id}`;
}

get("/auth/me", async ({ user, tz }) => publicUser(await user(), tz));

get("/me/usage", async ({ user, tz }) => aiUsageToday(await user(), tz));

patch("/me", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const name = v.optStr(b, "name", { min: 1, max: 60 });
  const username = v.optStr(b, "username", { min: 3, max: 20 });
  const nomName = v.optStr(b, "nom_name", { min: 1, max: 20 });
  const profileIn = v.obj(b, "profile");
  const targetsIn = v.obj(b, "targets");
  const autoMacros = v.optBool(b, "auto_macros");
  const profileReq = profileIn ? withoutNulls(parseProfile(profileIn)) : null;
  const targetsReq = targetsIn ? parseTargets(targetsIn) : null;

  const updates: Record<string, any> = {};
  let weightLog: Record<string, any> | null = null;
  if (name) updates.name = name.trim();
  if (nomName !== undefined) {
    const nn = nomName.replace(/\s+/g, " ").trim();
    if (!/^[A-Za-z0-9 .'\-]{1,20}$/.test(nn)) throw new HttpError(400, "Nom's name can use letters, numbers, spaces, apostrophes and hyphens (up to 20 characters)");
    updates.nom_name = nn;
  }
  if (username) {
    const uname = username.toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(uname)) throw new HttpError(400, "Username can use letters, numbers and underscores only");
    const [clash] = await sql()`select 1 from profiles where username = ${uname} and id <> ${u.id}`;
    if (clash) throw new HttpError(409, "That username is taken");
    updates.username = uname;
  }
  if (profileReq) {
    const old = u.profile || {};
    const prof: Record<string, any> = { ...old, ...profileReq };
    if (prof.weight_kg && !prof.start_weight_kg) prof.start_weight_kg = old.weight_kg || prof.weight_kg;
    if (profileReq.weight_kg && pyRound(profileReq.weight_kg, 2) !== pyRound(old.weight_kg || 0, 2)) {
      // A changed current weight is a real data point for the trend graph.
      weightLog = { id: newId(), user_id: u.id, weight_kg: pyRound(profileReq.weight_kg, 2), logged_at: nowUtc(), source: "profile" };
    }
    updates.profile = prof;
  }
  if (targetsReq) {
    const t: Record<string, number> = { ...userTargets(u), ...targetsReq };
    const explicitMacros = ["protein_g", "carbs_g", "fat_g"].some(k => k in targetsReq);
    const automatic = autoMacros === true || (autoMacros === undefined && "calories" in targetsReq && !explicitMacros);
    if (automatic) {
      let rec;
      try { rec = recommendMacros(updates.profile || u.profile || {}, t.calories); }
      catch (e) { if (e instanceof MacroInputError) throw new HttpError(422, e.message); throw e; }
      for (const k of ["protein_g", "carbs_g", "fat_g"] as const) t[k] = rec[k];
      updates.targets_rationale = rec.rationale;
      updates.macro_mode = "auto";
    } else if (autoMacros === false || explicitMacros) {
      updates.macro_mode = "manual";
      updates.targets_rationale = ["These macro targets were entered manually, not calculated by NomNom."];
    }
    updates.targets = t;
    updates.daily_calorie_goal = t.calories;
    updates.daily_water_goal_ml = t.water_ml;
  }
  if (Object.keys(updates).length) {
    if (weightLog) await sql()`insert into weight_logs ${sql()(weightLog as never)}`;
    await save(u, updates);
  }
  return publicUser(await reloadUser(u.id), tz);
});

post("/me/onboarding", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const profileIn = v.obj(b, "profile");
  if (!profileIn) invalid("profile", "Field required");
  const name = v.optStr(b, "name");
  // Explicitly cleared preferences must replace the old ones when editing a plan.
  const prof: Record<string, any> = { ...(u.profile || {}), ...parseProfile(profileIn!) };
  if (prof.goal !== "lose" && prof.goal !== "gain") { prof.goal_weight_kg = null; prof.pace_lb_per_week = null; }
  if (prof.weight_kg && !prof.start_weight_kg) prof.start_weight_kg = prof.weight_kg; // remembered so Progress can show start -> now
  const { rationale = [], ...t } = computeTargets(prof) as Record<string, any>;
  const updates: Record<string, any> = {
    profile: prof, targets: t, targets_rationale: rationale, onboarding_complete: true,
    daily_calorie_goal: t.calories, daily_water_goal_ml: t.water_ml,
  };
  if (name) updates.name = name.trim().slice(0, 60);
  await save(u, updates);
  if (prof.weight_kg) await sql()`insert into weight_logs (id, user_id, weight_kg, logged_at, source)
    values (${newId()}, ${u.id}, ${Number(prof.weight_kg)}, ${nowUtc()}, 'onboarding')`;
  return publicUser(await reloadUser(u.id), tz);
});

post("/me/targets/preview", async ({ user, body }) => {
  const u = await user();
  const b = await body();
  const calories = v.optNum(b, "calories", { int: true, min: 1000, max: 6000 });
  const profile = { ...(u.profile || {}), ...withoutNulls(parseProfile(b)) };
  if (calories === undefined) return computeTargets(profile); // keep onboarding's calorie estimate
  try {
    return { ...recommendMacros(profile, calories), water_ml: userTargets(u).water_ml };
  } catch (e) {
    if (e instanceof MacroInputError) throw new HttpError(422, e.message);
    throw e;
  }
});

patch("/me/notifications", async ({ user, body }) => {
  const u = await user();
  const prefs: Record<string, boolean> = { ...DEFAULT_NOTIFICATIONS, ...(u.notifications || {}) };
  for (const [k, x] of Object.entries(await body())) if (k in DEFAULT_NOTIFICATIONS) prefs[k] = Boolean(x);
  await save(u, { notifications: prefs });
  return prefs;
});

patch("/me/privacy", async ({ user, body }) => {
  const u = await user();
  const prefs: Record<string, boolean> = { ...DEFAULT_PRIVACY, ...(u.privacy || {}) };
  for (const [k, x] of Object.entries(await body())) if (k in DEFAULT_PRIVACY) prefs[k] = Boolean(x);
  await save(u, { privacy: prefs });
  return prefs;
});

// The app reports what the RevenueCat SDK sees. The app can't be trusted to grant Premium (anyone could send
// premium: true), so the server asks RevenueCat itself. Without REVENUECAT_SECRET_API_KEY it can't ask, and Premium is
// then granted only by the RevenueCat webhook, a few seconds after the purchase.
post("/me/entitlement", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  if (b.premium === undefined || b.premium === null) invalid("premium", "Field required");
  const premium = v.bool(b, "premium");
  v.str(b, "source", { default: "revenuecat" });
  const live = await premiumFromRevenueCat(u.id);
  // No live answer: a downgrade is still taken, except over Premium the webhook granted (the webhook ends it).
  const target = live ?? (premium || u.entitlement_source === "revenuecat_webhook" ? null : false);
  const plan = target === null ? null : target ? "premium" : "free";
  if (plan && u.plan !== plan) await save(u, { plan, entitlement_source: live === null ? "app" : "revenuecat_api", entitlement_synced_at: nowUtc() });
  return publicUser(await reloadUser(u.id), tz);
});

// Permanent deletion: all of the user's data, their meal photos and their login. Referral rows are anonymized (they
// belong to the inviter's reward history). Store subscription records live with Apple/Google/RevenueCat.
del("/me", async ({ user }) => {
  const u = await user();
  const db = sql();
  const photos = await db<{ p: string }[]>`
    select image_path as p from food_logs where user_id = ${u.id} and image_path is not null
    union select meta->>'image_path' from ai_usage where user_id = ${u.id} and meta ? 'image_path'`;
  await db.begin(async tx => {
    await tx`delete from friendships where ${u.id} = any(users)`;
    await tx`delete from blocks where blocker = ${u.id} or blocked = ${u.id}`;
    await tx`update social_posts set reactions = coalesce((select jsonb_agg(r) from jsonb_array_elements(reactions) r where r->>'user_id' <> ${u.id}), '[]'::jsonb)
      where reactions @> ${json([{ user_id: u.id }])}`;
    await tx`delete from referrals where invitee_id = ${u.id}`;
    await tx`update referrals set referrer_id = null, anonymized = true where referrer_id = ${u.id}`;
    await tx`delete from profiles where id = ${u.id}`; // logs, check-ins, posts, push tokens etc. cascade
  });
  const own = new RegExp(`^[a-z0-9_-]+/uploads/${u.id}/`);
  const paths = photos.map(r => r.p).filter(p => p && own.test(p) && !p.includes(".."));
  if (paths.length) await removeObjects(paths).catch(e => log.warn("photo cleanup failed", e));
  if (u.auth_user_id) {
    const { error } = await supabaseAdmin().auth.admin.deleteUser(u.auth_user_id);
    if (error) log.warn("auth user delete failed", error.message);
  }
  return { deleted: true };
});
