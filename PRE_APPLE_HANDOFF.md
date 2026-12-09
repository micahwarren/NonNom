# NomNom — PRE‑APPLE HANDOFF (definitive release‑readiness document)

_Last verified: 30 Sep 2026 (preview job `7ac8b4f4…`). Nothing has been published; Live secrets untouched._

**Current override — owner-approved widget removal:** NomWidget, its native target, bridge and App Group entitlement are removed. Signing now concerns the main app only; do not recreate the extension/App Group from historical instructions. Earlier test counts below are historical, not a fresh native signing result.

## 1. Architecture
- **Mobile app:** Expo SDK 57 / React Native, expo‑router (file routes in `frontend/app`), TanStack Query, Reanimated, RevenueCat SDK (`react-native-purchases`). No WidgetKit extension or Apple-targets plugin. Theme in `src/theme.ts`; Nom rendering in `src/buddy.tsx` + `src/nom-rig.ts` + `src/nom-outfit.tsx`; Nom State Engine contract `src/nom-state.ts`.
- **Backend:** FastAPI (`backend/server.py` + `routes_auth/food/tracking/social/mood.py`), Motor/MongoDB, Argon2 passwords, HS256 JWT (30 d, `auth_version` revocation), SendGrid password reset, RevenueCat REST verification (`subscriptions.py`), MET‑based exercise engine, achievements, Nom state engine (`nom_state.py`), Emergent LLM gateway (gpt‑5.4) for describe/photo/exercise/mood parsing, Emergent object storage for meal photos, Emergent push relay.
- **Data:** per‑user collections (`food_logs`, `water_logs`, `weight_logs`, `exercise_logs`, `mood_checkins`, `saved_meals`, `ai_usage`, `analytics_events`, `target_history`, `push_log`, `social_posts`, `friendships`, `blocks`, `referrals`) + `users`; global caches `search_cache`, `product_cache`. Indexes created at startup (`server.py`).
- **Ingress:** `/api/*` → backend :8001, everything else → Expo web. Brand assets served from `backend/static` (`/api/static/*`).

## 2. Completed security work (all regression‑tested)
Server‑verified Premium with atomic CAS + grace + sandbox rejection · cross‑user IDOR/BOLA isolation (66 routes) · photo path ownership + traversal defence (`core.owns_upload_path`) · account deletion erasing every collection + photo contents (`core.erase_user_uploads_sync`) · secret redaction in logs (`server._RedactSecretsFilter`) · strict request models (NaN/Infinity → 422, validation errors never echo input) · invalid dates → 400 · analytics payload caps · rate‑limited auth/reset · demo account hard‑disabled unless flagged. Details: `memory/PRD.md` (audit entries), tests in `backend/tests/security/`.

## 3. Completed QA
See §14 for counts. Runtime harnesses: `tests/isolation_qa_runtime.py` (132 checks), `tests/deletion_qa_runtime.py` (24), `tests/edge_sweep_runtime.py` (80 malformed requests), `tests/test_iter16_prerelease_regression.py` (42‑step live journey), testing‑agent reports `test_reports/iteration_1…16.json`.

## 4. iOS widget — removed
The owner requested full removal of NomWidget, the Apple-targets dependency/plugin, `targets/`, the App Group entitlement, widget synchronization and widget-only tests. The main app bundle ID remains `com.nomappsllc.nomnom`. Push notifications and subscriptions remain enabled. New source-level guards are in `frontend/scripts/test-native-release-config.ts`.

## 5–9. App Store package
- Metadata: `docs/APP_STORE_METADATA.md` · Screenshots: `docs/APP_STORE_SCREENSHOTS.md` (draft mockups in `backend/static/store-screenshots/`) · Privacy answers: `docs/APP_STORE_PRIVACY_ANSWERS.md` · Age rating: `docs/APP_STORE_AGE_RATING.md` · App Review: `docs/APP_REVIEW_HANDOFF.md` · Subscriptions: `docs/SUBSCRIPTION_SETUP.md`.

## 10. Production configuration checklist (Category C — do at publish/build time; do NOT touch now)
**Backend Live secrets** (`Manage → Secrets → Live`):
`ENABLE_DEV_TOOLS=false` · `REVENUECAT_ALLOW_SANDBOX=false` · `ENABLE_DEMO_ACCOUNT` absent · `JWT_SECRET_KEY` = new strong value **different from preview** · `MONGO_URL` = deployment‑provided production DB (not preview) · `DB_NAME=nomnom_db` · `APP_PUBLIC_URL=https://<production domain>` · `EMERGENT_LLM_KEY` = current regenerated key (confirm Live row after republish) · `SENDGRID_API_KEY` present · `PASSWORD_RESET_FROM_EMAIL=support@nomappsllc.com` · `USDA_API_KEY` present · `REVENUECAT_SECRET_API_KEY` present · `REVENUECAT_ENTITLEMENT_ID=pro` (optional, default) · `EMERGENT_PUSH_KEY` (platform fills when push is configured) · `APP_NAME=nomnom`.
**Frontend build env:** `EXPO_PUBLIC_DEV_TOOLS=0` · `EXPO_PUBLIC_BACKEND_URL=https://<production domain>` · `EXPO_PUBLIC_REVENUECAT_IOS_API_KEY` = production iOS public SDK key · `EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY` as applicable · `EXPO_PUBLIC_SUPPORT_EMAIL=support@nomappsllc.com` · optionally `EXPO_PUBLIC_TERMS_URL` / `EXPO_PUBLIC_PRIVACY_URL` once nomappsllc.com pages exist (otherwise in‑app legal screens are used — fine for review).
**Verify after first deploy:** `GET /api/legal/privacy` 200 · forgot‑password sends · AI describe works · `POST /api/dev/advance-day` → 404 · paywall shows live products (after Apple step).

