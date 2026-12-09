// The user object every auth/profile endpoint returns (ported from routes_auth.public_user; same keys, same order).
import { localToday, pyIso, pyInt } from "./core";
import { DEFAULT_NOTIFICATIONS, DEFAULT_PRIVACY, type User } from "./auth";
import { acceptanceStatus } from "./legalDocs";
import { effectiveStreak, equippedFor, exerciseAddsCalories, freezeStatus, nomNameOf, userTargets } from "./nutrition";
import { inPremiumGrace, isPremium } from "./aiUsage";

/** Sign-in methods other than email + password ("apple", "google"), as the Oct backend reported them. */
export function authProviders(doc: Record<string, any>): string[] {
  const out: string[] = [];
  for (const p of doc.auth_providers || []) {
    const name = typeof p === "string" ? p : p?.provider;
    if (typeof name === "string" && name !== "email" && !out.includes(name)) out.push(name);
  }
  return out;
}

export function publicUser(doc: User, tz = 0) {
  return {
    id: doc.id, email: doc.email, name: doc.name ?? "",
    auth_providers: authProviders(doc), has_password: doc.has_password !== false,
    username: doc.username ?? "", plan: isPremium(doc) ? "premium" : "free", nom_name: nomNameOf(doc),
    premium_grace: inPremiumGrace(doc), exercise_adds_calories: exerciseAddsCalories(doc),
    legal: acceptanceStatus(doc),
    onboarding_complete: Boolean(doc.onboarding_complete ?? false),
    profile: doc.profile || {}, targets: userTargets(doc),
    streak_days: effectiveStreak(doc, tz), longest_streak: pyInt(Number(doc.longest_streak ?? 0)),
    buddy: { equipped: equippedFor(doc) }, unlocked_cosmetics: doc.unlocked_cosmetics || [],
    achievements: (doc.achievements || []).map((a: { id: string; unlocked_at: unknown }) => ({
      id: a.id, unlocked_at: a.unlocked_at instanceof Date ? pyIso(a.unlocked_at) : a.unlocked_at,
    })),
    notifications: { ...DEFAULT_NOTIFICATIONS, ...(doc.notifications || {}) },
    privacy: { ...DEFAULT_PRIVACY, ...(doc.privacy || {}) },
    targets_rationale: doc.targets_rationale || [],
    macro_mode: doc.macro_mode ?? "auto",
    streak_freeze: freezeStatus(doc, tz),
    level: pyInt(Number(doc.level || 1)), leveled_today: doc.last_level_up_day === localToday(tz),
    created_at: doc.created_at instanceof Date ? pyIso(doc.created_at) : null,
  };
}
