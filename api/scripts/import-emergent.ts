// Copies everything from the old Emergent backend into Supabase. Run it on your computer, from the api/ folder:
//
//   npx tsx scripts/import-emergent.ts            # download + import (safe to re-run; rows are upserted by ID)
//   npx tsx scripts/import-emergent.ts --dry-run  # download and check only, write nothing to Supabase
//
// Reads these from api/.env.local (never commit it):
//   EMERGENT_URL            the old backend, e.g. https://xxxx.emergent.host  (no trailing slash)
//   MIGRATION_EXPORT_TOKEN  the same long random token set on the Emergent backend (enables /api/admin/export/*)
//   DATABASE_URL            Supabase Postgres connection string (Settings -> Database -> Connection string)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   for creating logins and uploading photos
//
// What it does:
// 1. Downloads every collection to ./emergent-export/<name>.jsonl (a full local backup; keep it private).
// 2. Upserts rows into Postgres with the SAME IDs (a user's ID is also their RevenueCat app user ID).
// 3. Creates a Supabase login for every user with the same email. Existing password hashes (argon2) are imported
//    when Supabase accepts them, so people keep their passwords; anyone else uses "Forgot password?" once.
//    Sign in with Apple accounts (no password) just sign in with Apple again: they are listed separately, not as resets.
// 4. Copies meal photos into the private meal-photos bucket under the same paths.
import { mkdirSync, existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { createClient } from "@supabase/supabase-js";
import { pyIso } from "../lib/core";

for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const DRY = process.argv.includes("--dry-run");
const FORCE = process.argv.includes("--force");
const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Missing ${k} (put it in api/.env.local)`); process.exit(1); } return v; };
const EMERGENT = need("EMERGENT_URL").replace(/\/+$/, "");
const TOKEN = need("MIGRATION_EXPORT_TOKEN");
const OUT = "emergent-export";
mkdirSync(OUT, { recursive: true });

// Mongo collection -> Postgres table. Caches are rebuilt on demand, so they are not copied.
const TABLES: Record<string, string> = {
  users: "profiles", food_logs: "food_logs", water_logs: "water_logs", exercise_logs: "exercise_logs", weight_logs: "weight_logs",
  ai_usage: "ai_usage", analytics_events: "analytics_events", mood_checkins: "mood_checkins", saved_meals: "saved_meals",
  friendships: "friendships", blocks: "blocks", referrals: "referrals", social_posts: "social_posts",
  push_tokens: "push_tokens", push_log: "push_log", billing_events: "billing_events",
  target_history: "target_history", // which goal applied on each past day (consistency stats)
  deletion_retry: "deletion_retry", // RevenueCat erasures still owed for already-deleted accounts
};
// Caches are rebuilt on demand; auth_rate_limits belonged to Emergent's own password login (Supabase Auth replaces it).
const SKIP = new Set(["search_cache", "product_cache", "usda_portions", "auth_rate_limits"]);
const ORDER = Object.keys(TABLES); // profiles first: everything else points at a profile

async function exportGet(path: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(`${EMERGENT}/api/admin/export${path}`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(120_000) });
      if (r.status === 404 && path === "/collections") throw new Error("Export is not enabled on Emergent (deploy this branch there and set MIGRATION_EXPORT_TOKEN, 32+ characters).");
      if (r.status === 401) throw new Error("Emergent rejected MIGRATION_EXPORT_TOKEN.");
      if (!r.ok && r.status >= 500 && attempt < 4) throw Object.assign(new Error(`HTTP ${r.status}`), { retry: true });
      return r;
    } catch (e: any) {
      if (attempt >= 4 || (!e.retry && e.name !== "TimeoutError" && !/fetch failed/.test(e.message))) throw e;
      await new Promise(res => setTimeout(res, attempt * 2000));
    }
  }
}

/** MongoDB canonical Extended JSON -> plain values (ObjectId -> 24-hex string, dates -> Date). */
function plain(v: any): any {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") {
    if ("$oid" in v) return v.$oid;
    if ("$date" in v) { const d = v.$date; return new Date(typeof d === "object" ? Number(d.$numberLong) : d); }
    if ("$numberInt" in v) return Number(v.$numberInt);
    if ("$numberLong" in v) return Number(v.$numberLong);
    if ("$numberDouble" in v) return Number(v.$numberDouble);
    if ("$numberDecimal" in v) return Number(v.$numberDecimal);
    if ("$binary" in v || "$regularExpression" in v) return null;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  }
  return v;
}

async function download(): Promise<Record<string, any[]>> {
  const info = plain(await (await exportGet("/collections")).json());
  console.log(`Emergent database "${info.db}"${info.maintenance ? " (maintenance mode ON)" : ""}`);
  if (!info.maintenance) console.log("  Note: maintenance mode is off, so people can still write. Turn it on for the final copy.");
  const all: Record<string, any[]> = {};
  for (const c of info.collections as { name: string; count: number }[]) {
    if (SKIP.has(c.name)) continue;
    const file = join(OUT, `${c.name}.jsonl`);
    writeFileSync(file, "");
    const docs: any[] = [];
    let after: string | null = null;
    do {
      const q: string = `?limit=1000${after ? `&after=${encodeURIComponent(after)}` : ""}`;
      const page: any = await (await exportGet(`/collection/${encodeURIComponent(c.name)}${q}`)).json();
      for (const d of page.docs) { appendFileSync(file, JSON.stringify(d) + "\n"); docs.push(plain(d)); }
      after = page.next_after;
    } while (after);
    all[c.name] = docs;
    console.log(`  ${c.name}: ${docs.length} downloaded`);
    if (!TABLES[c.name]) console.log(`    ! no table for "${c.name}"; kept only in ${file}`);
  }
  return all;
}

/** Apple subject id of an Emergent Sign in with Apple account (users.auth_providers[{provider: "apple", subject}]). */
function appleSubject(u: Record<string, any>): string | null {
  for (const p of Array.isArray(u.auth_providers) ? u.auth_providers : [])
    if (p && typeof p === "object" && p.provider === "apple" && p.subject) return String(p.subject);
  return u.apple_sub ? String(u.apple_sub) : null;
}

type Col = { name: string; type: string; nullable: boolean; hasDefault: boolean };

function jsonSafe(v: any): any {
  if (v instanceof Date) return pyIso(v);
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  return v;
}

function toColumn(value: any, col: Col): any {
  if (value === undefined || value === null) return null;
  switch (col.type) {
    case "jsonb": return jsonSafe(value); // dates inside JSON are stored as Python ISO strings ("...+00:00"), as the API writes them
    case "ARRAY": return (Array.isArray(value) ? value : [value]).map(String);
    case "timestamp with time zone": return value instanceof Date ? value : new Date(value);
    case "integer": case "bigint": return typeof value === "number" ? Math.round(value) : Number.isFinite(Number(value)) ? Math.round(Number(value)) : null;
    case "double precision": return Number.isFinite(Number(value)) ? Number(value) : null;
    case "boolean": return !!value;
    default: return value instanceof Date ? value.toISOString() : typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}

async function main() {
  const data = await download();
  // Test accounts never reach production: the seeded @nomnom.app logins (demo, nomvis, showcase, alex, ...; the demo one
  // had a published password) and every @example.com address used by test runs. Their logs, posts and friendships go too.
  const isTestEmail = (e: string) => /@(nomnom\.app|example\.com)$/.test(e);
  const testUsers = (data.users ?? []).filter(u => isTestEmail(String(u.email ?? "").trim().toLowerCase()));
  const skipped = new Set(testUsers.map(u => String(u._id)));
  if (skipped.size) {
    writeFileSync(join(OUT, "skipped-test-accounts.txt"), testUsers.map(u => String(u.email).toLowerCase()).sort().join("\n") + "\n");
    for (const coll of Object.keys(data)) {
      data[coll] = (data[coll] ?? []).filter((d: any) => !skipped.has(String(d._id)) && !skipped.has(String(d.user_id ?? ""))
        && !(Array.isArray(d.users) && d.users.some((x: unknown) => skipped.has(String(x)))));
    }
    console.log(`Skipping ${skipped.size} test account(s) and their data (list: ./${OUT}/skipped-test-accounts.txt).`);
  }
  if (DRY) { console.log(`\nDry run: downloaded to ./${OUT}. Nothing written to Supabase.`); return; }

  const sql = postgres(need("DATABASE_URL"), { prepare: false, max: 4, onnotice: () => {} });
  const supa = createClient(need("SUPABASE_URL"), need("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
  const report: string[] = [];
  const userIds = new Set((data.users ?? []).map(u => u._id));
  // Safety: once people use the new app, Supabase holds newer data than Emergent. A re-run would overwrite it.
  const exportedLogs = (data.food_logs ?? []).map((d: any) => String(d._id));
  const [{ n: newer }] = await sql`select count(*)::int as n from food_logs where not (id = any(${exportedLogs}))`;
  if (newer > 0 && !FORCE) {
    console.error(`\nStopped: Supabase already has ${newer} food log(s) that are not in the Emergent export, so people are using the new app.`
      + `\nRunning the import now would overwrite their newer data. If this is still a practice copy, wipe it first or pass --force.`);
    await sql.end(); process.exit(1);
  }

  for (const coll of ORDER) {
    const docs = data[coll];
    if (!docs?.length) continue;
    const table = TABLES[coll];
    const cols: Col[] = (await sql`select column_name as name, data_type as type, is_nullable = 'YES' as nullable, column_default is not null as "hasDefault"
      from information_schema.columns where table_schema = 'public' and table_name = ${table}`) as any;
    const byName = new Map(cols.map(c => [c.name, c]));
    // Tables whose natural key is unique too upsert on it, so a re-run never collides with a row the new API created.
    const pk = table === "push_log" ? ["user_id", "kind", "day"]
      : table === "target_history" ? ["user_id", "effective_from"]
      : table === "deletion_retry" ? ["provider", "app_user_id"] : ["id"];
    const dropped = new Map<string, number>();
    let skipped = 0;
    const rows: Record<string, any>[] = [];
    for (const d of docs) {
      const src: Record<string, any> = { ...d, id: d._id };
      delete src._id;
      if (table === "profiles") {
        // Sign in with Apple: keep the Apple subject id (lib/auth.ts claims the profile by it; account deletion revokes the
        // stored Apple refresh token). apple_link_open lets that Apple identity take over the email login created below if
        // Supabase ends up giving it a separate login (e.g. a Hide My Email address that differs from the stored one).
        src.has_password = Boolean(src.password_hash);
        const apple = appleSubject(src);
        if (apple) { src.apple_sub = apple; src.apple_link_open = true; }
        delete src.password_hash; delete src.auth_user_id;
      }
      if (table === "friendships" && Array.isArray(src.users)) src.pair_key = [...src.users].map(String).sort().join(":");
      if (table === "push_log") delete src.id;
      if (table === "deletion_retry") src.app_user_id = String(src.app_user_id ?? "");
      const owner = src.user_id ?? src.blocker;
      if (table !== "profiles" && owner !== undefined && !userIds.has(owner)) { skipped++; continue; } // belongs to a deleted account
      const row: Record<string, any> = {};
      const extra: Record<string, any> = {};
      for (const [k, v] of Object.entries(src)) {
        const col = byName.get(k);
        if (col && k !== "extra") row[k] = toColumn(v, col);
        else if (table === "profiles") extra[k] = v;
        else dropped.set(k, (dropped.get(k) ?? 0) + 1);
      }
      if (table === "profiles") row.extra = toColumn({ ...(src.extra ?? {}), ...extra }, byName.get("extra")!);
      // Leave defaults to Postgres for missing/empty values on NOT NULL columns.
      for (const [k, v] of Object.entries(row)) { const c = byName.get(k)!; if (v === null && !c.nullable && c.hasDefault) delete row[k]; }
      rows.push(row);
    }
    // One column set per batch, so every row gets the same columns (missing ones fall back to defaults via coalesce-free upsert).
    const groups = new Map<string, Record<string, any>[]>();
    for (const r of rows) { const key = Object.keys(r).sort().join(","); groups.set(key, [...(groups.get(key) ?? []), r]); }
    let written = 0;
    for (const [key, group] of groups) {
      const columns = key.split(",");
      const updates = columns.filter(c => !pk.includes(c) && !(table === "profiles" && c === "auth_user_id"));
      for (let i = 0; i < group.length; i += 500) {
        const batch = group.slice(i, i + 500);
        await sql`insert into ${sql(table)} ${sql(batch as any, columns)}
          on conflict (${sql(pk)}) do ${updates.length ? sql`update set ${sql.unsafe(updates.map(c => `"${c}" = excluded."${c}"`).join(", "))}` : sql`nothing`}`;
        written += batch.length;
      }
    }
    const line = `${table}: ${written}/${docs.length} written${skipped ? `, ${skipped} skipped (account no longer exists)` : ""}${dropped.size ? `, fields not copied: ${[...dropped].map(([k, n]) => `${k}(${n})`).join(" ")}` : ""}`;
    console.log(line); report.push(line);
  }

  // Logins. The profile is linked to its login by email on first sign-in too, so a failure here is recoverable.
  let withPassword = 0, needReset = 0, existed = 0, appleUsers = 0;
  const resetList: string[] = [];
  const appleList: string[] = [];
  for (const u of data.users ?? []) {
    const email = String(u.email ?? "").trim().toLowerCase();
    if (!email) continue;
    if (!u.password_hash && appleSubject(u)) {
      // Apple-only account: a confirmed, password-less login with the same email. Signing in with Apple links to it
      // (Supabase matches the verified email) or claims the profile by Apple subject id. Never a password reset.
      appleUsers++; appleList.push(email);
      const res = await supa.auth.admin.createUser({ email, email_confirm: true, user_metadata: { name: u.name ?? "", migrated_from: "emergent" } });
      if (res.error) {
        if (!/already|registered|exists/i.test(res.error.message)) console.log(`  ! login for ${email} (Apple) failed: ${res.error.message}`);
        continue;
      }
      if (res.data.user) await sql`update profiles set auth_user_id = ${res.data.user.id} where id = ${u._id} and auth_user_id is null`;
      continue;
    }
    const base = { email, email_confirm: true, user_metadata: { name: u.name ?? "", migrated_from: "emergent" } };
    let res = u.password_hash ? await supa.auth.admin.createUser({ ...base, password_hash: u.password_hash } as any) : null;
    if (res && !res.error) withPassword++;
    else if (res?.error && /already|registered|exists/i.test(res.error.message)) { existed++; continue; }
    else {
      res = await supa.auth.admin.createUser(base);
      if (res.error) {
        if (/already|registered|exists/i.test(res.error.message)) { existed++; continue; }
        console.log(`  ! login for ${email} failed: ${res.error.message}`); resetList.push(email); continue;
      }
      needReset++; resetList.push(email);
    }
    if (res?.data.user) await sql`update profiles set auth_user_id = ${res.data.user.id} where id = ${u._id} and auth_user_id is null`;
  }
  const loginLine = `logins: ${withPassword} kept their password, ${needReset} need "Forgot password?", ${existed} already existed, `
    + `${appleUsers} Apple sign-in users (sign in with Apple as before; no reset needed)`;
  console.log(loginLine); report.push(loginLine);
  if (resetList.length) writeFileSync(join(OUT, "needs-password-reset.txt"), resetList.join("\n") + "\n");
  if (appleList.length) writeFileSync(join(OUT, "apple-sign-in-users.txt"), appleList.join("\n") + "\n");

  // Photos.
  const doneFile = join(OUT, "photos-done.txt");
  const done = new Set(existsSync(doneFile) ? readFileSync(doneFile, "utf8").split("\n").filter(Boolean) : []);
  const { paths } = await (await exportGet("/photo-paths")).json() as { paths: string[] };
  let copied = 0, missing = 0;
  const bucket = process.env.SUPABASE_STORAGE_BUCKET || "meal-photos";
  for (const path of paths) {
    if (done.has(path)) continue;
    const r = await exportGet(`/photo?path=${encodeURIComponent(path)}`);
    if (!r.ok) { missing++; continue; }
    const body = new Uint8Array(await r.arrayBuffer());
    const { error } = await supa.storage.from(bucket).upload(path, body, { contentType: r.headers.get("content-type") || "image/jpeg", upsert: true });
    if (error) { console.log(`  ! photo ${path}: ${error.message}`); continue; }
    appendFileSync(doneFile, path + "\n"); copied++;
  }
  const photoLine = `photos: ${copied} copied, ${done.size} already copied earlier, ${missing} missing on Emergent (of ${paths.length})`;
  console.log(photoLine); report.push(photoLine);

  // Check: every user ID must now exist in Supabase.
  const [{ n }] = await sql`select count(*)::int as n from profiles where id = any(${[...userIds]})`;
  const check = `check: ${n}/${userIds.size} users present in Supabase with the same ID`;
  console.log(check); report.push(check);
  writeFileSync(join(OUT, "import-report.txt"), report.join("\n") + "\n");
  await sql.end();
  if (n !== userIds.size) process.exit(2);
}

main().catch(e => { console.error(e?.message ?? e); process.exit(1); });
