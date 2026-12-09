// RevenueCat webhook: server-side source of truth for premium, plus a stored history of every billing event.
// RevenueCat -> Project -> Integrations -> Webhooks:
//   URL:                  https://<api>/api/webhooks/revenuecat
//   Authorization header: Bearer <REVENUECAT_WEBHOOK_AUTH>
// With REVENUECAT_SECRET_API_KEY set, each event re-reads the subscriber from RevenueCat instead of trusting the body.
// The RevenueCat app user ID is the NomNom user ID (profiles.id), so IDs must never change.
import { timingSafeEqual } from "node:crypto";
import { env, HttpError, isId, json, log, newId, nowUtc, sql } from "../core";
import { post } from "../router";

const entitlement = () => env("REVENUECAT_ENTITLEMENT", "pro");
const ACTIVE = new Set(["INITIAL_PURCHASE", "RENEWAL", "UNCANCELLATION", "PRODUCT_CHANGE", "NON_RENEWING_PURCHASE",
  "TEMPORARY_ENTITLEMENT_GRANT", "SUBSCRIPTION_EXTENDED"]);
const ENDED = new Set(["EXPIRATION"]);
// CANCELLATION / BILLING_ISSUE normally keep access until EXPIRATION. A refund is a CANCELLATION whose expiration is
// already in the past, so access ends now; that's checked below.
const MAYBE_ENDED = new Set(["CANCELLATION", "BILLING_ISSUE"]);

const firstId = (...ids: unknown[]) => ids.find(isId) as string | undefined;

