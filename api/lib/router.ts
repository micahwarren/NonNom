// Tiny router: one Next.js catch-all route (app/api/[...path]/route.ts) dispatches to handlers registered here.
// Paths and status codes match the old FastAPI backend exactly, so the app's API client works unchanged.
import { HttpError, tzFrom, log } from "./core";
import { currentUser, type User } from "./auth";

export type Ctx = {
  req: Request;
  params: Record<string, string>;
  query: URLSearchParams;
  tz: number;
  /** Parsed JSON body ({} when empty). */
  body: () => Promise<Record<string, unknown>>;
  /** The signed-in user (401 if not signed in). Cached per request. */
  user: () => Promise<User>;
};
export type Handler = (ctx: Ctx) => Promise<unknown> | unknown;
type Route = { method: string; parts: string[]; handler: Handler; status: number };

const routes: Route[] = [];
export function route(method: string, path: string, handler: Handler, status = 200) {
  routes.push({ method, parts: path.split("/").filter(Boolean), handler, status });
}
export const get = (p: string, h: Handler, s?: number) => route("GET", p, h, s);
export const post = (p: string, h: Handler, s?: number) => route("POST", p, h, s);
export const patch = (p: string, h: Handler, s?: number) => route("PATCH", p, h, s);
export const del = (p: string, h: Handler, s?: number) => route("DELETE", p, h, s);

function match(r: Route, parts: string[]): Record<string, string> | null {
  const params: Record<string, string> = {};
  for (let i = 0; i < r.parts.length; i++) {
    const p = r.parts[i];
    if (p.startsWith("*")) {
      params[p.slice(1)] = parts.slice(i).map(decodeURIComponent).join("/");
      return parts.length > i ? params : null;
    }
    if (i >= parts.length) return null;
    if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(parts[i]);
    else if (p !== parts[i]) return null;
  }
  return parts.length === r.parts.length ? params : null;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Authorization,Content-Type,X-TZ-Offset",
};
const send = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS, ...headers },
  });

export async function dispatch(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api/, "").split("/").filter(Boolean);
  let found: Route | undefined;
  let params: Record<string, string> | null = null;
  let pathMatched = false;
  for (const r of routes) {
    const m = match(r, parts);
    if (!m) continue;
    pathMatched = true;
    if (r.method === req.method || (req.method === "HEAD" && r.method === "GET")) {
      found = r;
      params = m;
      break;
    }
  }
  if (!found || !params) return send(pathMatched ? 405 : 404, { detail: pathMatched ? "Method Not Allowed" : "Not Found" });

  let bodyCache: Record<string, unknown> | null = null;
  let userCache: Promise<User> | null = null;
  const ctx: Ctx = {
    req,
    params,
    query: url.searchParams,
    tz: tzFrom(req.headers.get("x-tz-offset")),
    body: async () => {
      if (bodyCache) return bodyCache;
      const text = await req.text();
      if (!text) return (bodyCache = {});
      try {
        const v = JSON.parse(text);
        if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error();
        return (bodyCache = v);
      } catch {
        throw new HttpError(422, "Invalid JSON body");
      }
    },
    user: () => (userCache ??= currentUser(req, url)),
  };
  try {
    const result = await found.handler(ctx);
    if (result instanceof Response) return result;
    return send(found.status, result);
  } catch (e) {
    if (e instanceof ValidationError) return send(422, { detail: e.errors });
    if (e instanceof HttpError) return send(e.status, { detail: e.detail }, e.headers);
    log.error(`${req.method} ${url.pathname} failed`, e);
    return send(500, { detail: "Internal Server Error" });
  }
}

