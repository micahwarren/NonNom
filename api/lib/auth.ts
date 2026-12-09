// Login = Supabase Auth. The app signs in with supabase-js and sends the Supabase access token as a Bearer token.
// Each Supabase account maps to one row in public.profiles (the NomNom user). Migrated users keep their old 24-hex ID,
// which is also their RevenueCat app user ID.
import { HttpError, sql, supabaseAdmin, newId, nowUtc, json, log } from "./core";

/** A profiles row (jsonb columns arrive parsed). */
export type User = Record<string, any> & { id: string; email: string; auth_user_id: string | null };

export const DEFAULT_TARGETS = { calories: 2000, protein_g: 150, carbs_g: 225, fat_g: 65, water_ml: 2500 };
export const DEFAULT_NOTIFICATIONS: Record<string, boolean> = {
  breakfast: false, lunch: false, dinner: false, hydration: false,
  streak: true, friend_activity: true, achievements: true,
};
export const DEFAULT_PRIVACY: Record<string, boolean> = {
  show_streak: true, show_achievements: true, show_cosmetics: true,
  show_hydration_achievements: false, show_nutrition_achievements: false,
};

type AuthUser = {
  id: string; email?: string | null; email_confirmed_at?: string | null; user_metadata?: Record<string, any>;
  app_metadata?: { provider?: string; providers?: string[] } & Record<string, any>;
  identities?: { provider: string; id?: string; identity_data?: Record<string, any> }[] | null;
};

/** Login methods Supabase reports for this account ("email", "apple", "google", ...). */
const providersOf = (au: AuthUser): string[] => {
  const list = au.app_metadata?.providers ?? (au.app_metadata?.provider ? [au.app_metadata.provider] : []);
  return [...new Set(list.filter((p): p is string => typeof p === "string"))];
};
const appleSubOf = (au: AuthUser): string | null => {
  const i = (au.identities ?? []).find(x => x?.provider === "apple");
  const sub = i?.identity_data?.sub ?? i?.identity_data?.provider_id ?? (i as any)?.provider_id ?? i?.id;
  return typeof sub === "string" && sub ? sub : null;
};

/** Keeps profiles.auth_providers (and the Apple subject, used to revoke Sign in with Apple on deletion) in step with Supabase. */
async function syncAuthMeta(row: User, au: AuthUser): Promise<User> {
  const have: any[] = Array.isArray(row.auth_providers) ? row.auth_providers : [];
  const names = new Set(have.map(p => (typeof p === "string" ? p : p?.provider)));
  const missing = providersOf(au).filter(p => p !== "email" && !names.has(p));
  const appleSub = appleSubOf(au);
  const setSub = appleSub && !row.apple_sub;
  if (row.apple_link_open) {
    // The importer pre-linked this Apple account to a login by email; once any login uses it, it's settled.
    await sql()`update profiles set apple_link_open = false where id = ${row.id}`;
    row.apple_link_open = false;
  }
  if (!missing.length && !setSub) return row;
  const next = [...have, ...missing.map(provider => ({ provider, linked_at: nowUtc().toISOString() }))];
  const [u] = await sql()<User[]>`update profiles set auth_providers = ${json(next)}, apple_sub = coalesce(apple_sub, ${appleSub})
    where id = ${row.id} returning *`;
  return u ?? row;
}
/** Replaceable in tests. */
export let verifyToken = async (token: string): Promise<AuthUser | null> => {
  const { data, error } = await supabaseAdmin().auth.getUser(token);
  // Supabase down or unreachable: that's not a bad login, so don't sign people out over it.
  if (error && (!error.status || error.status >= 500 || error.name === "AuthRetryableFetchError"))
    throw new HttpError(503, "Can't check your login right now. Please try again in a moment.");
  if (error || !data.user) return null;
  return data.user as AuthUser;
};
export function setVerifyTokenForTests(fn: typeof verifyToken) {
  verifyToken = fn;
}

const unauthorized = () => new HttpError(401, "Invalid or expired token", { "WWW-Authenticate": "Bearer" });

export async function currentUser(req: Request, url: URL): Promise<User> {
  const header = req.headers.get("authorization") ?? "";
  const m = header.match(/^bearer\s+(.+)$/i);
  // Images load via <Image source={uri}>, which can't set headers, so /files also accepts ?token=.
  const token = m?.[1] ?? (url.pathname.startsWith("/api/files/") ? url.searchParams.get("token") : null);
  if (!token) throw unauthorized();
  const authUser = await verifyToken(token).catch(e => { if (e instanceof HttpError) throw e; return null; });
  if (!authUser) throw unauthorized();
  const profile = await ensureProfile(authUser);
  // Re-verify Premium with RevenueCat when the cached answer is old (no-op without REVENUECAT_SECRET_API_KEY).
  const { refreshSubscription } = await import("./routes/billing");
  return refreshSubscription(profile);
}

