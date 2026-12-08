// Login = Supabase Auth. The app signs in with supabase-js and sends the Supabase access token as a Bearer token.
// Each Supabase account maps to one row in public.profiles (the NomNom user). Migrated users keep their old 24-hex ID,
// which is also their RevenueCat app user ID.
import { HttpError, sql, supabaseAdmin, newId, nowUtc, json, log } from "./core";

/** A profiles row (jsonb columns arrive parsed). */
export type User = Record<string, any> & { id: string; email: string; auth_user_id: string | null };

export const DEFAULT_TARGETS = { calories: 2000, protein_g: 150, carbs_g: 225, fat_g: 65, water_ml: 2500 };
export const DEFAULT_NOTIFICATIONS: Record<string, boolean> = {
  breakfast: false, lunch: false, dinner: false, hydration: false,
  streak: true, weekly_report: true, friend_activity: true, achievements: true,
};
export const DEFAULT_PRIVACY: Record<string, boolean> = {
  show_streak: true, show_achievements: true, show_cosmetics: true,
  show_hydration_achievements: false, show_nutrition_achievements: false,
};

type AuthUser = { id: string; email?: string | null; email_confirmed_at?: string | null; user_metadata?: Record<string, any> };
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
  return ensureProfile(authUser);
}

// Usernames and default names are public in friend search, so they never come from the email address.
export function usernameBase(_email: string) {
  return "nom";
}

/** Finds the NomNom profile for a Supabase account, linking a migrated profile by email or creating a new one. */
export async function ensureProfile(au: AuthUser): Promise<User> {
  const db = sql();
  const [byAuth] = await db<User[]>`select * from profiles where auth_user_id = ${au.id}`;
  if (byAuth) return byAuth;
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
  if (byEmail) return byEmail;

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
