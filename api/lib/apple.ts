// Sign in with Apple: revoke NomNom's grant when an account is deleted (App Store guideline 5.1.1(v)); ported from
// apple_auth.py. Sign-in itself is Supabase Auth now; this module only exchanges an authorization code for the refresh
// token Apple requires for revocation, and revokes it. Everything is best-effort: without the Apple key configured
// (APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY) it does nothing and never blocks the caller.
import { createPrivateKey, sign } from "node:crypto";
import { env, log } from "./core";

const APPLE_ISSUER = "https://appleid.apple.com";
const TOKEN_URL = "https://appleid.apple.com/auth/token";
const REVOKE_URL = "https://appleid.apple.com/auth/revoke";

/** The Services/App ID the tokens were issued to: the app's bundle ID for native Sign in with Apple. */
export const appleClientId = () => env("APPLE_CLIENT_ID") || env("APPLE_BUNDLE_ID") || "com.nomappsllc.nomnom";

function credentials(): { team: string; kid: string; pem: string } | null {
  const team = env("APPLE_TEAM_ID"), kid = env("APPLE_KEY_ID");
  let pem = env("APPLE_PRIVATE_KEY");
  if (!team || !kid || !pem) return null;
  pem = pem.replaceAll("\\n", "\n").trim().replace(/^"|"$/g, "");
  if (!pem.includes("BEGIN")) {
    // Bare base64 body pasted from the .p8 -> re-wrap as PEM (64-char lines).
    const body = pem.replace(/\s+/g, "");
    pem = `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
  }
  return { team, kid, pem };
}

export const revocationConfigured = () => credentials() !== null;

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** ES256 client secret JWT (5 minutes), as Apple's token/revoke endpoints require. */
export function clientSecret(now = Math.floor(Date.now() / 1000)): string | null {
  const c = credentials();
  if (!c) return null;
  try {
    const head = b64url(JSON.stringify({ alg: "ES256", kid: c.kid, typ: "JWT" }));
    const body = b64url(JSON.stringify({ iss: c.team, iat: now, exp: now + 300, aud: APPLE_ISSUER, sub: appleClientId() }));
    const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: createPrivateKey(c.pem), dsaEncoding: "ieee-p1363" });
    return `${head}.${body}.${b64url(sig)}`;
  } catch (e) {
    log.warn("Apple client secret could not be built (check APPLE_PRIVATE_KEY)", (e as Error)?.name);
    return null;
  }
}

async function postForm(url: string, data: Record<string, string>) {
  return fetch(url, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data).toString(), signal: AbortSignal.timeout(10_000),
  });
}

/** Replaceable in tests. Exchanges a one-time authorization code for a refresh token; null when unavailable. */
export let exchangeCodeForRefreshToken = async (code: string): Promise<string | null> => {
  const secret = clientSecret();
  if (!secret || !code) return null;
  try {
    const r = await postForm(TOKEN_URL, { client_id: appleClientId(), client_secret: secret, code, grant_type: "authorization_code" });
    if (r.status === 200) return (await r.json())?.refresh_token ?? null;
    // invalid_grant = our credentials are fine but the code is bad/used; invalid_client = check the APPLE_* settings.
    const err = await r.json().then(j => String(j?.error ?? ""), () => "");
    log.warn("Apple code exchange failed", `${r.status} ${err.slice(0, 40)}`);
    return null;
  } catch {
    return null;
  }
};

/** Replaceable in tests. True when Apple confirmed the revocation. Never throws. */
export let revokeRefreshToken = async (token: string): Promise<boolean> => {
  const secret = clientSecret();
  if (!secret || !token) return false;
  try {
    const r = await postForm(REVOKE_URL, { client_id: appleClientId(), client_secret: secret, token, token_type_hint: "refresh_token" });
    return r.status === 200;
  } catch {
    return false;
  }
};

export function setAppleForTests(s: { exchange?: typeof exchangeCodeForRefreshToken; revoke?: typeof revokeRefreshToken }) {
  if (s.exchange) exchangeCodeForRefreshToken = s.exchange;
  if (s.revoke) revokeRefreshToken = s.revoke;
}
