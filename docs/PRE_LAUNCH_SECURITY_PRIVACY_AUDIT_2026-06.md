# NomNom — Pre-Launch Technical Security & Privacy Audit (June 2026)

**Scope:** `/app/backend` (FastAPI + MongoDB), `/app/frontend` (Expo / React Native), configuration (`.env`, `app.json`), legal documents (`backend/legal_docs.py`), third-party integrations.
**Method:** Read-only source review of every route, model, DB query and storage call; configuration review (secret values masked); dependency listing; a small set of **non-destructive logical probes** against the local backend using the dedicated QA accounts only (`qa.nom.free@…`, `qa.nom.premium@…`). No production data, code or configuration was modified.
**Side-effect disclosure:** one probe (`POST /api/dev/advance-day`, to confirm the dev endpoint is live) shifted the *QA free account's* own log timestamps back by 24 h. No other account was touched.
**Not a legal opinion.** This report identifies technical findings for remediation and for professional legal/privacy review. It does not and cannot certify legal compliance or "complete" security.

---

## 0. Executive summary

| | |
|---|---|
| Critical | **0** |
| High | **2** |
| Medium | **9** |
| Low | **12** |
| **Overall technical recommendation** | **FIX BEFORE SCALE** — no cross-account data exposure was found and the core controls (per-user query scoping, server-verified Premium, thorough deletion) are solid. Two configuration/hardening gaps (sandbox-Premium flag, no login throttling) and a privacy-policy mismatch (email now sent to RevenueCat) should be closed before paid users arrive in volume. |

**Top 10 risks (priority order)**
1. `REVENUECAT_ALLOW_SANDBOX=true` in the audited environment — if carried to production, free Apple/Google *sandbox* purchases unlock real Premium (H-1).
2. No rate limit / lockout on `POST /api/auth/login` (and none on `/auth/signup`, `/auth/apple`); 6-character minimum passwords (H-2, L-9).
3. Privacy Policy says RevenueCat receives only an "anonymous app user ID", but the client now sends the account **email** to RevenueCat via `Purchases.setEmail` (M-4).
4. Session JWT accepted as a `?token=` URL query parameter for `/api/files/...`, combined with 30-day non-revocable tokens (M-2, M-3).
5. Un-escaped user input used as a MongoDB `$regex` in username search → ReDoS / wildcard user enumeration (M-1).
6. Unbounded AI-cost vectors: no size cap on `image_base64`, un-gated AI call in mood check-in, unlimited AI for Premium, free-account farming via un-throttled signup (M-5).
7. `ENABLE_DEV_TOOLS=true` leaves `POST /api/dev/advance-day` live (self-scoped data/streak manipulation) (M-6).
8. Outdated/unnecessary backend dependencies (Starlette 0.37.2 with CVE-2024-47874, FastAPI 0.110, Uvicorn 0.25, unused `python-jose`/`ecdsa`, plus ~40 template packages not used by NomNom) (M-8).
9. Discarded photo-scan images are retained in object storage until account deletion; erased photos leave a zero-byte object whose key contains the user's account id (M-9, L-4).
10. Several Privacy Policy claims cannot be verified from the codebase (MongoDB Atlas / Tigris / AES-256 / 90-day log retention / 30-day backup purge / no-training opt-out) — they depend on Emergent's infrastructure (§9).

---

## 1. Findings

### CRITICAL
None identified.

---

### HIGH

#### H-1 · Sandbox / Test-Store purchases can grant real Premium (configuration)
- **Files:** `backend/.env` (`REVENUECAT_ALLOW_SANDBOX=true` in the audited environment), `backend/subscriptions.py:64-92` (`allow_sandbox`, `parse_entitlement`), `:146`.
- **Component:** Premium entitlement verification (`refresh_subscription`, called on every authenticated request and `/me/entitlement`).
- **Description:** `parse_entitlement` correctly detects `is_sandbox` / `store == "test_store"` transactions and only honours them when `REVENUECAT_ALLOW_SANDBOX` is true. The flag is **true** in the environment that was audited. If the same value ships to production, any user with a sandbox tester account (or RevenueCat Test Store) gets Premium without paying.
- **Exploitation scenario:** attacker creates an App Store sandbox tester, buys the monthly product at $0 in sandbox, RevenueCat reports an active sandbox entitlement, server sets `plan=premium` → unlimited AI (real OpenAI cost to you) and all Premium cosmetics.
- **Data affected:** revenue / AI cost; no personal data.
- **Remediation:** set `REVENUECAT_ALLOW_SANDBOX=false` (or unset) in production secrets; consider making the code fail closed unless an explicit `ENV=preview` is set. Add a startup log line (no secret values) that prints the effective value so it is visible in deploy logs.

#### H-2 · No brute-force / credential-stuffing protection on login (and no throttle on signup / Apple sign-in)
- **Files:** `backend/routes_auth.py:143-152` (`login`), `:123-140` (`signup`), `:162-209` (`auth_apple`); contrast `backend/password_recovery.py:35-49` (`rate_limit`, used only for reset flows and forced entitlement refresh).
- **Component:** `POST /api/auth/login`, `POST /api/auth/signup`, `POST /api/auth/apple`.
- **Description:** Probe: 12 consecutive wrong-password attempts against a QA account returned `401` every time with no `429`, delay or lockout. Argon2 hashing slows a single guess, but nothing prevents distributed credential stuffing with leaked email/password lists. Minimum password length is 6 with no complexity or breached-password check (`SignupIn.password min_length=6`). Signup is also un-throttled, which enables bulk account creation (see M-5 for the AI-cost angle). `/auth/apple` is un-throttled, allowing token-verification spam against Apple's JWKS/our CPU.
- **Exploitation scenario:** credential-stuffing bot replays a breach list against `/auth/login`; every match yields a 30-day token exposing that user's full wellness history (weight, calories, photos, mood notes).
- **Data affected:** entire account contents of users with reused/weak passwords.
- **Remediation:** reuse the existing `rate_limit()` helper on `login` keyed by IP (e.g. 30/15 min) **and** by hashed email (e.g. 10/15 min) with a generic error; add a per-IP limit on `signup` and `/auth/apple`; raise password minimum to 8+ and optionally check against a breached-password list; consider notifying users by email on new-device login.

---

### MEDIUM

#### M-1 · Un-escaped user input in MongoDB `$regex` (username search) — ReDoS & wildcard enumeration
- **Files:** `backend/routes_social.py:48-52`.
- **Endpoint:** `GET /api/social/users/search?q=`.
- **Description:** `q` (2–30 chars, authenticated) is interpolated into `{"$regex": f"^{q}", "$options": "i"}` without `re.escape`. Probe: `q=.*` returned 10 arbitrary users (wildcard enumeration of usernames/display names/Nom cosmetics); `q=(a+)+$` returned quickly on the small dev dataset but is a classic catastrophic-backtracking pattern that will scale badly on a production user table.
- **Exploitation scenario:** authenticated attacker scripts wildcard queries to harvest the username list, or sends pathological patterns in a loop to pin MongoDB CPU and degrade the service for everyone.
- **Data affected:** public profile fields only (username, name, Nom cosmetics); availability.
- **Remediation:** `re.escape(q)` and anchor as a literal prefix (or use a case-insensitive collation index + `$gte/$lt` range), disallow regex metacharacters in the input (`^[a-z0-9_]+$`), and add a per-user rate limit on this endpoint.