function same(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const allowSandbox = () => env("REVENUECAT_ALLOW_SANDBOX", "false").toLowerCase() === "true";
export type Entitlement = { premium: boolean; expires_at: Date | null; sandbox: boolean };

const utc = (v: unknown): Date => {
  if (typeof v !== "string" && !(v instanceof Date)) throw new Error("Invalid subscription date");
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error("Invalid subscription date");
  return d;
};

/**
 * RevenueCat GET /v1/subscribers payload -> access, its expiry, and whether the verified purchase is sandbox
 * (ported from subscriptions.parse_entitlement). The store's billing-grace date extends the expiry; a refunded purchase
 * is inactive; sandbox purchases count only with REVENUECAT_ALLOW_SANDBOX=true. Throws on a malformed payload.
 */
export function parseEntitlement(payload: any, now: Date = nowUtc(), sandboxAllowed = allowSandbox()): Entitlement {
  const subscriber = payload.subscriber;
  const entitlements = subscriber.entitlements;
  if (!entitlements || typeof entitlements !== "object" || Array.isArray(entitlements)) throw new Error("Invalid entitlement response");
  const ent = entitlements[entitlement()];
  if (ent == null) return { premium: false, expires_at: null, sandbox: false };
  if (!("expires_date" in ent)) throw new Error("Missing expiry"); // an explicit null is a lifetime entitlement
  let expiry = ent.expires_date !== null ? utc(ent.expires_date) : null;
  const grace = ent.grace_period_expires_date ? utc(ent.grace_period_expires_date) : null;
  if (expiry && grace && grace > expiry) expiry = grace;
  const product = ent.product_identifier;
  let purchase = subscriber.subscriptions?.[product];
  if (purchase == null) {
    const purchases: any[] = subscriber.non_subscriptions?.[product] ?? [];
    purchase = [...purchases].reverse().find(p => p?.purchase_date === ent.purchase_date);
  }
  // The matching transaction establishes sandbox/refund status.
  if (!purchase || typeof purchase !== "object" || typeof purchase.is_sandbox !== "boolean") throw new Error("Missing verified purchase details");
  const sandbox = purchase.is_sandbox || purchase.store === "test_store";
  const active = (expiry === null || expiry > now) && !purchase.refunded_at;
  return { premium: Boolean(active && (sandboxAllowed || !sandbox)), expires_at: expiry, sandbox };
}

/** Replaceable in tests. null = unknown (no key, or RevenueCat unreachable / malformed answer). */
export let entitlementFromRevenueCat = async (appUserId: string): Promise<Entitlement | null> => {
  const key = env("REVENUECAT_SECRET_API_KEY");
  if (!key) return null;
  try {
    const r = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return parseEntitlement(await r.json());
  } catch (e) {
    log.warn("RevenueCat subscriber lookup failed", e);
    return null;
  }
};
export const premiumFromRevenueCat = async (appUserId: string): Promise<boolean | null> => (await entitlementFromRevenueCat(appUserId))?.premium ?? null;
export function setPremiumLookupForTests(fn: (id: string) => Promise<boolean | null>) {
  entitlementFromRevenueCat = async id => { const v = await fn(id); return v === null ? null : { premium: v, expires_at: null, sandbox: false }; };
}
export function setEntitlementLookupForTests(fn: typeof entitlementFromRevenueCat) {
  entitlementFromRevenueCat = fn;
}

/** Store a verified answer. Compare-and-set on the verification time: an older, slower lookup never overwrites a newer one. */
export async function saveEntitlement(uid: string, ent: Entitlement, source: string, startedAt: Date, eventType?: string | null) {
  await sql()`update profiles set plan = ${ent.premium ? "premium" : "free"}, entitlement_source = ${source},
    entitlement_synced_at = ${nowUtc()}, entitlement_verified_at = ${startedAt}, entitlement_expires_at = ${ent.expires_at},
    entitlement_sandbox = ${ent.sandbox}, entitlement_retry_after = null,
    last_billing_event = coalesce(${eventType ?? null}, last_billing_event)
    where id = ${uid} and (entitlement_verified_at is null or entitlement_verified_at <= ${startedAt})`;
}

const CACHE_MS = 300_000; // a verified Premium answer is reused for 5 minutes
const RETRY_COOLDOWN_MS = 60_000; // after a failed lookup, don't ask RevenueCat again for a minute

/**
 * Called for every signed-in request (Python: refresh_subscription). Only with REVENUECAT_SECRET_API_KEY set and only for
 * Premium accounts (free accounts are upgraded by the webhook or POST /me/entitlement): re-checks RevenueCat at most every
 * 5 minutes. If RevenueCat can't be reached the account keeps Premium for the bounded grace (isPremium), never longer.
 */
export async function refreshSubscription<T extends Record<string, any>>(user: T, at: Date = nowUtc()): Promise<T> {
  if (!env("REVENUECAT_SECRET_API_KEY") || user.plan !== "premium") return user;
  const verified = user.entitlement_verified_at ? new Date(user.entitlement_verified_at).getTime() : 0;
  const expires = user.entitlement_expires_at ? new Date(user.entitlement_expires_at).getTime() : null;
  if (verified + CACHE_MS > at.getTime() && (expires === null || expires > at.getTime())) return user;
  if (user.entitlement_retry_after && new Date(user.entitlement_retry_after).getTime() > at.getTime()) return user;
  const ent = await entitlementFromRevenueCat(user.id);
  if (!ent) {
    await sql()`update profiles set entitlement_retry_after = ${new Date(at.getTime() + RETRY_COOLDOWN_MS)} where id = ${user.id}`;
    return { ...user, entitlement_retry_after: new Date(at.getTime() + RETRY_COOLDOWN_MS) };
  }
  await saveEntitlement(user.id, ent, "revenuecat_server", at);
  const [fresh] = await sql()<T[]>`select * from profiles where id = ${user.id}`;
  return fresh ?? user;
}

async function setPlan(uid: string, premium: boolean, eventType: string, ev: Record<string, any> = {}, ent: Entitlement | null = null) {
  const exp = typeof ev.expiration_at_ms === "number" ? new Date(ev.expiration_at_ms) : null;
  await saveEntitlement(uid, ent ?? { premium, expires_at: premium ? exp : null, sandbox: ev.environment === "SANDBOX" },
    "revenuecat_webhook", nowUtc(), eventType);
}

post("/webhooks/revenuecat", async ({ req, body }) => {
  const secret = env("REVENUECAT_WEBHOOK_AUTH");
  if (!secret) throw new HttpError(503, "Webhook not configured");
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "").trim();
  if (!given || !same(given, secret)) throw new HttpError(401, "Unauthorized");
  const ev: Record<string, any> = ((await body()) as any)?.event ?? {};
  const type = String(ev.type ?? "UNKNOWN");
  const eventId = ev.id ? String(ev.id) : null;
  const db = sql();
  if (eventId) {
    const [dup] = await db`select 1 from billing_events where event_id = ${eventId}`;
    if (dup) return { ok: true, duplicate: true };
  }
  const uid = firstId(ev.app_user_id, ev.original_app_user_id, ...(ev.aliases ?? []));
  const inserted = await db`insert into billing_events ${db({
    id: newId(), event_id: eventId, type, user_id: uid ?? null, app_user_id: ev.app_user_id ?? null,
    product_id: ev.product_id ?? null, store: ev.store ?? null, environment: ev.environment ?? null,
    price: typeof ev.price === "number" ? ev.price : null, currency: ev.currency ?? null,
    purchased_at_ms: ev.purchased_at_ms ?? null, expiration_at_ms: ev.expiration_at_ms ?? null,
    raw: json(ev), received_at: nowUtc(),
  } as never)} on conflict (event_id) do nothing returning id`;
  if (eventId && !inserted.length) return { ok: true, duplicate: true }; // a retry raced this one

  if (type === "TRANSFER") {
    // Without a live answer from RevenueCat, leave the plans alone rather than guess.
    for (const id of [...(ev.transferred_from ?? []), ...(ev.transferred_to ?? [])]) if (isId(id)) {
      const live = await entitlementFromRevenueCat(id);
      if (live) await setPlan(id, live.premium, type, {}, live);
    }
    return { ok: true };
  }
  if (!uid) return { ok: true, skipped: "no NomNom user id on event" };
  if (type === "TEST") return { ok: true, test: true };
  const sandboxRefused = ev.environment === "SANDBOX" && !allowSandbox();
  if (MAYBE_ENDED.has(type)) {
    const live = await entitlementFromRevenueCat(uid);
    if (live) { await setPlan(uid, live.premium, type, ev, live); return { ok: true, premium: live.premium }; }
    const exp = typeof ev.expiration_at_ms === "number" ? ev.expiration_at_ms : null;
    if (exp === null || exp > Date.now()) return { ok: true }; // still paid up until EXPIRATION
    await setPlan(uid, false, type, ev); // refunded or revoked: access ends now
    return { ok: true, premium: false };
  }
  if (!ACTIVE.has(type) && !ENDED.has(type)) return { ok: true };
  const live = await entitlementFromRevenueCat(uid);
  if (live) { await setPlan(uid, live.premium, type, ev, live); return { ok: true, premium: live.premium }; }
  const ents: string[] = ev.entitlement_ids ?? (ev.entitlement_id ? [ev.entitlement_id] : []);
  if (ents.length && !ents.includes(entitlement())) return { ok: true, skipped: "other entitlement" };
  const premium = ACTIVE.has(type) && !sandboxRefused; // sandbox purchases count only with REVENUECAT_ALLOW_SANDBOX=true
  await setPlan(uid, premium, type, ev);
  return { ok: true, premium };
});
