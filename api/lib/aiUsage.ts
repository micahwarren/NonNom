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

export async function aiUsageToday(user: { id: string; plan?: string }, tz: number, at: Date = nowUtc()) {
  const out: Record<string, { used: number; limit: number | null }> = {};
  for (const [t, limit] of Object.entries(freeAiLimits())) out[t] = { used: await usedToday(user.id, t, tz, at), limit: isPremium(user) ? null : limit };
  return out;
}
