// Shared helpers: config, database, auth, time zones, IDs, number formatting, errors.
// Ported from the old FastAPI backend (backend/core.py). Behaviour is kept identical where the app depends on it.
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { pyRoundExact } from "./pyfmt";

// --- errors ----------------------------------------------------------------------
/** Thrown anywhere in a handler; the router turns it into `{ detail }` with this status (same shape as FastAPI). */
export class HttpError extends Error {
  constructor(public status: number, public detail: string, public headers?: Record<string, string>) {
    super(detail);
  }
}
export const httpError = (status: number, detail: string) => new HttpError(status, detail);

// --- config ----------------------------------------------------------------------
export const env = (name: string, fallback = "") => (process.env[name] ?? fallback).trim();
export const APP_NAME = () => env("APP_NAME", "nomnom");
export const APP_PUBLIC_URL = () => env("APP_PUBLIC_URL").replace(/\/$/, "");
export const USDA_API_KEY = () => env("USDA_API_KEY") || "DEMO_KEY"; // DEMO_KEY = official USDA public key, 30 req/hr
export const MEALS = ["breakfast", "lunch", "dinner", "snacks"] as const;
export type Meal = (typeof MEALS)[number];

// Photo scan + Describe Meal draw from ONE shared daily pool ("AI logs"); legacy per-type keys in an override still map here.
export const AI_POOLS: Record<string, string> = { meal_photo_scan: "ai_log", natural_language_parse: "ai_log" };
const DEFAULT_LIMITS: Record<string, number> = { ai_log: 3, meal_recommendation: 2, exercise_parse: 3 };
/** Free-tier daily limits per pool. Override with FREE_AI_LIMITS='{"ai_log":3,...}'. */
export function freeAiLimits(): Record<string, number> {
  try {
    const override = JSON.parse(env("FREE_AI_LIMITS") || "{}");
    return { ...DEFAULT_LIMITS, ...Object.fromEntries(Object.entries(override).map(([k, n]) => [AI_POOLS[k] ?? k, n as number])) };
  } catch {
    return DEFAULT_LIMITS;
  }
}
/** The pool a usage type counts against, and every usage type that shares it. */
export function poolTypes(usageType: string): [string, string[]] {
  const pool = AI_POOLS[usageType] ?? usageType;
  const types = Object.entries(AI_POOLS).filter(([, p]) => p === pool).map(([t]) => t);
  return [pool, types.length ? types : [usageType]];
}

// --- database --------------------------------------------------------------------
// Direct Postgres connection (Supabase → Project Settings → Database → connection pooler, transaction mode, port 6543).
type Sql = postgres.Sql<Record<string, never>>;
let _sql: Sql | null = null;
export function sql(): Sql {
  if (!_sql) {
    const url = env("DATABASE_URL");
    if (!url) throw new HttpError(503, "The NomNom service is not configured yet.");
    _sql = postgres(url, {
      prepare: false, // required for Supabase's transaction pooler
      max: Number(env("DB_POOL_MAX", "3")),
      idle_timeout: 20,
      connect_timeout: 10,
      transform: { undefined: null },
      types: { numeric: { to: 1700, from: [1700], serialize: (v: number) => String(v), parse: (v: string) => Number(v) } } as never,
    }) as Sql;
  }
  return _sql;
}
/** For tests: point the module at another database. */
export function setSqlForTests(s: Sql | null) {
  _sql = s;
}
export const json = (v: unknown) => sql().json(v as postgres.JSONValue);