// Usernames and default names are public in friend search, so they never come from the email address.
export function usernameBase(_email: string) {
  return "nom";
}

/** Finds the NomNom profile for a Supabase account, linking a migrated profile by email or creating a new one. */
export async function ensureProfile(au: AuthUser): Promise<User> {
  const db = sql();
  const [byAuth] = await db<User[]>`select * from profiles where auth_user_id = ${au.id}`;
  if (byAuth) return syncAuthMeta(byAuth, au);
  // A migrated Sign in with Apple account is claimed by its Apple subject id (Apple's identity token is proof enough),
  // which also covers accounts whose email Emergent stored differently (e.g. a Hide My Email relay address).
  const appleSub = appleSubOf(au);
  if (appleSub) {
    const [byApple] = await db<User[]>`update profiles set auth_user_id = ${au.id}, apple_link_open = false
      where apple_sub = ${appleSub} and (auth_user_id is null or apple_link_open) returning *`;
    if (byApple) return syncAuthMeta(byApple, au);
  }
  const email = (au.email ?? "").toLowerCase();
  if (!email) throw unauthorized();
  // A profile migrated from the old backend (or created before linking) is claimed by the same email address, but only
  // once that address is confirmed: otherwise anyone could sign up with someone else's email and take their account.
  if (!au.email_confirmed_at) {
    const [unclaimed] = await db`select 1 from profiles where lower(email) = ${email} and auth_user_id is null`;
    if (unclaimed) throw new HttpError(403, "Confirm your email to continue. We sent you a code.");
  }
  const [byEmail] = await db<User[]>`update profiles set auth_user_id = ${au.id}
    where lower(email) = ${email} and auth_user_id is null returning *`;
  if (byEmail) return syncAuthMeta(byEmail, au);

  const meta = au.user_metadata ?? {};
  const now = nowUtc();
  const id = newId(now);
  const name = String(meta.name ?? "").trim().slice(0, 60) || "Nom friend";
  const legal = meta.terms_version && meta.privacy_version
    ? { terms_version: String(meta.terms_version), privacy_version: String(meta.privacy_version), accepted_at: String(meta.accepted_at ?? now.toISOString()) }
    : null;
  const username = `${usernameBase(email)}${100000 + Math.floor(Math.random() * 900000)}`;
  try {
    const [created] = await db<User[]>`insert into profiles ${db({
      id, auth_user_id: au.id, email, name, username, plan: "free",
      targets: json({ ...DEFAULT_TARGETS }), daily_calorie_goal: DEFAULT_TARGETS.calories, daily_water_goal_ml: DEFAULT_TARGETS.water_ml,
      notifications: json({ ...DEFAULT_NOTIFICATIONS }), privacy: json({ ...DEFAULT_PRIVACY }), nom_name: "Nom",
      legal_acceptance: legal ? json(legal) : null, legal_acceptance_history: json(legal ? [legal] : []), created_at: now,
      auth_providers: json(providersOf(au).filter(p => p !== "email").map(provider => ({ provider, linked_at: now.toISOString() }))),
      has_password: providersOf(au).length ? providersOf(au).includes("email") : true, apple_sub: appleSubOf(au),
    } as never)} returning *`;
    if (meta.invite_code) {
      const { redeemInvite } = await import("./social");
      await redeemInvite(created, String(meta.invite_code).trim().toUpperCase()).catch(e => log.warn("invite on signup failed", e));
    }
    return created;
  } catch (e: any) {
    // Two first requests raced, or the generated username collided: re-read / retry once.
    const [again] = await db<User[]>`select * from profiles where auth_user_id = ${au.id}`;
    if (again) return again;
    if (String(e?.message).includes("username")) {
      const [created] = await db<User[]>`insert into profiles ${db({
        id: newId(), auth_user_id: au.id, email, name, username: `${usernameBase(email)}${Math.floor(Math.random() * 1e6)}`,
        targets: json({ ...DEFAULT_TARGETS }), daily_calorie_goal: DEFAULT_TARGETS.calories, daily_water_goal_ml: DEFAULT_TARGETS.water_ml,
        notifications: json({ ...DEFAULT_NOTIFICATIONS }), privacy: json({ ...DEFAULT_PRIVACY }),
        legal_acceptance: legal ? json(legal) : null, legal_acceptance_history: json(legal ? [legal] : []),
      } as never)} returning *`;
      return created;
    }
    throw e;
  }
}

export async function reloadUser(id: string): Promise<User> {
  const [u] = await sql()<User[]>`select * from profiles where id = ${id}`;
  if (!u) throw unauthorized();
  return u;
}
