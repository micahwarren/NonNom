// Account deletion: erase the matching RevenueCat customer (App User ID == profiles.id); ported from subscriptions.py.
// If RevenueCat can't be reached the erasure is queued in deletion_retry and retried with backoff by the cron job.
// Rows hold only the app user ID and a sanitized error (an HTTP status or error class), never credentials or personal data.
import { env, log, newId, nowUtc, sql } from "./core";

export const DELETION_MAX_ATTEMPTS = 12;

/** Replaceable in tests. 200 and 404 (already gone / never existed) both count as deleted. */
export let deleteRevenueCatCustomer = async (appUserId: string): Promise<[boolean, string]> => {
  const key = env("REVENUECAT_SECRET_API_KEY");
  if (!key) return [false, "revenuecat_key_missing"];
  try {
    const r = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`, {
      method: "DELETE", headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, signal: AbortSignal.timeout(10_000),
    });
    return [r.status === 200 || r.status === 404, `http_${r.status}`];
  } catch (e) {
    return [false, `network:${(e as Error)?.name ?? "Error"}`];
  }
};
export function setRevenueCatDeleteForTests(fn: typeof deleteRevenueCatCustomer) {
  deleteRevenueCatCustomer = fn;
}

export const backoffMs = (attempts: number) => Math.min(5 * 2 ** Math.max(attempts - 1, 0), 24 * 60) * 60_000;

/** Called from DELETE /me after NomNom's data is gone. Returns "deleted" | "pending". */
export async function eraseRevenueCatCustomer(appUserId: string, at: Date = nowUtc()): Promise<"deleted" | "pending"> {
  const [ok, detail] = await deleteRevenueCatCustomer(appUserId);
  if (ok) {
    await sql()`delete from deletion_retry where provider = 'revenuecat' and app_user_id = ${appUserId}`;
    return "deleted";
  }
  await sql()`insert into deletion_retry (id, provider, app_user_id, attempts, last_error, last_attempt_at, next_attempt_at, created_at)
    values (${newId(at)}, 'revenuecat', ${appUserId}, 1, ${detail}, ${at}, ${new Date(at.getTime() + backoffMs(1))}, ${at})
    on conflict (provider, app_user_id) do update set attempts = deletion_retry.attempts + 1, last_error = excluded.last_error,
      last_attempt_at = excluded.last_attempt_at, next_attempt_at = excluded.next_attempt_at`;
  log.warn(`revenuecat customer deletion deferred app_user_id=${appUserId} reason=${detail}`);
  return "pending";
}

/** Cron sweep: re-attempt queued deletions whose backoff has elapsed. Returns how many completed. */
export async function retryPendingDeletions(limit = 20, at: Date = nowUtc()): Promise<number> {
  const rows = await sql()<{ id: string; app_user_id: string; attempts: number }[]>`select id, app_user_id, attempts from deletion_retry
    where provider = 'revenuecat' and next_attempt_at <= ${at} and attempts < ${DELETION_MAX_ATTEMPTS} order by next_attempt_at limit ${limit}`;
  let done = 0;
  for (const row of rows) {
    const [ok, detail] = await deleteRevenueCatCustomer(row.app_user_id);
    if (ok) {
      await sql()`delete from deletion_retry where id = ${row.id}`;
      done++;
      continue;
    }
    const attempts = (row.attempts ?? 0) + 1;
    await sql()`update deletion_retry set attempts = ${attempts}, last_error = ${detail}, last_attempt_at = ${at},
      next_attempt_at = ${new Date(at.getTime() + backoffMs(attempts))} where id = ${row.id}`;
    if (attempts >= DELETION_MAX_ATTEMPTS) log.error(`revenuecat customer deletion gave up app_user_id=${row.app_user_id} reason=${detail} (manual action needed)`);
  }
  return done;
}