// --- Supabase (auth + storage) ---------------------------------------------------
let _admin: SupabaseClient | null = null;
export function supabaseAdmin(): SupabaseClient {
  if (!_admin) {
    const url = env("SUPABASE_URL") || env("NEXT_PUBLIC_SUPABASE_URL");
    const key = env("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) throw new HttpError(503, "Account services are not configured.");
    _admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _admin;
}
export function setSupabaseForTests(c: SupabaseClient | null) {
  _admin = c;
}

// --- IDs -------------------------------------------------------------------------
// 24-hex IDs in MongoDB ObjectId layout (4-byte seconds timestamp first), so IDs created now sort after migrated ones
// and stay compatible with RevenueCat app user IDs and feed cursors.
let counter = randomBytes(3).readUIntBE(0, 3);
const processRandom = randomBytes(5);
export function newId(at: Date = new Date()): string {
  const b = Buffer.alloc(12);
  b.writeUInt32BE(Math.floor(at.getTime() / 1000), 0);
  processRandom.copy(b, 4);
  counter = (counter + 1) % 0xffffff;
  b.writeUIntBE(counter, 9, 3);
  return b.toString("hex");
}
export const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{24}$/.test(v);
export function oid(value: string | undefined | null, what = "id"): string {
  const v = (value ?? "").toLowerCase();
  if (!isId(v)) throw new HttpError(400, `Invalid ${what}`);
  return v;
}

// --- numbers (match Python semantics) --------------------------------------------
/** Python's round(): half-to-even on the exact binary value (round(2.5) == 2, round(2.675, 2) == 2.67). */
export function pyRound(x: number, digits = 0): number {
  return pyRoundExact(x, digits);
}
/** Python's int(): truncate toward zero. */
export const pyInt = (x: number) => Math.trunc(Number(x) || 0);
export const num = (v: unknown, d = 0) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : d;
};

// --- time helpers ----------------------------------------------------------------
// The app sends JS getTimezoneOffset() in X-TZ-Offset (minutes, positive WEST of UTC). Days are plain "YYYY-MM-DD".
export const nowUtc = () => new Date();
const MIN = 60_000;
const DAY = 86_400_000;
export function tzFrom(header: string | null): number {
  const v = Number.parseInt(header ?? "", 10);
  return Number.isFinite(v) ? Math.max(-840, Math.min(840, v)) : 0;
}
/** A "local wall clock" Date: its UTC fields read as the user's local time. */
export const localNow = (tz: number, at: Date = nowUtc()) => new Date(at.getTime() - tz * MIN);
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const localToday = (tz: number, at: Date = nowUtc()) => isoDay(localNow(tz, at));
export const addDays = (day: string, n: number) => isoDay(new Date(Date.parse(day + "T00:00:00Z") + n * DAY));
export function parseDay(s: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z")) || isoDay(new Date(s + "T00:00:00Z")) !== s)
    throw new HttpError(400, "Invalid date; use YYYY-MM-DD");
  return s;
}
/** UTC instants [start, end) of a local day. */
export function dayBounds(day: string, tz: number): [Date, Date] {
  const start = new Date(Date.parse(day + "T00:00:00Z") + tz * MIN);
  return [start, new Date(start.getTime() + DAY)];
}
export const toLocalDay = (dt: Date, tz: number) => isoDay(new Date(new Date(dt).getTime() - tz * MIN));
export function inferMeal(tz: number, at: Date = nowUtc()): Meal {
  const l = localNow(tz, at);
  const h = l.getUTCHours() + l.getUTCMinutes() / 60;
  return h < 10.5 ? "breakfast" : h < 14.5 ? "lunch" : h < 20 ? "dinner" : "snacks";
}
/** ISO weekday 1 (Mon) … 7 (Sun) of a "YYYY-MM-DD". */
export const isoWeekday = (day: string) => ((new Date(day + "T00:00:00Z").getUTCDay() + 6) % 7) + 1;
/** ISO week key, e.g. "2026-W49" (same as Python's isocalendar()). */
export function weekKey(day: string): string {
  const d = new Date(day + "T00:00:00Z");
  const wd = isoWeekday(day);
  d.setUTCDate(d.getUTCDate() + 4 - wd); // Thursday of this ISO week decides the year
  const year = d.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((d.getTime() - jan1) / DAY / 7) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}
/** Python datetime.isoformat() for aware UTC datetimes: "2026-12-08T03:25:02.791000+00:00". */
export function pyIso(v: Date | string | null | undefined): string | null {
  if (v == null) return null;
  const d = typeof v === "string" ? new Date(v) : v;
  if (Number.isNaN(d.getTime())) return typeof v === "string" ? v : null;
  const s = d.toISOString(); // 2026-12-08T03:25:02.791Z
  const ms = d.getUTCMilliseconds();
  return ms ? s.replace(/\.(\d{3})Z$/, ".$1000+00:00") : s.replace(/\.\d{3}Z$/, "+00:00");
}

// --- misc ------------------------------------------------------------------------
export const log = {
  info: (...a: unknown[]) => console.log("[nomnom]", ...a),
  warn: (...a: unknown[]) => console.warn("[nomnom]", ...a),
  error: (...a: unknown[]) => console.error("[nomnom]", ...a),
};
export const clip = (s: unknown, n: number) => String(s ?? "").slice(0, n);