#### M-2 · Session JWT accepted in a URL query string (`/api/files/...?token=`)
- **Files:** `backend/routes_tracking.py:571-588` (`user_from_token_or_header`), `frontend/src/api.ts:234` (`fileUrl` builds `?token=`).
- **Endpoint:** `GET /api/files/{path}`.
- **Description:** Because React Native `<Image>` cannot easily send headers, the client embeds the bearer token in the image URL. The backend's log filter redacts `token=` (`server.py:27`), **but** the URL still transits Cloudflare (observed `server: cloudflare`) and any intermediate proxies, lands in browser history on web, in crash reports, and in OS image caches. The token is valid for 30 days (see M-3).
- **Exploitation scenario:** token harvested from a proxy/CDN log, shared device browser history, or a screenshot of a debug tool → full account access for up to 30 days.
- **Data affected:** full account.
- **Remediation:** issue short-lived (≤5 min), single-purpose, path-bound signed URLs for photos (HMAC of path+exp with `JWT_SECRET`), or proxy images through `fetch` with the header and render from a local blob/`expo-file-system` cache. Never accept the session JWT in a query string.

#### M-3 · Long-lived (30-day) tokens with no server-side logout / device revocation
- **Files:** `backend/core.py:36,128-149` (`TOKEN_DAYS=30`, `current_user` checks `av` only), `frontend/src/auth-context.tsx:138-145` (`signOut` clears local token only).
- **Description:** Tokens are stateless HS256 JWTs. `auth_version` is only incremented on password reset, so logout does not invalidate the token and there is no "sign out everywhere" or "change password while logged in" that would. A stolen token therefore works for the remaining lifetime even after the victim logs out.
- **Remediation:** add a short access token (≤1 h) + rotating refresh token stored in SecureStore, or bump `auth_version` on explicit logout / add an in-app "Change password" that bumps it; add a server-side deny-list for the remaining lifetime when a user reports compromise.

#### M-4 · Privacy Policy mismatch — RevenueCat receives the user's email
- **Files:** `frontend/src/revenuecat-identity.ts:53` (`Purchases.setEmail(email)`), `backend/legal_docs.py:110` (§5: "RevenueCat receives an anonymous app user ID equal to your NomNom account ID and purchase receipts").
- **Description:** The identity hardening added `$email` as a RevenueCat subscriber attribute (for dashboard searchability). The Policy (and likely the App Store privacy answers) still describe the RevenueCat identifier as anonymous. The RevenueCat SDK additionally collects device identifiers (IDFV/GAID where permitted), app version, locale and purchase history under its own policy.
- **Data affected:** email address (identifier) shared with a third party not disclosed for that purpose.
- **Remediation:** either remove `setEmail` (search the RevenueCat dashboard by App User ID = Mongo `_id` instead) or update Privacy Policy §5/§9 and the App Store privacy nutrition label ("Email address – linked to user – app functionality, shared with RevenueCat"). Legal review recommended.

#### M-5 · Unbounded AI-cost / abuse vectors
- **Files & endpoints:**
  - `routes_food.py:118-119` `PhotoIn.image_base64: str` — **no maximum length**; `analyze_photo` (`:401-428`) decodes arbitrary-size bodies (the gate runs first, so free users are limited to 3/day, but Premium is unlimited and any user can send multi-MB payloads).
  - `routes_mood.py:41-60` + `mood.py:68-82` — free-text mood check-in triggers a `gpt-5.4-mini` call whenever keyword matching fails, with **no `ai_gate`, no daily cap and no rate limit** (free or Premium). A script posting random text to `/mood/checkin` burns model calls indefinitely.
  - `routes_tracking.py:390-391` `FeedMeIn.exclude: list[str]` — list length capped at 12, **item length uncapped** → arbitrary prompt size per call (Premium: no daily cap).
  - `routes_food.py:481-515` refine: 5 per scan / 12 per day — reasonable, but a Premium user can create unlimited scans (gpt-5.4 vision) and 5 refines each.
  - `routes_auth.py:123` signup un-throttled → each new account gets 3 free AI logs + 2 meal-recommendation logs + 3 exercise parses + 30 idea refreshes per day; account farming converts directly into OpenAI spend.
- **Exploitation scenario:** attacker scripts 10k signups/day or loops mood check-ins → thousands of dollars of model usage billed to the Emergent LLM key; or sends 50 MB base64 blobs to exhaust memory/CPU.
- **Remediation:** `max_length` on `image_base64` (~4 MB → ≈3 MB image), reject >2 MB decoded; `max_length=60` on `exclude` items; gate the mood AI call (`ai_gate(user,"mood_ai",tz)` or at most 1 AI interpretation/day); per-user and per-IP request-rate limits on all AI endpoints including Premium (e.g. 60/h); signup throttling (H-2); alerting on daily LLM spend.

