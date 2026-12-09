# NomNom — App Store Connect "App Privacy" worksheet

Source of truth: backend routes/collections (`routes_*.py`, `core.py`, `subscriptions.py`, `push.py`, `password_recovery.py`), frontend integrations (`src/revenuecat.tsx`, `src/analytics.ts`, `src/push.ts`), Privacy Policy (`backend/legal_docs.py`). Verified Sep 30 2026.

## Headline answers
- **Does the app collect data?** Yes.
- **Tracking (Apple definition — linking data with third‑party data for ads, or sharing with data brokers):** **No.** NomNom has no ad SDK, no attribution SDK, no data broker sharing. Analytics are first‑party (`/api/analytics/events`, stored in NomNom's own DB, no third‑party analytics SDK). RevenueCat receives only the anonymous account id + purchase receipts for entitlement verification, which Apple does not treat as tracking. → Answer **"No, we do not track"**; do not request ATT.
- **Processors (not "third parties" for Apple's purposes, data is linked to the user):** Emergent (hosting, AI gateway, object storage/Tigris, push relay), MongoDB (database on Emergent infrastructure), RevenueCat, SendGrid, Apple/Google push. **Read‑only lookups with no user data:** USDA FoodData Central and Open Food Facts receive only the search text / barcode, never an identifier.

## Data types
| Apple data type | Collected? | Purpose(s) | Linked to identity | Tracking | Feature | Processor(s) | Optional? |
|---|---|---|---|---|---|---|---|
| **Contact Info → Email Address** | Yes | App Functionality (account, login, password reset) | Yes | No | Auth, password reset | Emergent/MongoDB; SendGrid (reset emails only) | Required |
| **Contact Info → Name** | Yes (display name / username, user‑chosen, may be a pseudonym) | App Functionality (profile, friends) | Yes | No | Profile, social | Emergent/MongoDB | Name required at signup; username optional |
| **Health & Fitness → Health** | Yes — food & nutrition logs, calories/macros, water, weight & goal weight, height, age, sex, activity level, mood/feeling check‑ins | App Functionality (tracking, goals, Nom reactions, achievements) | Yes | No | Core tracking | Emergent/MongoDB; meal text/photos sent to the AI provider via Emergent for estimation (not stored by NomNom's AI path beyond the request) | Required for core feature; mood optional |
| **Health & Fitness → Fitness** | Yes — exercise entries (activity, duration, estimated burn) | App Functionality | Yes | No | Exercise | Emergent/MongoDB; exercise text to AI via Emergent | Optional |
| **User Content → Photos or Videos** | Yes — meal photos the user chooses to scan | App Functionality (AI meal estimate, thumbnail in log) | Yes | No | Photo scan | Emergent object storage (Tigris) under the user's private folder; AI provider via Emergent for analysis | Optional |
| **User Content → Other User Content** | Yes — meal descriptions, saved meal names, feed posts/reactions ("high five"), Nom name/customization | App Functionality | Yes | No | Describe, saved meals, social | Emergent/MongoDB | Optional |
| **Purchases → Purchase History** | Yes — subscription status/expiry (no card data) | App Functionality (Premium entitlement) | Yes (via anonymous app user id) | No | Premium | RevenueCat (receipt validation), Apple | Only if subscribing |
| **Identifiers → User ID** | Yes — NomNom account id; used as RevenueCat app user id and push registration id | App Functionality | Yes | No | Auth, Premium, push | Emergent/MongoDB, RevenueCat, Emergent push relay | Required |
| **Identifiers → Device ID** | **No** (no IDFA/IDFV read). Push **device token** is collected only if the user enables notifications | App Functionality | Yes | No | Reminders | Apple APNs / FCM via Emergent push relay | Optional |
| **Usage Data → Product Interaction** | Yes — first‑party events (screen/action names, e.g. "signup_completed"), no content | Analytics (first‑party only, product improvement) | Yes (stored with user id) | No | — | Emergent/MongoDB only | Required (cannot be disabled in v1; consider a toggle later — Category D) |
| **Diagnostics → Crash Data / Performance** | **No third‑party SDK.** Apple's own crash reports (opt‑in via iOS settings) only | — | — | — | — | Apple | — |
| **Location** | **No** — not collected anywhere in the shipping app | | | | | | |
| **Contacts, Browsing/Search history outside app, Financial info, Sensitive info, Audio** | **No** | | | | | | |

Notes
- "Search History" (Apple type) — in‑app food search queries are cached **globally without user id** (`search_cache`), so they are not user‑linked; answer **No** for Search History.
- Friends feature: another user can see your display name, username, Nom and (unless hidden in Privacy settings) streak/achievement count — never email, weight, food or photos. Documented in Policy §5.
- Data deletion: in‑app account deletion erases all NomNom‑controlled records and overwrites photo contents (verified by `tests/deletion_qa_runtime.py`). Residual: RevenueCat/Apple purchase records, SendGrid delivery logs, push relay registration — disclosed in Policy §9.
- Hosting disclosure to keep verbatim in the policy: data may be processed/stored on Emergent infrastructure in the **United States and India**, exact placement managed by Emergent. Do **not** claim Emergent GDPR/CCPA certification.

## Privacy "nutrition label" summary to enter
**Data Linked to You:** Email, Name, Health, Fitness, Photos, Other User Content, Purchase History, User ID, Product Interaction.
**Data Not Linked to You:** none.
**Data Used to Track You:** none.

## Update — Sign in with Apple (October 11, 2026)
Adding Sign in with Apple does **not add any new Apple data-type category**. It changes the *sources/notes* of three rows that are already declared:
- **Contact Info → Email Address** — now also received from Apple's identity token (may be a Hide My Email private-relay address). Still App Functionality, linked, not tracking, required.
- **Contact Info → Name** — now optionally received from Apple on the first authorization (user-shared). Still App Functionality, linked, not tracking.
- **Identifiers → User ID** — we additionally store the app-specific Apple user identifier (`sub`) and an Apple refresh token used solely to revoke the grant on account deletion. Still App Functionality, linked, not tracking.
Email attribute sent to RevenueCat (`$email`, added Oct 9) is covered by the existing Email Address row; processor list for that row should include **RevenueCat**.
No ATT prompt, no tracking, no new third parties: Apple is the identity provider, not a processor of NomNom data.
