// Free-tier daily AI limits, enforced server-side (ported from core.py ai_gate / ai_record / ai_usage_today). Premium bypasses.
import { sql, json, newId, nowUtc, dayBounds, localToday, freeAiLimits, HttpError } from "./core";

export const isPremium = (user: Record<string, any>) => user.plan === "premium";

async function usedToday(userId: string, type: string, tz: number, at: Date): Promise<number> {
  const [start, end] = dayBounds(localToday(tz, at), tz);
  const [{ n }] = await sql()<{ n: number }[]>`select count(*)::int as n from ai_usage
    where user_id = ${userId} and type = ${type} and status = 'ok' and created_at >= ${start} and created_at < ${end}`;
  return n;
}

/** Throws 402 when a free user has used today's allowance for this AI feature. */
export async function aiGate(user: { id: string; plan?: string }, usageType: string, tz: number, at: Date = nowUtc()): Promise<void> {
  if (isPremium(user)) return;
  const limit = freeAiLimits()[usageType] ?? 3;
  const used = await usedToday(user.id, usageType, tz, at);
  if (used >= limit)
    throw new HttpError(402, `You've used your ${limit} free ${usageType.replaceAll("_", " ")}s for today. Premium removes daily usage limits.`);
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
  await sql().begin(async tx => {
    await tx`select pg_advisory_xact_lock(hashtext(${user.id + ":" + usageType}))`;
    if (!isPremium(user)) {
      const limit = freeAiLimits()[usageType] ?? 3;
      const [start, end] = dayBounds(localToday(tz, at), tz);
      // A discarded (refunded) photo scan still returned its result, so only the first refund of the day is free;
      // otherwise "scan, discard, log the items by hand" would give unlimited scans.
      const [{ today, day, refunded }] = await tx<{ today: number; day: number; refunded: number }[]>`select
          count(*) filter (where status in ('ok', 'pending') and created_at >= ${start} and created_at < ${end})::int as today,
          count(*) filter (where status in ('ok', 'pending', 'refunded') and created_at > ${new Date(at.getTime() - 86_400_000)})::int as day,
          count(*) filter (where status = 'refunded' and created_at >= ${start} and created_at < ${end})::int as refunded
        from ai_usage where user_id = ${user.id} and type = ${usageType}`;
      const used = today + Math.max(0, refunded - 1);
      if (used >= limit || day >= limit * 2)
        throw new HttpError(402, `You've used your ${limit} free ${usageType.replaceAll("_", " ")}s for today. Premium removes daily usage limits.`);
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

export async function aiUsageToday(user: { id: string; plan?: string }, tz: number, at: Date = nowUtc()) {
  const out: Record<string, { used: number; limit: number | null }> = {};
  for (const [t, limit] of Object.entries(freeAiLimits())) out[t] = { used: await usedToday(user.id, t, tz, at), limit: isPremium(user) ? null : limit };
  return out;
}
