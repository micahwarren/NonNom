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

/** Replaceable in tests. null = unknown (no key, or RevenueCat unreachable). */
export let premiumFromRevenueCat = async (appUserId: string): Promise<boolean | null> => {
  const key = env("REVENUECAT_SECRET_API_KEY");
  if (!key) return null;
  try {
    const r = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`, {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const ent = (await r.json())?.subscriber?.entitlements?.[entitlement()];
    if (!ent) return false;
    return ent.expires_date == null || Date.parse(ent.expires_date) > Date.now();
  } catch (e) {
    log.warn("RevenueCat subscriber lookup failed", e);
    return null;
  }
};
export function setPremiumLookupForTests(fn: typeof premiumFromRevenueCat) {
  premiumFromRevenueCat = fn;
}

async function setPlan(uid: string, premium: boolean, eventType: string) {
  await sql()`update profiles set plan = ${premium ? "premium" : "free"}, entitlement_source = 'revenuecat_webhook',
    entitlement_synced_at = ${nowUtc()}, last_billing_event = ${eventType} where id = ${uid}`;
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
    for (const from of ev.transferred_from ?? []) if (isId(from)) { const live = await premiumFromRevenueCat(from); if (live !== null) await setPlan(from, live, type); }
    // Without a live answer from RevenueCat, leave the plans alone rather than guess.
    for (const to of ev.transferred_to ?? []) if (isId(to)) { const live = await premiumFromRevenueCat(to); if (live !== null) await setPlan(to, live, type); }
    return { ok: true };
  }
  if (!uid) return { ok: true, skipped: "no NomNom user id on event" };
  if (type === "TEST") return { ok: true, test: true };
  if (MAYBE_ENDED.has(type)) {
    let live = await premiumFromRevenueCat(uid);
    if (live === null) {
      const exp = typeof ev.expiration_at_ms === "number" ? ev.expiration_at_ms : null;
      if (exp === null || exp > Date.now()) return { ok: true }; // still paid up until EXPIRATION
      live = false; // refunded or revoked: access ends now
    }
    await setPlan(uid, live, type);
    return { ok: true, premium: live };
  }
  if (!ACTIVE.has(type) && !ENDED.has(type)) return { ok: true };
  let live = await premiumFromRevenueCat(uid);
  if (live === null) {
    const ents: string[] = ev.entitlement_ids ?? (ev.entitlement_id ? [ev.entitlement_id] : []);
    if (ents.length && !ents.includes(entitlement())) return { ok: true, skipped: "other entitlement" };
    live = ACTIVE.has(type);
  }
  await setPlan(uid, live, type);
  return { ok: true, premium: live };
});
