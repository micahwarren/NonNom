// Free-tier daily AI limits, enforced server-side (ported from core.py ai_gate / ai_record / ai_usage_today). Premium bypasses.
// Photo scans and "describe a meal" share one daily pool ("ai_log"); other types have their own.
import { sql, json, newId, nowUtc, dayBounds, localToday, freeAiLimits, poolTypes, AI_POOLS, env, HttpError } from "./core";

/** Bounded grace (Python REVENUECAT_GRACE_SECONDS): how long Premium verified by RevenueCat survives a RevenueCat outage. */
export const graceMs = () => Number(env("REVENUECAT_GRACE_SECONDS", String(72 * 3600))) * 1000;
const ms = (v: unknown) => (v ? new Date(v as string).getTime() : NaN);

/**
 * Premium = plan "premium" (only ever set from RevenueCat: webhook or server-side lookup, never by the app), never past the
 * store expiry RevenueCat last reported, and (when the server can ask RevenueCat) last verified within the bounded grace.
 * Every signed-in request re-verifies Premium at most every 5 minutes (routes/billing.refreshSubscription), so the grace
 * only matters while RevenueCat is unreachable.
 */
export function isPremium(user: Record<string, any>, at: Date = nowUtc()): boolean {
  if (user.plan !== "premium") return false;
  const exp = ms(user.entitlement_expires_at);
  if (!Number.isNaN(exp) && exp <= at.getTime()) return false;
  const verified = ms(user.entitlement_verified_at);
  if (env("REVENUECAT_SECRET_API_KEY") && !Number.isNaN(verified) && verified + graceMs() <= at.getTime()) return false;
  if (user.entitlement_sandbox === true && env("REVENUECAT_ALLOW_SANDBOX", "false").toLowerCase() !== "true") return false;
  return true;
}

/** Premium kept only by the grace window: the last RevenueCat check failed and the cached answer is older than 5 minutes. */
export function inPremiumGrace(user: Record<string, any>, at: Date = nowUtc()): boolean {
  if (!isPremium(user, at) || !env("REVENUECAT_SECRET_API_KEY") || !user.entitlement_retry_after) return false;
  const verified = ms(user.entitlement_verified_at);
  return Number.isNaN(verified) || verified + 300_000 <= at.getTime();
}

function limitMessage(pool: string, limit: number) {
  if (pool === "ai_log") return `Nom used today's ${limit} free AI logs. Search and barcode logging are always free — or go Premium for more AI logging.`;
  return `You've used your ${limit} free ${pool.replaceAll("_", " ")}s for today. Premium removes daily usage limits.`;
}

async function usedToday(userId: string, types: string[], tz: number, at: Date): Promise<number> {
  const [start, end] = dayBounds(localToday(tz, at), tz);
  const [{ n }] = await sql()<{ n: number }[]>`select count(*)::int as n from ai_usage
    where user_id = ${userId} and type = any(${types}) and status = 'ok' and created_at >= ${start} and created_at < ${end}`;
  return n;
}

/** Throws 402 when a free user has used today's allowance for this AI feature's pool. */
export async function aiGate(user: { id: string; plan?: string }, usageType: string, tz: number, at: Date = nowUtc()): Promise<void> {
  if (isPremium(user, at)) return;
  const [pool, types] = poolTypes(usageType);
  const limit = freeAiLimits()[pool] ?? 3;
  if ((await usedToday(user.id, types, tz, at)) >= limit) throw new HttpError(402, limitMessage(pool, limit));
}

/** Records one AI call (status "ok" counts against the allowance). Returns the new ai_usage id (also the scan id). */
export async function aiRecord(user: { id: string }, usageType: string, status: string, meta: Record<string, any> | null = null, at: Date = nowUtc()): Promise<string> {
  const id = newId(at);
  await sql()`insert into ai_usage (id, user_id, type, status, meta, created_at)
    values (${id}, ${user.id}, ${usageType}, ${status}, ${json(meta || {})}, ${at})`;
  return id;
}

/**
 * Reserves one AI call before it's made: free users are checked and the slot is taken in one locked step, so parallel
 * requests can't all slip under the limit. Finish it with aiFinish ("ok" keeps counting, "error" gives it back).
 * The rolling 24-hour cap (twice the daily limit, the most anyone can honestly use across one midnight) stops a
 * changed time zone from widening "today".
 */
export async function aiStart(user: { id: string; plan?: string }, usageType: string, tz: number, at: Date = nowUtc()): Promise<string> {
  const id = newId(at);
  const [pool, types] = poolTypes(usageType);
  await sql().begin(async tx => {
    await tx`select pg_advisory_xact_lock(hashtext(${user.id + ":" + pool}))`;
    if (!isPremium(user, at)) {
      const limit = freeAiLimits()[pool] ?? 3;
      const [start, end] = dayBounds(localToday(tz, at), tz);
      // A discarded (refunded) photo scan still returned its result, so only the first refund of the day is free;
      // otherwise "scan, discard, log the items by hand" would give unlimited scans.
      const [{ today, day, refunded }] = await tx<{ today: number; day: number; refunded: number }[]>`select
          count(*) filter (where status in ('ok', 'pending') and created_at >= ${start} and created_at < ${end})::int as today,
          count(*) filter (where status in ('ok', 'pending', 'refunded') and created_at > ${new Date(at.getTime() - 86_400_000)})::int as day,
          count(*) filter (where status = 'refunded' and created_at >= ${start} and created_at < ${end})::int as refunded
        from ai_usage where user_id = ${user.id} and type = any(${types})`;
      const used = today + Math.max(0, refunded - 1);
      if (used >= limit || day >= limit * 2) throw new HttpError(402, limitMessage(pool, limit));
    }
    await tx`insert into ai_usage (id, user_id, type, status, meta, created_at) values (${id}, ${user.id}, ${usageType}, 'pending', '{}'::jsonb, ${at})`;
  });
  return id;
}

export async function aiFinish(id: string, status: "ok" | "error", meta: Record<string, any> = {}): Promise<void> {
  await sql()`update ai_usage set status = ${status}, meta = ${json(meta)} where id = ${id}`;
}

/** A fixed daily cap for AI that isn't a Premium feature (mood check-ins). False once it's used up. */
export async function aiAllowance(userId: string, usageType: string, perDay: number, at: Date = nowUtc()): Promise<boolean> {
  const [{ n }] = await sql()<{ n: number }[]>`select count(*)::int as n from ai_usage
    where user_id = ${userId} and type = ${usageType} and created_at > ${new Date(at.getTime() - 86_400_000)}`;
  if (n >= perDay) return false;
  await sql()`insert into ai_usage (id, user_id, type, status, meta, created_at) values (${newId(at)}, ${userId}, ${usageType}, 'ok', '{}'::jsonb, ${at})`;
  return true;
}

/** Per-type view (legacy keys kept for clients) + the shared ai_log pool; pooled types report the pool's numbers. */
export async function aiUsageToday(user: { id: string; plan?: string }, tz: number, at: Date = nowUtc()) {
  const limits = freeAiLimits();
  const out: Record<string, { used: number; limit: number | null }> = {};
  for (const key of [...Object.keys(limits), ...Object.keys(AI_POOLS)]) {
    const [pool, types] = poolTypes(key);
    out[key] = { used: await usedToday(user.id, types, tz, at), limit: isPremium(user, at) ? null : limits[pool] ?? 3 };
  }
  return out;
}
