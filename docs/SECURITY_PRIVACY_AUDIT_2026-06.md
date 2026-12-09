# NomNom Pre-Launch Security & Privacy Audit — 2026-06
Read-only review of /app/backend (FastAPI+Mongo) and /app/frontend (Expo).

## Owner Summary
Launch guidance: FIX SOON (fix the subscription flag before production; the rest is strong).
Overview: NomNom's account isolation, authentication, account-deletion and AI-safety engineering are genuinely well built — every user-data endpoint scopes queries to the signed-in account, Premium is verified server-side, and deletion is thorough. The main launch risk is a configuration flag that, if carried to production, lets people get Premium for free using Apple/RevenueCat test purchases. A smaller issue lets a signed-in user overload the database through username search. No cross-account data leak was found.
Confidence: MEDIUM — production environment values (especially the two enabled flags) could not be confirmed; the audited config has them ON.

### Fix First
1. **Free Premium via sandbox purchases** — With `REVENUECAT_ALLOW_SANDBOX=true`, any user making a free Apple/Google *sandbox* (test) purchase is granted real Premium. Set it to `false` in production so only paid purchases unlock Premium.
2. **Database overload via username search** — A signed-in user can send a crafted search term that becomes an unescaped database regular expression, causing heavy CPU use (slowdown/outage for everyone). Escape the input and treat it as a literal prefix.
3. **Developer time-travel endpoint enabled** — `ENABLE_DEV_TOOLS=true` exposes `/api/dev/advance-day`, letting a user shift their own history to inflate streaks/achievements. Disable in production.

## Technical Findings

### SEC-001 [HIGH] [LIKELY] Sandbox purchases grant real Premium
- Evidence: `backend/.env` `REVENUECAT_ALLOW_SANDBOX=true`; `subscriptions.py:64-92` `allow_sandbox()`/`parse_entitlement(..., sandbox_allowed=True)` → `active` true for `is_sandbox`/`test_store`.
- Path: user with sandbox/TestFlight store account -> makes free test purchase -> RevenueCat reports sandbox entitlement -> server marks `plan=premium` with no real payment.
- Boundary: Confirmed ON in the audited (preview) env; production impact depends on the deployed value. Design is otherwise correct (client flags never trusted; server verifies via RevenueCat secret key).
- Fix: Force `REVENUECAT_ALLOW_SANDBOX=false` for production builds; fail closed if unset.
- Verify: With flag false, a sandbox entitlement response yields `plan=free` (see `tests/security` patterns).
- Standards: Unrestricted Access to Sensitive Business Flows; API6:2023; CWE-841; ASVS v5.0.0 billing.
- Priority: P1

### SEC-002 [MEDIUM] [LIKELY] Username search is a NoSQL regex-injection / ReDoS sink
- Evidence: `routes_social.py:49-51` `{"username": {"$regex": f"^{q}", "$options": "i"}}` — `q` is caller input (2–30 chars), only lowercased/`@`-stripped, never regex-escaped.
- Path: authenticated user -> crafted catastrophic-backtracking pattern -> MongoDB evaluates it across user docs -> sustained DB CPU, degrading/denying service for all users; also enables wildcard username enumeration.
- Boundary: Only public profile fields are returned (no private data); impact is availability + enumeration, not data theft.
- Fix: `re.escape(q)` and anchor as a literal prefix, or use a text/index lookup; keep the length cap.
- Verify: Pattern input returns a literal-prefix match set and no elevated query time.
- Standards: A05:2025; API6:2023; CWE-943; CWE-1333; ASVS v5.0.0-1.2.4.
- Priority: P2

### SEC-003 [LOW] [CONFIRMED] Developer "advance day" endpoint reachable
- Evidence: `routes_tracking.py:592-612`; `backend/.env` `ENABLE_DEV_TOOLS=true`.
- Path: signed-in user -> `POST /api/dev/advance-day` -> shifts only their own logs/streak markers back 24h -> inflates streaks/achievements/cosmetics. Scoped to self; no cross-account effect.
- Fix: Keep `ENABLE_DEV_TOOLS` unset/false in production.
- Standards: A02:2025; API9:2023; CWE-16. Priority: P3