#### M-6 · Developer endpoint live in audited environment
- **Files:** `backend/routes_tracking.py:592-612`, `backend/.env` (`ENABLE_DEV_TOOLS=true`), `frontend/.env` (`EXPO_PUBLIC_DEV_TOOLS`).
- **Endpoint:** `POST /api/dev/advance-day` — confirmed `200` for a normal QA user.
- **Description:** Self-scoped only (shifts the caller's own logs/streaks/posts by −24 h), so no cross-account impact, but it lets anyone fabricate streaks/achievements (which are shared to friends) and rewrites log history. Harmless in preview; must be off in production.
- **Remediation:** ensure `ENABLE_DEV_TOOLS` is unset in production secrets; better, exclude the router entirely unless an explicit non-production flag is set, and strip `EXPO_PUBLIC_DEV_TOOLS` UI from store builds.

#### M-7 · Account-existence disclosure (email enumeration)
- **Files:** `routes_auth.py:130-131` (`409 "An account with this email already exists"`), `:146-147` (login returns a *different* message — "This account uses Sign in with Apple" — for Apple-only accounts), `:187-189` (Apple path 409).
- **Description:** Signup and the Apple-account login message confirm whether a given email has a NomNom account (and that it uses Apple). For a wellness/diet app, mere account existence is sensitive. Forgot-password correctly uses a generic message and background delivery.
- **Remediation:** throttle signup per IP (H-2); consider "check your inbox" style signup confirmation; make the Apple-account login hint generic ("Invalid email or password — if you signed up with Apple, use Continue with Apple") so it does not differ per account.

#### M-8 · Outdated and unnecessary backend dependencies
- **File:** `backend/requirements.txt`.
- **Verified concerns (versions as pinned):**
  - `starlette==0.37.2` — CVE-2024-47874 (multipart form DoS, fixed 0.40.0). NomNom has no `Form`/`File` endpoints, so not directly reachable today, but the vulnerable code ships.
  - `fastapi==0.110.1` (Mar 2024), `uvicorn==0.25.0` (Dec 2023) — well behind current; several hardening fixes missed (e.g. h11 request-smuggling fixes depend on `h11>=0.16` which *is* present).
  - `python-jose==3.5.0` + `ecdsa==0.19.2` — **unused** (code uses PyJWT); `ecdsa` carries CVE-2024-23342 (Minerva timing) with no upstream fix.
  - `passlib==1.7.4`, `bcrypt==4.1.3` — unused (pwdlib/Argon2 is used).
  - ~40 template packages unrelated to NomNom (`stripe`, `boto3`, `google-*`, `pandas`, `numpy`, `huggingface_hub`, `tokenizers`, `tiktoken`, `jq`, `rich`, `typer`, dev tools `black/mypy/flake8`) — each is supply-chain surface and increases image size.
- **Frontend:** `yarn audit` reports 239 advisories (1 critical, 193 high, 45 moderate) — **all in build/dev tooling** (`postcss`, `browserslist`, `brace-expansion`, `js-yaml`, `@xmldom/xmldom`, `node-forge`, `shell-quote`, `image-size`…), none in runtime bundle code paths; they affect the developer machine/CI, not end users. Shipped runtime libs (`react-native-purchases 10.10.2`, `expo-secure-store`, `expo-apple-authentication`) are current.
- **Remediation:** after launch freeze, upgrade `fastapi/starlette/uvicorn` to current, prune unused packages, add `pip-audit`/`yarn audit --groups dependencies` to CI. (Do **not** upgrade blindly before the TestFlight build; schedule it.)

#### M-9 · Orphaned meal photos are retained until account deletion
- **Files:** `routes_food.py:401-428` (upload happens *during* analysis, before the user confirms), `scan_credits.py` (`discard_photo_scan` refunds the credit but does not touch the object), `core.py:321-341` (erasure only on account deletion).
- **Description:** Every scan uploads the photo to object storage immediately. If the user discards the scan (or abandons it), the image stays in `nomnom/uploads/<user_id>/<uuid>.jpg` indefinitely. Privacy Policy §1 says photos are "stored privately in your account so it can be shown next to that log entry" and §7 ties retention to active account — technically true but the user would reasonably expect a *discarded* photo not to be kept. Only the owner can fetch it (`owns_upload_path`), so this is retention, not exposure.
- **Remediation:** on `/food/photo/{scan_id}/discard` (and via a nightly sweep for scans with `scan_state: "unused"` older than 24 h) overwrite the object with an empty body as deletion does; document photo retention explicitly.

---

### LOW

#### L-1 · CORS `allow_origins=["*"]` with `allow_credentials=True`
`server.py:107`. Auth is bearer-token (not cookie) so cross-site request forgery is not possible, and Starlette only reflects an origin when a cookie is present; still, restrict to the web-preview origin(s) or drop `allow_credentials`.

#### L-2 · Web preview stores the session JWT in `localStorage`
`frontend/src/auth-storage.ts:6-9`. Any XSS on the web build = token theft. Native uses SecureStore (good). Acceptable for a preview-only web target; do not ship a public web app without moving to httpOnly cookies.

#### L-3 · Analytics `props` are an open dictionary
`routes_tracking.py:69-81, 561-567`. Only `weight` and `calories` keys are stripped; any other client-supplied key/value (≤2 KB) is stored per user. A buggy or malicious client could write PII or wellness values under other names, contradicting Privacy §2. Use a server-side allow-list of prop names per event.

#### L-4 · Erased photos leave a zero-byte object whose key embeds the account id
`core.py:321-341`. The storage service has no DELETE; erasure overwrites content. Residual key `nomnom/uploads/<mongo_id>/<uuid>.jpg` persists (no content). Ask Emergent for a delete/lifecycle API; disclose in Policy §9 if it cannot be removed.

#### L-5 · Residual identifiers after deletion (by design, but should be disclosed/limited)
`deletion_retry.app_user_id` (until RevenueCat deletion succeeds, max 12 attempts then logged for manual action), `referrals.code` of a deleted inviter remains on anonymized rows, `push_log` rows are deleted but the push relay keeps its own copy of `user_id`, `auth_rate_limits` keys are HMAC digests (TTL 30 min — fine). Backups: not verifiable (§10).

#### L-6 · Exception text written to logs
`routes_food.py:420` (`f"Image upload failed … {e}"`), `:496`, `:876`, `:899`; `push.py:87,146`; `mood.py:81`. Exception messages from `requests`/`httpx` can include full URLs (storage paths with user id; USDA URL with `api_key=` — mitigated by the redaction filter) and provider response bodies. No passwords, tokens, prompts, photos or wellness values are logged anywhere; `logger.exception` tracebacks include local variable names only, not values. Prefer `type(e).__name__` as already done at `:870`.

#### L-7 · Apple Key ID literal in repository
`backend/tests/test_iter36_future_date_and_leaks.py:14` contains the Apple **Key ID** (not the private key) as a "must never appear in responses" marker. A Key ID alone is not a secret, but it should not live in source; use a placeholder.

#### L-8 · No application-level security headers
No `Strict-Transport-Security`, `X-Content-Type-Options`, `Cache-Control: no-store` on API responses (Cloudflare may add some). Add `no-store` on `/api/files/*` and `/auth/*` responses.

#### L-9 · Password policy
Min 6 chars, no maximum-common-password check. Raise to 8–10 and reject top-10k passwords (ties to H-2).

#### L-10 · Upload content validation
`analyze_photo` stores whatever bytes decode from base64 as `image/jpeg` if Pillow cannot parse them (`_downscale_jpeg` falls back to raw bytes). Only the uploader can retrieve it, and it is served with the storage's content-type; still, reject non-image payloads (require Pillow to parse) and cap size (M-5).

#### L-11 · `/food/search` and `/food/barcode` write-through caches are unbounded
`search_cache`, `product_cache`, `usda_portions` grow without TTL. No user identity stored (good). Add TTL indexes (7/30 days) for hygiene.

#### L-12 · Minor input/robustness notes
`block_user` accepts any valid ObjectId without checking it is a user (harmless row); `FoodPatch.protein_g/carbs_g/fat_g` have `ge=0` but no upper bound (while `FoodIn` caps them) — a user can set absurd macros on their own entry (self-only; Progress charts may look broken); `SavedMealIn.description`/`recipe` strings uncapped in length (self-only storage bloat).

---

## 2. Passed checks (inspected and found correctly implemented)

**Authorization / data isolation**
- Every per-user collection query includes `"user_id": user["_id"]` taken from the verified token — `food_logs` (GET/PATCH/DELETE/duplicate/recent), `water_logs`, `weight_logs`, `exercise_logs`, `mood_checkins`, `saved_meals`, `ai_usage` (scan refine/discard), `analytics_events`, `target_history`. Probes: User B → `GET/PATCH/DELETE/duplicate /food/{A's id}` all `404`.
- Request bodies never carry ownership: `ApiModel(extra="ignore")`; `PATCH /me` whitelists fields (probe: `plan`/`unlocked_cosmetics` in body ignored, plan stayed `free`); notifications/privacy PATCH only accept known keys.
- Photo access: `owns_upload_path` rejects `..`, `//`, leading `/`, backslashes and requires the caller's own prefix; `/files` never trusts a food_log row. Probes: B → A's path `404`; traversal `404`; B logging a food that references A's photo `403`.
- Push registration: body `user_id` must equal the token's user (`403` otherwise).
- Social: reactions only on friends' posts (`403`); friend request accept/remove scoped to `users: user._id`; feed limited to friends + self; `_pub()` never exposes email, weight, calories, meals or photos; streak/achievement visibility honours privacy toggles; posts contain no nutrition numbers (only text like "Hit today's calorie and protein goals", default **off** for nutrition/hydration posts).
- Entitlement sync endpoint ignores client `premium/source` flags; verification is server-to-RevenueCat with the secret key; cache/grace logic is bounded (5-min cache, 72-h grace never past store expiry, compare-and-set prevents stale overwrite); RevenueCat App User ID = Mongo `_id` (no anonymous IDs; `logOut()` never called; RC disabled on web).
- No admin endpoints exist. FastAPI `/docs` & `/openapi.json` are **not** reachable through the public ingress (they resolve to the Expo frontend; only `/api/*` reaches the backend).

**Authentication**
- Argon2 (pwdlib) password hashing; constant generic `401` for bad credentials; passwords never returned.
- JWT HS256 with `exp` (30 d), `iat`, `sub`, `av`; `current_user` re-loads the user on every request → **deleted-account tokens fail immediately**; `auth_version` mismatch after password reset invalidates all old sessions.
- Password reset: 8-digit `secrets` code, HMAC-digested at rest, 15-min expiry, max 5 verification attempts, single-use, atomic update, rate-limited by IP (30) and email (3 request / 10 reset per 15 min), generic response, email sent in background so timing does not reveal existence, delivery failure clears the pending code and logs **no** address/code.
- Sign in with Apple: identity token verified against Apple JWKS (signature, `iss`, `aud` = bundle id, `exp`); identity keyed on Apple `sub`, never email; linking to an existing account only when Apple reports `email_verified=true`; unverified-email + existing account → `409` (prevents account takeover via a Hide-My-Email or spoofed address); Apple refresh token stored only to revoke on deletion; `.p8` private key is backend-only, never in `EXPO_PUBLIC_*` or `app.json`.
- Demo account is disabled unless `ENABLE_DEMO_ACCOUNT=true`; signup with the demo email blocked.

**Secrets**
- `backend/.env` and `frontend/.env` are git-ignored (no history). All server secrets (`JWT_SECRET_KEY`, `EMERGENT_LLM_KEY`, `REVENUECAT_SECRET_API_KEY`, `REVENUECAT_V2_SECRET_API_KEY`, `SENDGRID_API_KEY`, `USDA_API_KEY`, `APPLE_PRIVATE_KEY`, `MONGO_URL`, `EMERGENT_PUSH_KEY`) live only in `backend/.env`. The client bundle contains only RevenueCat **public SDK** keys, the backend URL, support email and a dev-tools flag — by design, none are secrets. No hard-coded credentials in source (repo-wide grep for `sk-emergent`, `SG.`, `BEGIN PRIVATE`, `appl_`).
- Log redaction filter strips `token=`, `api_key=`, JWT-shaped strings, SendGrid/Emergent key formats and `Bearer …` from all loggers (unit-tested in `tests/security/test_log_redaction.py`).
- Validation errors return only `loc/msg/type` — the request body is never echoed (probe confirmed; NaN/Infinity rejected).

**Injection / SSRF / mass assignment**
- IDs go through `oid()` (ObjectId parse → `400`); dates through `parse_day` (`400`); barcode stripped to digits and bounded; outbound HTTP only to fixed hosts (USDA, Open Food Facts, RevenueCat, Apple, SendGrid, Emergent storage/push) — no user-controlled URLs are fetched (no SSRF); Pydantic bounds on every numeric wellness field (probes: negative weight `422`, 999 999 kcal `422`).

**AI features**
- Prompts contain **no** name, email or user id; session id is a random UUID per call. Photo scan sends the image + fixed instruction; describe sends the typed text; refine sends current items + correction (+ photo); Feed-Me sends remaining macros, goal, diet, allergies, today's food names, hour; exercise parse sends the text (calories are computed server-side from MET tables, not by the model); mood sends the free-text note only when keywords fail.
- All AI results are labelled `data_source: "ai_estimate"`, carry a `confidence` (photo) and are shown with "AI estimate — correct anything that looks off"; nothing is logged without user confirmation; user corrections set `user_corrected` and are never overwritten. Model output is sanitised (`_clean_items`: type coercion, non-negative, length caps) and Feed-Me suggestions are validated for nutritional consistency with one retry.
- Free-tier gating is server-side and race-safe (reservation ranking), Premium bypass is server-verified.

**Health-safety guardrails present**
- Age `≥18` enforced in `ProfileIn` and Terms; calorie estimate floors 1,200 (female/unspecified) / 1,500 (male) with deficit capped at 25 % of TDEE and pace ≤2 lb/week; manual targets bounded 1,000–6,000 kcal, protein ≥20 g, fat ≥10 g; auto-macro warnings for low-calorie goals (<1,200/1,500), protein <0.8 g/kg and keto diets; under-18 blocked from automatic macros; Feed-Me system prompt forbids medical claims; onboarding and Terms §5–7 contain "not medical advice / estimates / no guaranteed results" language.

**Account deletion** — see §7 table: every user-keyed collection is purged, friends' reaction arrays are pulled, referrals anonymised, photos erased (DB-known + prefix listing), Apple grant revoked, RevenueCat customer deleted with retry queue.

---

## 3. Unverified (could not be tested or confirmed from the codebase)

1. **Production values** of `REVENUECAT_ALLOW_SANDBOX`, `ENABLE_DEV_TOOLS`, `ENABLE_DEMO_ACCOUNT`, `EXPO_PUBLIC_DEV_TOOLS` — only the preview environment was inspected.
2. Emergent infrastructure claims in the Privacy Policy: MongoDB Atlas, Tigris S3 storage, AES-256 at rest, US/India regions, server-log retention (90 days), backup purge (30 days), Cloudflare/edge logging of URLs (including `?token=`), and whether the Emergent LLM gateway opts out of OpenAI training. These require written confirmation from Emergent.
3. Whether RevenueCat/Apple/Google honour deletion of purchase records (outside NomNom's control; Policy already says they are retained).
4. Behaviour on real devices for Sign in with Apple (JWKS reachability, Hide My Email relay delivery) — needs TestFlight build.
5. SendGrid delivery-log retention and whether reset emails are stored by the provider.
6. `pip-audit` was not available offline; backend CVE statements are based on known advisories for the pinned versions, not a live scan.
7. Load behaviour of the username regex on a production-sized `users` collection.
8. Push-relay (SuprSend) data retention and whether notification text (which includes food/meal words and remaining protein grams) is stored by the relay.

---

## 4. Third-party data-flow table

| Service | Direction | Data that can be transmitted | Identifier sent | Purpose | Necessity / flag |
|---|---|---|---|---|---|
| **Emergent hosting + MongoDB** | store | Everything in §5 | Mongo `_id`, email | Hosting / DB | Core. Region/encryption claims unverified. |
| **Emergent Object Storage (S3-compatible)** | write/read | Meal photos (JPEG ≤1,280 px); zero-byte tombstones after deletion | User `_id` in object key | Photo storage | Core. No delete API → tombstones (L-4). Orphans (M-9). |
| **Emergent LLM gateway → OpenAI (gpt-5.4 / gpt-5.4-mini)** | send | Meal photo; typed meal text; current AI items + correction text; remaining kcal/macros, goal, diet, **allergies**, today's food names, hour of day; exercise free text; mood free-text note (when keywords fail) | None (random session UUID) | AI features | Necessary for features. Allergies + mood notes are health-adjacent — disclosed in Policy §5. Training opt-out unverified. |
| **RevenueCat** | send/receive | App User ID, **email (`$email`)**, purchase receipts, SDK device data (IDFV/GAID, OS, app version, locale), entitlement status | Mongo `_id` **+ email** | Subscriptions | Email transmission **not disclosed** (M-4). |
| **Apple App Store / Google Play** | via RC SDK | Payment & receipt | Store account | Payments | Core. Not seen by NomNom. |
| **Apple (Sign in with Apple)** | receive/send | Identity token (`sub`, email/relay, verified flag), one-time name; we send bundle id, authorization code, client-secret JWT; refresh token for revocation | Apple `sub` | Auth | Disclosed §1a. |
| **SendGrid (Twilio)** | send | Email address + 8-digit reset code | Email | Password reset | Disclosed. Provider log retention unverified. |
| **USDA FoodData Central** | send | Search text / barcode + **our** API key | None | Food data | Disclosed. |
| **Open Food Facts** | send | Search text / barcode (server); **product image URLs are fetched by the client directly** → user device IP to OFF CDN | None / device IP | Food data & images | Minor: client-side image loads not mentioned in Policy. |
| **Emergent push relay (SuprSend) → APNs / FCM** | send | `user_id`, platform, device token; notification text: Nom name, meal name, remaining protein grams, friend username, achievement/post text | Mongo `_id` | Notifications | Disclosed. Text includes light wellness hints ("40 g of protein to go"). |
| **Cloudflare (edge, observed)** | transit | All request URLs/headers incl. `?token=` | IP, token in URL | TLS/CDN | **Not named** in Policy (part of Emergent infra). |
| Analytics / crash / ad SDKs | — | **None** — no third-party analytics, crash reporting or ad SDKs found in `package.json` | — | — | Matches Policy §2. |

---

## 5. Complete user-data inventory

| Category | Fields | Stored in | Why | Retention | Who can access | 3rd parties | In logs? | Deleted by `DELETE /me` |
|---|---|---|---|---|---|---|---|---|
| Account identity | email, name, username, nom_name, `password_hash` (Argon2), `auth_version`, `created_at`, `legal_acceptance(+history)`, `invite_code` | `users` | Login, display, legal record | Account life | Owner (API); username/name/Nom to other users | RevenueCat (email), SendGrid (email) | No (redaction) | ✅ |
| Apple SIWA | `auth_providers[{provider, subject(sub), email_at_link, private_relay, linked_at}]`, `apple_refresh_token` | `users` | Recognise Apple user; revoke on delete | Account life | Owner (provider names only) | Apple | No | ✅ + revoke |
| Password reset | `password_reset{digest, expires_at, attempts}` | `users` | Reset flow | 15 min | Server only | SendGrid (code) | No | ✅ |
| Profile / goals (wellness) | goal, age, sex, height_cm, weight_kg, start_weight_kg, goal_weight_kg, pace_lb_per_week, activity_level, diet, **allergies**, units | `users.profile` | Target calculation | Account life | Owner | OpenAI (goal, diet, allergies) | No | ✅ |
| Targets | calories, protein_g, carbs_g, fat_g, fiber_g, water_ml, `targets_rationale`, `macro_mode`, `exercise_adds_calories` | `users.targets`, `target_history` | Daily goals, consistency history | Account life | Owner | OpenAI (remaining amounts) | No | ✅ |
| Food logs (wellness) | name, brand, serving, quantity, meal, kcal, macros, fiber/sugar/sodium, source, data_source, barcode, provider ids, `image_path`, `ingredients[]`, `scan_id`, `user_corrected`, `logged_at` | `food_logs` | Core feature | Account life | Owner | OpenAI (today's food **names** in Feed-Me) | No | ✅ |
| Meal photos | JPEG (≤1,280 px, EXIF transposed & stripped by re-encode) | Object storage; path in `food_logs.image_path`, `ai_usage.meta.image_path` | Show next to log; refine | Account life (incl. discarded scans — M-9) | Owner only via `/files` | OpenAI, Emergent storage | No | ✅ content erased (tombstone remains) |
| Water | amount_ml, logged_at | `water_logs` | Hydration | Account life | Owner | — | No | ✅ |
| Weight (wellness) | weight_kg, logged_at, source | `weight_logs`; latest also `profile.weight_kg` | Trend | Account life | Owner | — | No | ✅ |
| Exercise | activity, duration, calories_burned, activity_key, intensity, MET, free-text `details`, source | `exercise_logs` | Burn tracking | Account life | Owner | OpenAI (free text at parse time) | No | ✅ |
| Mood check-ins (health-adjacent) | date, states[], free `text`, interpreted[], method | `mood_checkins` | Nom reactions, history | Account life | Owner | OpenAI (text when keywords fail) | No | ✅ |
| Saved meals | name, description, macros, ingredients, recipe, times_logged | `saved_meals` | One-tap re-log | Account life | Owner | — | No | ✅ |
| AI usage / prompts | type, status, created_at, `meta` (item count, image_path, refund state, error string ≤200 chars, activity key) — **prompts and responses are not stored** | `ai_usage` | Quota, refunds | Account life | Owner (counts) | — | Error class only | ✅ |
| Streak / level / achievements / cosmetics | streak_days, longest_streak, last_logged_day, level, achievements[], unlocked_cosmetics, buddy.equipped | `users` | Gamification | Account life | Owner; friends per privacy toggles | — | No | ✅ |
| Social | friendships (users[], requester, status), blocks, social_posts (kind, text, meta, reactions[{user_id,type,at}]), referrals | `friendships`, `blocks`, `social_posts`, `referrals` | Friends features | Account life | Friends (posts), owner | Push relay (usernames in notifications) | No | ✅ (own rows; reactions pulled from friends' posts; referrals anonymised) |
| Notification prefs & push state | notifications{}, `push_registered_at`, `push_platform`, `tz_offset` | `users`; `push_log` (kind/day dedupe) | Reminders | Account life; push_log TTL 14 d | Owner | Push relay holds device token (NomNom never stores it) | No | ✅ |
| Subscription | plan, entitlement_source/verified_at/valid_until/expires_at/sandbox/stale/retry_after | `users` | Premium gating | Account life | Owner (plan only) | RevenueCat | user id only | ✅ + RC customer delete |
| Analytics | event name, props (open dict minus weight/calories), client_ts | `analytics_events` | Product analytics (first-party) | Account life | Internal | — | No | ✅ |
| Device / technical | tz offset, platform, IP (in rate-limit HMAC digests & access logs) | `users`, `auth_rate_limits` (TTL 30 min), server logs | Correct "today", abuse control | 30 min / log retention (unverified) | Server | Cloudflare/Emergent | IP in access logs | ✅ / TTL |
| Deletion bookkeeping | `deletion_retry{provider, app_user_id, attempts, last_error}` | `deletion_retry` | Finish RC erasure | Until RC confirms (≤12 attempts) | Server | RevenueCat | app_user_id | removed on success |
| Shared caches (no identity) | `search_cache`, `product_cache`, `usda_portions` | — | Performance | 7/30 d logical, no TTL index | — | — | — | n/a |

---

## 6. Complete user-data endpoint inventory (ownership enforcement)

Legend — **T** = user from bearer token (`current_user`); **Q** = query includes `user_id = T`; **P** = path/ID looked up with `user_id = T`; **O** = `owns_upload_path` prefix check; **F** = friend-relationship check.

| Endpoint | Auth | Ownership | Notes |
|---|---|---|---|
| `POST /auth/signup` | none | n/a | Un-throttled (H-2); 409 enumeration (M-7) |
| `POST /auth/login` | none | n/a | Un-throttled (H-2) |
| `POST /auth/apple` | none | Apple `sub`; verified-email linking | Un-throttled |
| `POST /auth/forgot-password`, `/auth/reset-password` | none | email+code; rate-limited | ✅ |
| `GET /auth/me`, `GET /me/usage` | T | T | ✅ |
| `PATCH /me` | T | T; field whitelist | ✅ (plan/cosmetics not settable) |
| `POST /me/onboarding`, `POST /me/targets/preview` | T | T | ✅ |
| `PATCH /me/notifications`, `PATCH /me/privacy` | T | T; key whitelist | ✅ |
| `POST /me/entitlement` | T | T; server→RevenueCat | ✅ force rate-limited 30/15 min |
| `POST /me/legal/accept` | T | T | ✅ |
| `DELETE /me` | T | T | ✅ see §7 |
| `GET /food?date=` | T | Q | ✅ |
| `POST /food`, `/food/batch`, `/food/suggestion` | T | T; `image_path` **O**; `scan_id` **P** | ✅ |
| `GET/PATCH/DELETE /food/{id}`, `POST /food/{id}/duplicate` | T | P | ✅ probed 404 |
| `GET /food/recent` | T | Q | ✅ |
| `POST /food/photo/analyze` | T | T; path = own prefix | No size cap (M-5) |
| `POST /food/photo/{scan_id}/discard` | T | P (`ai_usage`) | photo not erased (M-9) |
| `POST /food/describe` | T | T | gated |
| `POST /food/ai/refine` | T | `scan_id` **P** | ✅ |
| `GET /food/search`, `GET /food/barcode/{code}` | T | shared cache, no user data | ✅ |
| `POST /water`, `GET /water`, `DELETE /water/{id}`, `POST /water/remove` | T | Q / P | ✅ |
| `POST /weight`, `DELETE /weight/{id}` | T | T / P | ✅ |
| `POST /exercise/parse`, `/exercise/estimate`, `GET /exercise/catalog` | T | T | parse gated |
| `GET /exercise`, `POST /exercise`, `PATCH/DELETE /exercise/{id}` | T | Q / P | ✅ |
| `GET /summary/today`, `/summary/history`, `/progress` | T | Q | ✅ |
| `POST /ai/feed-me` | T | T | free cap 30/day; Premium uncapped (M-5) |
| `GET/POST /saved-meals`, `DELETE /saved-meals/{id}`, `POST /saved-meals/{id}/log` | T | Q / P | ✅ |
| `GET /buddy/cosmetics`, `POST /buddy/equip` | T | T; premium check server-side | ✅ |
| `GET /achievements` | T | T | ✅ |
| `POST /analytics/events` | T | T | open props (L-3) |
| `GET /files/{path}` | T or `?token=` | **O** | token-in-URL (M-2) |
| `POST /dev/advance-day` | T | T | flag-gated (M-6) |
| `GET /mood/options` | none | public constants | ✅ |
| `GET /mood/today`, `POST /mood/checkin`, `DELETE /mood/today`, `GET /mood/history` | T | Q | AI call un-gated (M-5) |
| `GET /legal/versions`, `GET /legal/{doc}` | none | public | ✅ |
| `GET /social/users/search` | T | public card only | regex (M-1) |
| `GET /social/friends`, `POST /social/friends/request` | T | Q / username lookup | ✅ |
| `POST /social/friends/{id}/accept`, `DELETE /social/friends/{id}` | T | P (`users` contains T) | ✅ |
| `POST /social/block`, `GET /social/blocks`, `DELETE /social/block/{id}` | T | blocker = T | ✅ |
| `GET /social/invite`, `POST /social/invite/redeem` | T | T | ✅ |
| `GET /social/feed` | T | F (friends + self) | ✅ |
| `POST /social/posts/{id}/react` | T | F | ✅ probed 403 path |
| `GET /social/buddies` | T | F | ✅ |
| `POST /register-push`, `DELETE /register-push` | T | body.user_id must equal T | ✅ probed 403 |
| `GET /api/`, `GET /api/static/*` | none | brand assets only | ✅ |

---

## 7. Account-deletion coverage (`DELETE /api/me`, `routes_auth.py:348-371`)

| Data | Action | Covered | Residual / note |
|---|---|---|---|
| `users` document (identity, profile, targets, prefs, Apple link, refresh token, subscription cache, legal history, password reset) | `delete_one` | ✅ | — |
| `food_logs`, `water_logs`, `exercise_logs`, `weight_logs` | `delete_many(user_id)` | ✅ | — |
| `mood_checkins`, `saved_meals`, `target_history`, `ai_usage`, `analytics_events`, `push_log` | `delete_many(user_id)` | ✅ | — |
| Meal photos (object storage) | paths from `food_logs` + `ai_usage.meta` + prefix listing → overwritten with empty body | ✅ content | Zero-byte key with user id remains (L-4); listing failure is logged and DB-known paths still erased |
| `social_posts` (own) | `delete_many` | ✅ | — |
| Reactions on friends' posts | `$pull reactions.user_id` | ✅ | — |
| `friendships`, `blocks` (either side) | `delete_many` | ✅ | — |
| `referrals` as invitee / as referrer | delete / anonymise (`referrer_id=None`) | ✅ | invite `code` string remains on anonymised rows (L-5) |
| Apple sign-in grant | `revoke_refresh_token` (best effort) | ✅ | Not retried if Apple is down |
| RevenueCat customer | `DELETE /v1/subscribers/{id}`; 200/404 = done; else `deletion_retry` with exponential backoff, 12 attempts, then error log for manual action | ✅ | Store (Apple/Google) transaction records persist — disclosed |
| Push relay registration | **not called** on deletion (only `push_registered_at` removed with the user doc) | ⚠️ | Relay may keep `user_id`+device token until its own expiry — disclosed in Policy §9; consider calling the relay's unregister if available |
| `auth_rate_limits` | TTL 30 min; keys are HMAC digests | ✅ | — |
| `deletion_retry` row | removed on success | ✅ | contains only `app_user_id` |
| Shared caches (`search_cache`, `product_cache`, `usda_portions`) | n/a — no user identity | ✅ | — |
| Server/access logs, DB backups, Cloudflare logs | outside app control | ❓ | Retention claims (90 d / 30 d) unverified |
| In-flight JWTs | fail immediately (user lookup) | ✅ | — |
| Client device | `signOut` clears SecureStore token, local reminders, push registration | ✅ | — |

---

## 8. AI features — what is sent and safety posture

| Feature | Endpoint | Model | Sent to provider | Safety language / controls | Residual risk |
|---|---|---|---|---|---|
| Photo scan | `POST /food/photo/analyze` | gpt-5.4 (vision) | Downscaled photo + fixed instruction | `confidence` returned; "AI estimate" tag; confirm-before-log; corrections preserved | Mis-identified portions logged if user doesn't review; EXIF stripped by re-encode (good) |
| Describe meal | `POST /food/describe` | gpt-5.4-mini | Typed text | same | Prompt injection limited to JSON items; output sanitised |
| Refine | `POST /food/ai/refine` | gpt-5.4 / mini | Current items + correction (+ photo re-fetched) | capped 5/scan, 12/day | — |
| Feed-Me | `POST /ai/feed-me` | gpt-5.4-mini | Remaining kcal/macros, goal, diet, allergies, today's food names, hour | "No medical claims"; allergies respected "strictly" but Terms §6 warns to check | **Allergen error could cause harm** — UI should repeat the allergen warning next to each suggestion (legal review) |
| Exercise parse | `POST /exercise/parse` | gpt-5.4-mini | Free text | Calories computed server-side (MET); "assumptions" surfaced | — |
| Mood interpretation | `POST /mood/checkin` | gpt-5.4-mini | Free-text feeling note | Output restricted to fixed state ids; "never diagnoses" in Terms | Un-gated cost (M-5); note may contain sensitive health text — disclosed §5 |

No AI output is presented as medical advice; all nutrition from AI is labelled estimate; targets come from deterministic formulas with cited sources, not from the model.

---

## 9. Privacy Policy vs implementation

| § | Statement (abridged) | Classification | Evidence |
|---|---|---|---|
| 1 | Account data incl. password as salted Argon2 hash | **MATCHES** | `pwdlib PasswordHash.recommended()` = Argon2id |
| 1 | Profile/goals list incl. allergies, units | **MATCHES** | `ProfileIn` |
| 1 | Photo "stored privately in your account so it can be shown next to that log entry" | **POTENTIAL MISMATCH** | Photos of *discarded/unlogged* scans are also retained (M-9) |
| 1 | Feeling check-ins stored per day; not used to diagnose | **MATCHES** | `mood_checkins`; no diagnosis logic |
| 1 | Weight, calories, foods, photos, check-ins never shared with friends | **MATCHES** | `_pub()`, post texts, privacy defaults |
| 1a | Apple: store `sub`, email, name, refresh token for revocation only; identity token discarded | **MATCHES** | `apple_auth.py`, `routes_auth.py:176-206` |
| 1a | "export your data" available | **CANNOT VERIFY** | No export endpoint; manual via support (also §9) |
| 2 | Collect tz offset, platform, app version, push token | **PARTIAL** | tz + platform stored; **app version is not collected**; push token is held by the relay, not NomNom (more privacy-protective than stated) |
| 2 | First-party analytics, weight & calories stripped, no third-party analytics/ads SDKs | **MATCHES** (with caveat) | `analytics_events`; strip at `:563`; no SDKs in `package.json`. Caveat: other props are unfiltered (L-3) |
| 2 | Server logs avoid food/weight/feeling content | **MATCHES** | Review of all `logger.*` calls |
| 2 | Web preview stores session token locally | **MATCHES** | `localStorage` (L-2) |
| 3 | No location; camera/photos optional; EXIF location not read | **MATCHES** | No location APIs; `exif_transpose` then re-encode drops EXIF |
| 4 | Uses incl. "weekly reports" | **CANNOT VERIFY** | No weekly-report feature found in code — consider removing the phrase |
| 5 | Emergent: MongoDB Atlas, Tigris, AES-256, gateway | **CANNOT VERIFY** | Infrastructure claims; code only shows `MONGO_URL` and `integrations.emergentagent.com` |
| 5 | OpenAI receives photos, text, remaining targets, diet, allergies, food names, feeling notes; no name/email/ids | **MATCHES** | Prompt review §8 |
| 5 | "we do not permit use of your data to train … where the gateway allows us to opt out" | **CANNOT VERIFY** | Gateway behaviour |
| 5 | USDA/OFF receive only search text/barcode | **MATCHES** (server); **PARTIAL** (client fetches OFF product image URLs directly — device IP) | `image_url` returned to client |
| 5 | **RevenueCat receives an anonymous app user ID + receipts** | **POTENTIAL MISMATCH** | `Purchases.setEmail(email)` sends email (M-4); SDK also sends device identifiers |
| 5 | APNs/FCM/SuprSend receive device token + notification text | **MATCHES** | `push.py` |
| 5 | SendGrid receives email + code | **MATCHES** | `password_recovery.py` |
| 5 | Other users see username, name, Nom, and per toggles streak/achievements/posts | **MATCHES** | `_pub`, `POST_PRIVACY` |
| 6 | Storage in US and India | **CANNOT VERIFY** | — |
| 7 | Caches 7–30 days without identity | **MATCHES** (logical age check; no TTL index — L-11) | `_age_days` |
| 7 | Server logs ≤90 days; deletion from backups ≤30 days | **CANNOT VERIFY** | Emergent |
| 8 | TLS in transit; Argon2; signed session token; every request scoped to own account; photos served only with session | **MATCHES** | Confirmed by review and probes (note: token may travel in URL — M-2) |
| 9 | Deletion list (incl. Apple revoke, RevenueCat customer, photos erased immediately, referrals anonymised; residual ids at RC/push relay; SendGrid logs) | **MATCHES** | §7 table; the "zero-byte tombstone" is not mentioned (L-4) |
| 9 | Respond to rights requests within 30 days | **CANNOT VERIFY** | Process, not code |
| 10 | Sensitive info never sold / shared with friends, advertisers, brokers | **MATCHES** | No such integrations |
| 11 | Not directed to under-18; delete on report | **MATCHES** | `age ge=18`; Terms 18+ |
| — | Cloudflare edge in the request path | **NOT MENTIONED** | Observed `server: cloudflare` (part of Emergent infra; confirm and disclose if required) |

---

## 10. Terms / product-claims review points (for legal, not conclusions)

| Topic | Terms text | Product behaviour | Review note |
|---|---|---|---|
| AI accuracy | §6: AI output labelled estimate; must review | UI labels + confirm step | Consistent |
| Nutrition accuracy | §5–6, §16 disclaimers | Database vs AI vs manual tags | Consistent |
| Weight-loss claims | §7 no guarantee | Onboarding copy "Lose weight — A steady, sustainable deficit" | Mild; acceptable, legal to confirm |
| Subscription | §10 monthly/annual auto-renew, cancel ≥24 h before, managed in store, deleting account ≠ cancel | Paywall shows RevenueCat packages, monthly-equivalent price, restore button; Terms/Privacy links from `EXPO_PUBLIC_TERMS_URL/PRIVACY_URL` | **Verify** those env URLs are set in the production build (paywall `LEGAL` constant) — Apple requires visible links to Terms (EULA) and Privacy on the paywall |
| Free trial / intro offer | §10 "if offered, described at purchase" | No trial logic in code; depends on store config | Consistent |
| Refunds | §11 via Apple/Google | No in-app refund logic; refunded transactions end Premium (`refunded_at`) | Consistent |
| Premium features list | Paywall `BENEFITS`: "Unlimited AI meal scans…", "Advanced progress insights", "Future premium features" | AI unlimited ✅; saved meals cap 100 for free ✅; **"Advanced progress insights"** — no Premium-gated progress feature was found in code | **Potential over-claim** on the paywall; legal/product to confirm or remove |
| Availability | §16 "as available" | No SLA | Consistent |
| Account deletion | §18 path "You → Account → Delete account" | `DELETE /me` wired in profile | Consistent |
| Age | §2 18+ | enforced | Consistent |

---

## 11. Health / wellness safety flags (exact locations; for legal/clinical review)

| Location | Behaviour | Why flag |
|---|---|---|
| `backend/nutrition.py:48-61` `compute_targets` | Deficit up to 25 % TDEE / 2 lb·wk⁻¹; floors 1,200 / 1,500 kcal; "unspecified" sex uses female floor | Reasonable, but 1,200 kcal unsupervised is at the edge of common guidance; clinical review |
| `backend/routes_auth.py:54-59` `TargetsIn` + `frontend/app/edit-targets.tsx:30-32` | **Manual** targets allow 1,000 kcal, 20 g protein, 10 g fat with **no warning** in manual mode (warnings only in auto-macro path `macro_targets.py:53-58`) | Possible facilitation of very-low-calorie dieting; consider the same low-calorie warning + dietitian referral text in manual mode, or raise manual floor to 1,200 |
| `backend/routes_tracking.py:409-444` Feed-Me | "Calories remaining are very low; suggest light snacks under 200 kcal"; allergies passed to model | Allergen reliance on LLM; add on-screen allergen caution per suggestion |
| `backend/routes_tracking.py:34-44` `ExerciseIn` | User-entered `calories_burned` up to 5,000; `exercise_adds_calories` can raise daily budget | Over-reported burn → over-eating budget; informational |
| `backend/push.py:133-138` reminders | "You still have 40 g of protein to go!", streak pressure "keep your streak alive!" | Gamified eating prompts could be sensitive for disordered-eating users; Terms §5 addresses; consider an opt-out already exists (toggles) ✅ |
| `backend/mood.py`, Terms §5 | "sick"/"sad" states only change Nom's look | No diagnosis — ✅; ensure no future feature infers health |
| `frontend/app/onboarding.tsx:236` | "These targets are estimates… NomNom isn't medical advice." | ✅ present at point of target creation |
| Streak/level/achievements | Entertainment per Terms §4 | ✅ |

No functionality was found that diagnoses, treats, promises weight loss, or recommends below-floor automatic targets.

---

## 12. Abuse scenarios considered

| Attempt | Outcome |
|---|---|
| Read/modify/delete another user's logs, photos, saved meals, mood, exercise, weight | Blocked (`404/403`, probes) |
| Reference another user's photo in own log | Blocked `403` |
| Path traversal in `/files` | Blocked `404` |
| Set `plan=premium` / cosmetics via `PATCH /me` | Ignored (extra fields dropped) |
| Register push token for another user | Blocked `403` |
| React to a non-friend's post | Blocked `403` |
| Use token after account deletion / password reset | Fails `401` |
| Enumerate users | **Possible** via signup 409, Apple login hint (M-7) and username wildcard regex (M-1) |
| Credential stuffing | **Possible** — no login throttle (H-2) |
| Free Premium | Sandbox flag if left on (H-1); otherwise server-verified, refunds/expiry honoured, grace bounded |
| Steal premium via wrong-user restore | Prevented: RC App User ID = Mongo id; restore on another account would attach the receipt to that id at RevenueCat (store-level alias) — standard RC behaviour; server re-verifies per id |
| Spam password reset | Rate-limited 3/email, 30/IP per 15 min; generic response |
| Abuse AI endpoints / run up cost | **Partially possible** (M-5): mood AI un-gated, no image size cap, Premium uncapped, signup farming |
| Upload malicious file | Stored but only retrievable by uploader, served with storage content-type; no execution path (L-10) |
| Manipulate calorie/macro values | Own data only; bounded on create, upper bounds missing on PATCH macros (L-12) |
| Bypass deletion / retrieve deleted data | Not possible via API; residual tombstone keys & provider-side records as disclosed |
| Exploit push | Cannot target others; notification text is server-generated |
| Obtain internal info | Validation errors sanitised; `/docs` not public; 503 messages generic; stack traces not returned |
| NoSQL operator injection | Typed Pydantic fields; dict bodies key-whitelisted; only the regex sink (M-1) |

---

## 13. Failure modes of external providers

| Provider down | Behaviour | Safe? |
|---|---|---|
| RevenueCat | `refresh_subscription` → bounded grace (≤72 h, never past store expiry) for previously verified Premium, else `free`; 60 s retry cooldown; `/me/entitlement` returns 503 honestly; never honours client flags; deletion queued | ✅ (no premium grant, no wrong user) |
| OpenAI / Emergent LLM gateway | 45 s cap → friendly 503; free-tier reservation refunded (error status doesn't count); photo upload cancelled | ✅ |
| Object storage | Analysis continues with `image_path=None`; `/files` → 404; deletion erasure logs failure counts (photos may survive if storage is down **during deletion** — no retry queue for photo erasure) | ⚠️ add retry for photo erasure |
| Apple JWKS/token endpoint | Sign-in fails closed (`401`); refresh-token exchange best-effort; revocation best-effort on delete | ✅ (fail-closed auth) |
| SendGrid | 503 "not available" if unconfigured; delivery failure clears code, generic message | ✅ |
| USDA / OFF | Falls back to the other provider; 503 if both; outage never pinned into the 7-day cache | ✅ |
| Push relay | All sends wrapped; never blocks primary operation | ✅ |
| MongoDB | Requests 500 (uncaught) — FastAPI default handler returns generic "Internal Server Error", no details | ✅ (availability only) |
| Shared cache returning another user's data | Caches hold no user data | ✅ |

---

## 14. Areas requiring human / legal review

1. Privacy Policy §5 wording for RevenueCat (email + SDK device identifiers) and App Store privacy nutrition label (M-4).
2. Disclosure of Cloudflare/edge logging and confirmation of Emergent infrastructure claims (Atlas, Tigris, AES-256, regions, log/backup retention, no-training).
3. Photo retention for discarded scans and the zero-byte tombstone (M-9, L-4).
4. Manual 1,000-kcal targets without warning; 1,200-kcal floor; streak/protein push copy for at-risk users (§11).
5. Paywall "Advanced progress insights" claim vs shipped features; presence of Terms/Privacy links on the paywall in production build (§10).
6. "Weekly reports" and "export your data" statements in the Policy — align with actual features/process.
7. Allergen reliance on LLM in Feed-Me — on-screen caution per suggestion.
8. Data-export process (manual via support) and 30-day response commitment — operational readiness.
9. Children's data: 18+ gate is a self-declared age field; confirm acceptable for your jurisdictions.

---

## 15. Areas that could not be verified
See §3 (production flag values, Emergent infrastructure claims, provider retention, real-device Apple flow, live CVE scan, regex load at scale, push-relay retention).

---

## 16. Overall technical launch recommendation

**FIX BEFORE SCALE.**
- **Before the production/TestFlight release:** confirm `REVENUECAT_ALLOW_SANDBOX`, `ENABLE_DEV_TOOLS`, `ENABLE_DEMO_ACCOUNT` are off in production secrets (H-1, M-6); add login/signup throttling (H-2); escape the username regex (M-1); resolve the RevenueCat-email policy mismatch (M-4); cap `image_base64` and gate the mood AI call (M-5).
- **Shortly after launch:** short-lived photo URLs instead of session JWT in query (M-2), token lifetime/logout revocation (M-3), orphan-photo cleanup (M-9), dependency upgrade & pruning (M-8), analytics prop allow-list (L-3), security headers (L-8).

This is a technical audit for remediation planning and professional review; it is not a statement of legal compliance or a guarantee of security.