## 11. TestFlight test plan
Execute on a physical iPhone (iOS 17+) with the first TestFlight build; record pass/fail per row.
| Area | Steps → expected |
|---|---|
| AUTH | signup (18+ attestation) → onboarding → plan shown; logout → login; wrong password → friendly error; forgot password → code email from support@nomappsllc.com within 1 min → reset → login with new password |
| FOOD | manual log → totals update; search "apple" → log with serving; barcode scan (camera permission prompt once, denial shows Settings path) → product; describe "two eggs and toast" → editable estimate → edit calories → log; photo scan (camera + library permission) → estimate → edit after logging; delete/duplicate; saved meals save/log/delete; free AI cap message after limit |
| TRACKING | water cups +/−; weight log → Progress trend; exercise manual + AI parse; "adds to goal" toggle off by default; mood check‑in → Nom changes; Progress 7/30/90/1y; weekly report; achievements unlock + confetti |
| BUDDY | reactions/voice lines after logging; Customize free items persist across relaunch; Premium cosmetic → paywall |
| iOS | notifications permission + reminder arrives; background → foreground refresh; midnight → new-day state; no widget extension is included |
| PREMIUM (sandbox) | buy monthly; buy yearly (second tester); restore after reinstall; logout/login keeps Premium for the same account; second NomNom account on same device not Premium; sandbox renewal keeps Premium; cancel → expires at period end; refund/clear history → revoked; airplane‑mode RevenueCat outage → grace, no client grant |
| ACCOUNT | delete account (type DELETE) → subscription warning shown with "Open Apple subscriptions" → redirected to login; old credentials rejected; data gone (`GET /api/auth/me` 401) |
| FAILURE STATES | offline: friendly banners, no infinite spinners; slow network: loaders resolve; AI failure → "Nom couldn't…" toast, item can be entered manually; blurry/non‑food photo → 502 friendly message; unknown barcode → "not found, add manually"; denied camera/photos/notifications → explanatory text + Open Settings button, rest of app usable |

## 12. Apple‑blocked tasks (Category B)
Confirm the owner's Team ID `47LP6F2JXD` and main App ID `com.nomappsllc.nomnom` with Push and In‑App Purchase capabilities · main-app signing/provisioning through the existing managed credentials (no widget profile or new EAS project) · preserve the existing APNs key and push configuration (`EMERGENT_PUSH_KEY`) · App Store Connect agreements/tax/banking · subscription group + 2 products (`docs/SUBSCRIPTION_SETUP.md`) · connect products in RevenueCat, upload In‑App Purchase key/shared secret, copy production iOS SDK key · first signed build → TestFlight · run §11 on device · submit App Privacy (`docs/APP_STORE_PRIVACY_ANSWERS.md`), age‑rating questionnaire, screenshots (`docs/APP_STORE_SCREENSHOTS.md`), review account + notes (`docs/APP_REVIEW_HANDOFF.md`) → App Review.

## 13. Optional / non‑blocking (Category D)
RN‑Web deprecation warnings (`shadow*`→`boxShadow`, `pointerEvents` prop; web preview only) · ESLint cosmetics (JSX apostrophes, hook‑deps warnings) · crash reporting SDK (Sentry via `@sentry/react-native`) — Apple/TestFlight crash logs + the existing `ErrorBoundary` (logs render crashes without user data) are sufficient for initial TestFlight; integrate in `app/_layout.tsx` + `backend/server.py` when an account exists · analytics opt‑out toggle · short‑lived signed image URLs instead of `?token=` · public nomappsllc.com legal pages (in‑app screens suffice for review) · Android Play listing · Feeling‑patterns / weekly activity insights (backlog).

## 14. Final test counts (this handoff, after all changes)
- Backend offline suite (`cd backend && pytest tests -q --ignore=…runtime…`): **128 passed, 0 failed**
- Live API smoke + iteration‑16 E2E journey (`EXPO_PUBLIC_BACKEND_URL=… pytest tests/backend_test.py tests/test_iter16_prerelease_regression.py`): **52 passed**
- Runtime harnesses: isolation **132/132**, deletion **24/24**, edge sweep **0 problem responses**
- Former widget-state tests: historical **7/7**, removed with the widget; current removal guards are `frontend/scripts/test-native-release-config.ts`.
- `npx tsc --noEmit`: **clean** · ESLint on all files touched today: **0 issues**
- Post‑restart smoke (signup → 17‑year‑old rejected 422 → onboarding → food → summary → legal → delete): **all expected codes**

## 15. Known limitations
Native main-app signing, push, camera and purchases still require a signed build/device or TestFlight; widget compilation and App Group provisioning are no longer required · storage provider has no object DELETE (contents are zero‑byte‑overwritten on account deletion; documented in Policy §9) · no third‑party crash reporting yet · Live secrets panel cannot be inspected from the preview.

## 16. Exact next action after Apple Developer enrollment
1. Final identifiers remain locked: iOS bundle ID and Android package `com.nomappsllc.nomnom`. No App Group or widget extension is requested by the app. The earlier `com.emergent.healthbuddy.cfwaxa` identifier is obsolete.
2. Confirm the owner's Team ID `47LP6F2JXD` in managed main-app signing; no Apple-targets plugin or placeholder remains in app.json.
3. In the Apple Developer portal: retain the main App ID, Push Notifications capability and existing APNs key. No widget provisioning profile is needed by this source.
4. Publish (Category C values in Live) → generate the iOS build via the Emergent Publish panel → TestFlight → run §11.