## Hardening
- [P3] CORS allows any origin with credentials — `server.py:107` `allow_origins=["*"], allow_credentials=True`. Auth is Bearer-token (not cookies), so exploitability is limited, but tighten to known origins.
- [P3] No rate limit on `POST /auth/login` — `routes_auth.py:143`. Password-reset flows are rate-limited; login is not. Add throttling to slow credential stuffing.
- [P3] Analytics strips only `weight`/`calories` prop keys (`routes_tracking.py:563`); other client-supplied props are stored verbatim. Keep an allowlist.
- [P3] `EXPO_PUBLIC_DEV_TOOLS` present in client env (`frontend/.env`); ensure dev UI is stripped from store builds. RevenueCat public SDK keys in the bundle are expected and not secret.

## Passed Checks (inspected, found correct)
- Object-level authorization: every food/water/weight/exercise/mood/saved-meal/social query filters on `user_id`/ownership (e.g. `routes_food.py:288,336,910`, `routes_tracking.py:97,148,274,486,499`). No client-supplied user IDs trusted; `register-push` rejects mismatched `user_id` (`push.py:34`).
- Photo access: `/files/{path}` authorizes by the caller's own upload prefix with traversal rejection (`core.py:179-186`, `routes_tracking.py:578-588`); logs cannot reference another account's photo (`routes_food.py:157-160`).
- Mass assignment: `PATCH /me`, notifications, privacy use fixed models / key allowlists — no `plan`/`unlocked_cosmetics` injection (`routes_auth.py:62-70,315-332`). Premium/cosmetics gated server-side (`routes_tracking.py:533-542`).
- Authentication: JWT HS256 with signature+expiry; `auth_version` invalidates sessions on password reset; deleted user's token fails (user lookup returns none) (`core.py:128-149`, `password_recovery.py:107-114`). Apple token verified for signature/issuer/audience (`apple_auth.py:29-32`); same-email linking avoids duplicate accounts; refresh token stored only to revoke on deletion.
- Password reset: single-use 8-digit code, 15-min expiry, 5-attempt cap, IP+email rate limits, generic responses, no code/secret logging (`password_recovery.py`).
- Account deletion: `DELETE /me` wipes all user collections, pulls the user's reactions from friends' posts, anonymizes referrals, overwrites stored photos, revokes Apple grant, and erases the RevenueCat customer with a retry queue (`routes_auth.py:348-372`, `subscriptions.py:205-241`).
- Secrets: all server secrets live only in `backend/.env` (masked); none reachable from the client bundle. Logs are redacted for JWTs/API keys (`server.py:23-62`). Validation errors do not echo request bodies (`server.py:101-106`).
- AI safety: food values clamped (`routes_food._clean_items`), estimates labelled `ai_estimate`, no PII (name/email) sent to the model; calorie floor 1000 kcal with dietitian warnings and 18+ gating (`macro_targets.py:18-60`); exercise model forbidden from outputting calories (server computes via MET). No SSRF — all outbound food/image fetches use fixed provider hosts or owned storage keys.

## Unverified / Needs Human Review
- Production values of `REVENUECAT_ALLOW_SANDBOX`, `ENABLE_DEV_TOOLS`, `ENABLE_DEMO_ACCOUNT` (audited env has the first two ON).
- Legal review of wellness/medical-advice framing and subscription/auto-renewal copy (paywall vs Terms) — out of scope for technical conclusions.
- Third-party model data-retention / training opt-out claim (privacy policy §16) cannot be verified from code.
- Dependency CVEs: `pip-audit`/`npm audit` not run (no install permitted); advisory review pending.

## Privacy Policy vs Implementation (spot check)
- "Every request scoped to your account" / "photos served only with your session" — MATCHES (`/files` auth, per-user queries).
- Deletion list (logs, photos, check-ins, analytics, reminders, friendships, reactions, referrals anonymized; RC customer + Apple grant) — MATCHES `DELETE /me`.
- "No name/email/identifiers sent to AI" — MATCHES (prompts carry only nutrition/diet/food-name/free-text).
- "Strip weight & calorie values from analytics" — MATCHES intent (key allowlist).
- "No third-party advertising/analytics SDKs" — MATCHES (first-party events only).
- Model training opt-out, encryption-at-rest (Emergent-provided) — CANNOT VERIFY from code.

## Verdict
Status: CONDITIONAL PASS - NEEDS ATTENTION
Reason: No cross-account or data-exposure defect found and core access/auth/deletion controls are strong, but a sandbox-entitlement flag (free Premium) and a search ReDoS vector must be fixed/confirmed before production scale.
