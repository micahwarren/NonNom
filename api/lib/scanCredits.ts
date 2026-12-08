// One-time photo-scan refunds, using an atomic claim shared by logging and discarding (ported from scan_credits.py).
// ai_usage.meta.scan_state: unused → logging (claimed, meta.log_claim = token) → consumed | unused; unused → discarded (status refunded).
import { randomUUID } from "node:crypto";
import { sql, json, oid, nowUtc, pyIso, HttpError } from "./core";

export type ScanClaim = { id: string; token: string; user_id: string };

export async function claimPhotoScan(user: { id: string }, scanId: string | null | undefined, imagePath: string | null | undefined): Promise<ScanClaim | null> {
  const db = sql();
  const inferredFromImage = !scanId;
  let sid = scanId || null;
  if (!sid && imagePath) {
    const [matched] = await db<{ id: string }[]>`select id from ai_usage where user_id = ${user.id} and type = 'meal_photo_scan'
      and meta->>'image_path' = ${imagePath} and meta->'refundable' = 'true'::jsonb order by id limit 1`;
    sid = matched?.id ?? null;
  }
  if (!sid) return null; // legacy/manual logs remain compatible
  const id = oid(sid, "scan id");
  const [scan] = await db<{ meta: Record<string, any>; status: string }[]>`select meta, status from ai_usage
    where id = ${id} and user_id = ${user.id} and type = 'meal_photo_scan' and meta->'refundable' = 'true'::jsonb`;
  if (!scan) throw new HttpError(404, "Scan not found");
  if ((scan.meta.image_path ?? null) !== (imagePath ?? null)) throw new HttpError(409, "This image does not match that scan");
  if (inferredFromImage && scan.meta.scan_state === "consumed") return null; // re-log an existing photo without charging or refunding again
  const token = randomUUID().replaceAll("-", "");
  const claimed = await db`update ai_usage set meta = meta || ${json({ scan_state: "logging", log_claim: token })}
    where id = ${id} and user_id = ${user.id} and type = 'meal_photo_scan' and meta->'refundable' = 'true'::jsonb
      and status = 'ok' and meta->>'scan_state' = 'unused'`;
  if (!claimed.count) throw new HttpError(409, "This scan has already been logged, discarded, or is being saved");
  return { id, token, user_id: user.id };
}

export async function completeScanClaim(claim: ScanClaim | null, logged: boolean, at: Date = nowUtc()): Promise<void> {
  if (!claim) return;
  const db = sql();
  // Conservatively keep a scan consumed if an insert partially succeeded.
  if (!logged) logged = (await db`select 1 from food_logs where user_id = ${claim.user_id} and scan_id = ${claim.id} limit 1`).length > 0;
  await db`update ai_usage set meta = (meta || ${json({ scan_state: logged ? "consumed" : "unused", used_at: logged ? pyIso(at) : null })}) - 'log_claim'
    where id = ${claim.id} and meta->>'log_claim' = ${claim.token}`;
}

/** Returns true when the allowance was returned, false on an idempotent retry. */
export async function discardPhotoScan(user: { id: string }, scanId: string, at: Date = nowUtc()): Promise<boolean> {
  const db = sql();
  const id = oid(scanId, "scan id");
  const r = await db`update ai_usage set status = 'refunded', meta = meta || ${json({ scan_state: "discarded", refunded_at: pyIso(at) })}
    where id = ${id} and user_id = ${user.id} and type = 'meal_photo_scan' and meta->'refundable' = 'true'::jsonb
      and status = 'ok' and meta->>'scan_state' = 'unused'`;
  if (r.count) return true;
  const [scan] = await db<{ status: string }[]>`select status from ai_usage
    where id = ${id} and user_id = ${user.id} and type = 'meal_photo_scan' and meta->'refundable' = 'true'::jsonb`;
  if (!scan) throw new HttpError(404, "Scan not found");
  if (scan.status === "refunded") return false; // never a second allowance
  throw new HttpError(409, "This scan has already been used or is being logged, so its allowance cannot be returned");
}
