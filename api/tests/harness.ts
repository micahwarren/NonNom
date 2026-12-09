// Test harness: a fresh database on a local Postgres (TEST_DATABASE_URL, default postgresql://postgres@127.0.0.1:54329),
// Supabase's auth/storage schemas stubbed, supabase/setup.sql applied, and fake login tokens ("token:<email>").
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { setSqlForTests } from "../lib/core";
import { setVerifyTokenForTests } from "../lib/auth";
import { setAiTextForTests } from "../lib/ai";
import { setStorageForTests } from "../lib/storage";
import { PRIVACY_VERSION, TERMS_VERSION } from "../lib/legalDocs";
import { dispatch } from "../lib/router";
import "../lib/routes";

const BASE = process.env.TEST_DATABASE_URL || "postgresql://postgres@127.0.0.1:54329";
export type TestDb = { sql: postgres.Sql; close: () => Promise<void> };

export async function freshDb(): Promise<TestDb> {
  const name = "t_" + randomUUID().replace(/-/g, "").slice(0, 12);
  const admin = postgres(`${BASE}/postgres`, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  await admin.end();
  const sql = postgres(`${BASE}/${name}`, { max: 4, onnotice: () => {}, prepare: false, transform: { undefined: null } });
  await sql.unsafe(`
    create role anon nologin; create role authenticated nologin;
    create schema auth; create table auth.users (id uuid primary key, email text);
    create schema storage; create table storage.buckets (id text primary key, name text, public boolean);
  `).catch(async () => {
    await sql.unsafe(`create schema if not exists auth; create table if not exists auth.users (id uuid primary key, email text);
      create schema if not exists storage; create table if not exists storage.buckets (id text primary key, name text, public boolean);`);
  });
  await sql.unsafe(readFileSync(new URL("../../supabase/setup.sql", import.meta.url), "utf8"));
  // Fake logins have no auth.users rows; the link to Supabase Auth is checked in production only.
  await sql.unsafe(`alter table profiles drop constraint if exists profiles_auth_user_id_fkey`);
  setSqlForTests(sql as never);
  return {
    sql,
    close: async () => {
      setSqlForTests(null);
      await sql.end();
      const a = postgres(`${BASE}/postgres`, { max: 1, onnotice: () => {} });
      await a.unsafe(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}

// Fake Supabase accounts: token "token:<email>" → auth user with a stable uuid per email.
const accounts = new Map<string, { id: string; email: string; email_confirmed_at: string | null; user_metadata: Record<string, unknown>; [k: string]: unknown }>();
/** `auth` adds Supabase user fields (app_metadata, identities) for provider tests. */
export function account(email: string, meta: Record<string, unknown> = {}, { confirmed = true, auth = {} as Record<string, unknown> } = {}) {
  let a = accounts.get(email);
  if (!a) {
    a = { id: randomUUID(), email, email_confirmed_at: confirmed ? new Date().toISOString() : null, user_metadata: { name: email.split("@")[0], terms_version: TERMS_VERSION, privacy_version: PRIVACY_VERSION, ...meta }, ...auth };
    accounts.set(email, a);
  }
  return `token:${email}`;
}
setVerifyTokenForTests(async t => (t.startsWith("token:") ? accounts.get(t.slice(6)) ?? null : null));
export async function ensureAuthRow(sql: postgres.Sql, email: string) {
  const a = accounts.get(email)!;
  await sql`insert into auth.users (id, email) values (${a.id}, ${email}) on conflict do nothing`;
}

// Fake AI + storage by default; tests override as needed.
export const aiReplies: string[] = [];
setAiTextForTests(async () => aiReplies.shift() ?? '{"items": []}');
export const objects = new Map<string, { data: Uint8Array; contentType: string }>();
setStorageForTests({
  putObject: async (p, data, contentType) => void objects.set(p, { data, contentType }),
  getObject: async p => {
    const o = objects.get(p);
    if (!o) throw new Error("missing");
    return o;
  },
  removeObjects: async ps => ps.forEach(p => objects.delete(p)),
  listObjects: async prefix => [...objects.keys()].filter(k => k.startsWith(prefix)),
});

export async function call(method: string, path: string, opts: { token?: string; body?: unknown; tz?: number } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-TZ-Offset": String(opts.tz ?? 0) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await dispatch(new Request(`http://test.local/api${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }));
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