// --- validation (pydantic-style 422 errors: { detail: [{ loc, msg, type }] }) ------
export class ValidationError extends Error {
  constructor(public errors: { loc: (string | number)[]; msg: string; type: string }[]) {
    super(errors[0]?.msg ?? "Invalid input");
  }
}
export const invalid = (field: string, msg: string): never => {
  throw new ValidationError([{ loc: ["body", field], msg, type: "value_error" }]);
};
type NumOpts = { min?: number; max?: number; gt?: number; int?: boolean };
type StrOpts = { min?: number; max?: number };
/** Field readers. `opt*` return undefined when the field is absent or null. */
export const v = {
  num(b: Record<string, unknown>, k: string, o: NumOpts & { default?: number } = {}): number {
    const raw = b[k];
    if (raw === undefined || raw === null) {
      if (o.default !== undefined) return o.default;
      return invalid(k, "Field required");
    }
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
    if (!Number.isFinite(n)) return invalid(k, "Input should be a valid number");
    if (o.int && !Number.isInteger(n)) return invalid(k, "Input should be a valid integer");
    if (o.min !== undefined && n < o.min) return invalid(k, `Input should be greater than or equal to ${o.min}`);
    if (o.gt !== undefined && n <= o.gt) return invalid(k, `Input should be greater than ${o.gt}`);
    if (o.max !== undefined && n > o.max) return invalid(k, `Input should be less than or equal to ${o.max}`);
    return n;
  },
  optNum(b: Record<string, unknown>, k: string, o: NumOpts = {}): number | undefined {
    return b[k] === undefined || b[k] === null ? undefined : v.num(b, k, o);
  },
  str(b: Record<string, unknown>, k: string, o: StrOpts & { default?: string } = {}): string {
    const raw = b[k];
    if (raw === undefined || raw === null) {
      if (o.default !== undefined) return o.default;
      return invalid(k, "Field required");
    }
    if (typeof raw !== "string") return invalid(k, "Input should be a valid string");
    if (o.min !== undefined && raw.length < o.min) return invalid(k, `String should have at least ${o.min} character${o.min === 1 ? "" : "s"}`);
    if (o.max !== undefined && raw.length > o.max) return invalid(k, `String should have at most ${o.max} characters`);
    return raw;
  },
  optStr(b: Record<string, unknown>, k: string, o: StrOpts = {}): string | undefined {
    return b[k] === undefined || b[k] === null ? undefined : v.str(b, k, o);
  },
  bool(b: Record<string, unknown>, k: string, d = false): boolean {
    const raw = b[k];
    if (raw === undefined || raw === null) return d;
    if (typeof raw !== "boolean") return invalid(k, "Input should be a valid boolean");
    return raw;
  },
  optBool(b: Record<string, unknown>, k: string): boolean | undefined {
    return b[k] === undefined || b[k] === null ? undefined : v.bool(b, k);
  },
  oneOf<T extends string>(b: Record<string, unknown>, k: string, allowed: readonly T[], d?: T): T {
    const raw = b[k];
    if (raw === undefined || raw === null) {
      if (d !== undefined) return d;
      return invalid(k, "Field required");
    }
    if (!allowed.includes(raw as T)) return invalid(k, `Input should be ${allowed.map(a => `'${a}'`).join(", ")}`);
    return raw as T;
  },
  optOneOf<T extends string>(b: Record<string, unknown>, k: string, allowed: readonly T[]): T | undefined {
    return b[k] === undefined || b[k] === null ? undefined : v.oneOf(b, k, allowed);
  },
  list<T = unknown>(b: Record<string, unknown>, k: string, o: { min?: number; max?: number; default?: T[] } = {}): T[] {
    const raw = b[k];
    if (raw === undefined || raw === null) {
      if (o.default !== undefined) return o.default;
      return invalid(k, "Field required");
    }
    if (!Array.isArray(raw)) return invalid(k, "Input should be a valid list");
    if (o.min !== undefined && raw.length < o.min) return invalid(k, `List should have at least ${o.min} item${o.min === 1 ? "" : "s"} after validation`);
    if (o.max !== undefined && raw.length > o.max) return invalid(k, `List should have at most ${o.max} items after validation`);
    return raw as T[];
  },
  obj(b: Record<string, unknown>, k: string): Record<string, unknown> | undefined {
    const raw = b[k];
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "object" || Array.isArray(raw)) return invalid(k, "Input should be a valid dictionary");
    return raw as Record<string, unknown>;
  },
};
/** Query parameter as integer with bounds (FastAPI Query(ge, le)); 422 when out of range. */
export function qInt(q: URLSearchParams, k: string, d: number, o: { min?: number; max?: number } = {}): number {
  const raw = q.get(k);
  if (raw === null || raw === "") return d;
  const n = Number(raw);
  const bad = (msg: string): never => {
    throw new ValidationError([{ loc: ["query", k], msg, type: "value_error" }]);
  };
  if (!Number.isInteger(n)) return bad("Input should be a valid integer");
  if (o.min !== undefined && n < o.min) return bad(`Input should be greater than or equal to ${o.min}`);
  if (o.max !== undefined && n > o.max) return bad(`Input should be less than or equal to ${o.max}`);
  return n;
}
export function qStr(q: URLSearchParams, k: string, o: { min?: number; max?: number; required?: boolean } = {}): string | undefined {
  const raw = q.get(k);
  const bad = (msg: string): never => {
    throw new ValidationError([{ loc: ["query", k], msg, type: "value_error" }]);
  };
  if (raw === null) return o.required ? bad("Field required") : undefined;
  if (o.min !== undefined && raw.length < o.min) return bad(`String should have at least ${o.min} characters`);
  if (o.max !== undefined && raw.length > o.max) return bad(`String should have at most ${o.max} characters`);
  return raw;
}
