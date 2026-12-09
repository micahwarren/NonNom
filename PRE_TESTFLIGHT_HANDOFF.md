# NomNom — Pre-TestFlight Handoff (Release Candidate)

_Last updated: June 2026 · Companion to `PRE_APPLE_HANDOFF.md` (Apple checklist) and `docs/*` (App Store surfaces)._

**Current source change:** the owner removed NomWidget and all native extension/App Group wiring. The earlier test counts remain historical. Main-app signing still requires verification; removing the widget does not prove or refresh the main app's provisioning profile.

## 1. Final release-candidate status

**READY FOR FIRST TESTFLIGHT BUILD ONCE APPLE ACCESS IS AVAILABLE**

No known Category A (non-Apple) blockers remain. Everything that requires Apple Developer access, a signed native build or a physical device is listed in §4 and was **not** faked here.

Permanent identifiers (verified in `frontend/app.json`): iOS bundle `com.nomappsllc.nomnom` · Android package `com.nomappsllc.nomnom`. NomWidget, the App Group entitlement and Apple-targets plugin/placeholder have been removed. The former `com.emergent.healthbuddy.cfwaxa` identifier appears in **no active source**.

## 2. Exact test results (this pass)

| Suite | Result | What it covers |
|---|---|---|
| Backend `pytest tests` (full, excl. legacy `backend_test.py`) | **272 passed, 1 skipped, 0 failed** (Oct 2 2026; +19 `security/test_release_cleanup.py`, +12 `test_iter23_exercise_regression.py` (live API), +3 `security/test_exercise_post_race.py`, +4 `security/test_feed_me_refresh_usage.py`) | auth/JWT, ownership & A↔B isolation, object-level authz, traversal/encoded traversal, malicious `image_path`, log redaction, non-finite numbers, invalid dates/ids, oversized payloads, account deletion sweep (all collections + photos + widget/social cleanup), entitlement verification/grace/cooldown/race, shared AI pool, cosmetic entitlements, **rebalanced achievement progression** (`test_rebalanced_progression_tiers`, `test_iter20_achievements_rebalance.py`), RC audit (`test_iter21_rc_audit.py`: 41 external-API checks incl. privileged-field injection, lifecycle: delete → old JWT 401 → login denied → re-signup clean) |
| Former widget-state suite | Removed with the widget | Removal/configuration guards now live in `scripts/test-native-release-config.ts`; do not run the deleted suite |
| Frontend `scripts/test-nom-motion.ts` | 6 / 6 | Nom animation state machine (no leaked loops) |
| Frontend `scripts/test-reminders.ts` | 7 / 7 | deterministic notification ids (no duplicate badges) |
| Frontend `scripts/test-achievement-celebration.ts` | 4 / 4 | celebration never scheduled/rendered on a native-modal route (exercise freeze regression); MODAL_ROUTES == `_layout.tsx` modal screens |
| TypeScript `tsc --noEmit` | clean | whole frontend |
| ESLint (changed files) | 0 errors (pre-existing warnings only: react-hooks deps, RN-web deprecations) | |
| Backend import (`python -c "import server"`) | OK | startup |
| Testing-agent web E2E — iteration 23 (backend+UI) | PASS | exercise: manual/AI/null-calories/validation/PATCH/DELETE/5× parallel, adds-to-goal ON/OFF via `/summary/today`, progress/weekly/achievements downstream; UI: 3 consecutive logs on /exercise with NO celebration while open, 'First Move' celebration on return, edit sheet, Describe screen |
| Testing-agent web E2E — iteration 21 (backend+UI) | PASS | security spot-checks from outside, robustness sweep, lifecycle, Home/Log/Profile/Weight smoke |
| Testing-agent web E2E — iteration 22 (frontend) | PASS | full NEW-USER journey (signup → onboarding → first food/water/weight → mood → achievements → customize → progress → logout/login), RETURNING-USER screens (saved meals, feed-me, friends, notifications, delete-account sheet, forgot-password validation), light + dark visual sweep of every screen (no overflow, no placeholder/debug copy, 0 console errors) |
| Earlier in this RC cycle | iteration 17 (Describe-save nav fix), 18 (Phase 2 auth/onboarding), 19 (Phase 3 Home/Log/Scan/Describe), 20 (achievement rebalance + Legendary UI) | all PASS |

**Confirmed on the user's physical iPhone (Expo Go):** Describe Meal / Scan save no longer freezes; login & signup typing works; square Nom on login.

**Could NOT be tested here (environment limits):** native camera/photo picker, barcode scanner hardware, APNs delivery, StoreKit purchase/restore/refund, RevenueCat production entitlements, iOS keyboard/haptics on a signed build, public legal URLs. Widgets are no longer part of the app. See §4/§5.

**Iteration-22 items triaged as non-defects:** (a) "mood stacks" — mood check-in is intentionally multi-select; one document per (user, day) is upserted (`routes_mood.py`), the tester left earlier chips selected; (b) `/weekly-report` 404 — the weekly report is a notification/summary surface, not a route; the Progress tab holds the weekly data.

## 3. Category A — release blockers found & fixed this cycle

**CATEGORY A: NONE KNOWN** (remaining). Fixed during the RC cycle:

| Finding | Fix |
|---|---|
| Describe/Scan/Feed-me/Saved save froze touches on iPhone (`router.replace` from a native modal duplicated the `(tabs)` route) | `router.dismissTo("/(tabs)/log")`; achievement modal waits for the native stack to settle |
| Typing impossible on Login/Signup on iPhone (TextInput re-created on focus) | bubble animates in place, no focus-driven re-render, `collapsable={false}` wrappers (`AuthField`, `Field`) |
| `test_ai_key_resync` false positive (log timestamp `,401` matched as HTTP status) | regex tightened |
| Achievements intro copy contradicted the new ladder | copy updated |
| Legal screens showed a draft notice ("Items in [brackets]… qualified attorney") and both intros carried "Bracketed text marks business details still to be supplied" | removed from `legal.tsx` and `legal_docs.py`; no `[`, "bracket", "app owner", "TODO", "TBD", "attorney" remain in served Terms/Privacy (`test_release_cleanup.py`) |
| Terms §2 contradicted the 18+ requirement (parental-consent exception for under-age-of-majority users); §5 referenced "under 18" users | §2 now strictly 18+ ("If you are under 18, do not create an account"); **Terms version bumped 2026-06-01 → 2026-10-01 (Effective October 1, 2026)**; existing users are re-prompted once via `/legal-update`. Privacy stays 2026-09-30. Backend already rejects `age < 18` (`ProfileIn`) |
| "Add exercise calories to daily goal" row had a paragraph-long subtitle | subtitle "Off by default" + ⓘ button (44pt, labelled) opening a sheet with the full explanation; toggle logic/default unchanged |
| **Free "What should I eat?" refresh consumed an AI use** | "Another suggestion" called the metered generation endpoint, so a free user burned both daily uses in two taps. Per owner decision: generating/refreshing ideas is now free and unlimited (`POST /api/ai/feed-me` no longer gates or records usage); the free `meal_recommendation` allowance (2/day) is consumed only when an idea is actually logged via the new server-gated `POST /api/food/suggestion` (402 on the third pick, Premium unlimited). Screen layout unchanged; shows the authoritative `/me/usage` picks-left line. Regression: `security/test_feed_me_refresh_usage.py` (4). Note: free-tier idea generation is now un-metered LLM spend — monitor `EMERGENT_LLM_KEY` usage after launch |
| "Simulate next day" (verified, no change needed) | row renders only when `__DEV__ && EXPO_PUBLIC_DEV_TOOLS === "1"` → compiled out of release bundles; no route/deep link exists; backend `POST /api/dev/advance-day` returns 404 unless `ENABLE_DEV_TOOLS=true` exactly (regression tests added) |
| **App froze after logging an exercise on iPhone** (Category A, found in final device review) | Root cause: the achievement celebration (root-level RN `<Modal>`) had a 1.5 s "celebrate here anyway" path that presented itself while the native-stack `exercise` modal was still open — Log Exercise is the only modal screen that stays open after a write that returns `unlocked`. UIKit silently drops a presentation from a root that is already presenting; the shadow modal then swallowed every touch once the screen closed (facebook/react-native#50399). Fix: `celebrationDelay()` in `src/achievement-events.ts` holds unlocks (no timer, nothing rendered) on any native-modal route and shows them 450 ms after returning to a normal route. Regression: `scripts/test-achievement-celebration.ts` (4). Related hardening: `emit_post` now tolerates the `social_posts.dedupe_key` unique-index race so a parallel log can never 500 after the entry was saved (`tests/security/test_exercise_post_race.py`, 3) |

## 4. Category B — Apple-dependent checklist (do in this order)

- [ ] Confirm owner-provided Apple Team ID `47LP6F2JXD` in managed main-app signing
- [ ] Retain App ID `com.nomappsllc.nomnom` with Push Notifications enabled
- [ ] Confirm generated project has no widget extension or App Group entitlement; retain push entitlement
- [ ] Signing/provisioning for the main app only (no widget target)
- [ ] APNs key → push relay (`EMERGENT_PUSH_KEY` is injected at deploy; stays `placeholder` locally)
- [ ] App Store Connect: create app "NomNom: AI Calorie Tracker", bundle `com.nomappsllc.nomnom`
- [ ] Subscription group + 2 production products at **$9.99/month** and **$39.99/year** ($3.33/month equivalent, Save 67%) — proposed IDs `nomnom_premium_monthly` / `nomnom_premium_yearly`; the RevenueCat Test Store products `pro_monthly_v2` / `pro_annual_v2` are preview‑only and are **not** automatically the production Apple/Google product IDs — see `docs/SUBSCRIPTION_SETUP.md`
- [ ] RevenueCat: link Apple app, products → `pro` entitlement → current offering; copy the **production** iOS public SDK key into `EXPO_PUBLIC_REVENUECAT_IOS_API_KEY`
- [ ] Generate signed production build (Emergent Publish → iOS build) → upload to TestFlight → install on iPhone
- [ ] Run §7 device script: camera/barcode/photo permissions, push, purchase, restore, expiry/refund (sandbox), delete-account-with-subscription, login/logout/account switch, deep links, legal URLs, screenshots/metadata

## 5. Category C — deployment / manual configuration

Report only — no values printed.

| Item | Expected in production | Status |
|---|---|---|
| `ENABLE_DEV_TOOLS` | `false`/absent | REQUIRES DEPLOYMENT (preview = `true`) |
| `REVENUECAT_ALLOW_SANDBOX` | `false` | REQUIRES DEPLOYMENT (preview = `true`) |
| `ENABLE_DEMO_ACCOUNT` | absent/`false` | READY (absent) |
| `JWT_SECRET_KEY` | distinct strong production secret | REQUIRES DEPLOYMENT |
| `MONGO_URL` / `DB_NAME` | production database | REQUIRES DEPLOYMENT |
| `APP_PUBLIC_URL` | production domain | REQUIRES DEPLOYMENT (preview URL now) |
| `EMERGENT_LLM_KEY` | current, funded key | REQUIRES MANUAL VERIFICATION (balance) |
| `SENDGRID_API_KEY` | production key, verified sender | REQUIRES MANUAL VERIFICATION |
| `PASSWORD_RESET_FROM_EMAIL` | `support@nomappsllc.com` | READY |
| `USDA_API_KEY` | production key | READY (present) |
| `REVENUECAT_SECRET_API_KEY` | production secret | REQUIRES APPLE (after products exist) |
| `EMERGENT_PUSH_KEY` | injected by deployment | REQUIRES DEPLOYMENT |
| `EXPO_PUBLIC_DEV_TOOLS` | `0` | REQUIRES DEPLOYMENT (preview = `1`; also gated by `__DEV__`) |
| `EXPO_PUBLIC_BACKEND_URL` | production API | REQUIRES DEPLOYMENT |
| `EXPO_PUBLIC_REVENUECAT_IOS_API_KEY` (`appl_…`) | production public key | REQUIRES APPLE |
| `EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY` (`goog_…`) | production public key | REQUIRES MANUAL VERIFICATION |
| `EXPO_PUBLIC_REVENUECAT_TEST_API_KEY` | not used by release builds (`rcSimulated` = web/`__DEV__` only) | READY |
| `EXPO_PUBLIC_SUPPORT_EMAIL` | `support@nomappsllc.com` | READY |
| Terms / Privacy public URLs (`https://nomappsllc.com/terms`, `/privacy` → `GET /api/legal/*`) | reachable | REQUIRES MANUAL VERIFICATION (not reachable from this sandbox) |
| App Store Connect metadata entry | from `docs/APP_STORE_METADATA.md` | REQUIRES APPLE |

Secret audit: backend/frontend `.env` are git-ignored and **not tracked** (no tracked `.env` in history); no API keys, JWT secrets, SendGrid/RevenueCat/Emergent/USDA keys, certificates or private keys in tracked content or Git history (only redaction regexes and fake test strings). Server-side secrets are never bundled into the frontend (only `EXPO_PUBLIC_*` values). Logs redact JWTs, query tokens and key patterns (`server.py`, `test_log_redaction.py`).

## 6. Category D — optional / post-launch

- Migrate RN-web `shadow*` → `boxShadow` and `pointerEvents` prop → style (web deprecation warnings only)
- Clear pre-existing eslint warnings (hook deps, `import/first` in `mood-checkin.tsx`, copy apostrophes)
- Optional "Legendary" try-on in the achievement pop-up; "next unlock" teaser on Home
- Progress / You tab visual pass to match Phase 2–3 (already consistent; purely optional)

## 7. Manual real-device test script (TestFlight, iPhone)

**Install & launch**
- [ ] Install from TestFlight; cold launch shows Nom launch moment → Login
- [ ] Sign up (18+ checkbox required; under-18 rejected) → legal screen → onboarding → plan → Home
**Logging**
- [ ] Search food → add → Log tab shows it; edit quantity; delete; totals update
- [ ] Barcode: camera permission prompt (contextual copy) → scan a real barcode → result → log
- [ ] Scan Meal: camera + photo library permissions → photo → AI items → edit → save → lands on Log, taps work
- [ ] Describe Meal: type → results → save → lands on Log, taps work; free account shows "AI Logs · N of 3"
- [ ] Water +1 cup, Undo; Weight log; Exercise manual + AI logger; Mood check-in (multi-select, same-day replace)
**Nom & rewards**
- [ ] Home Nom animates, reacts after a log; Customize: equip free item, preview locked reward (progress sheet), Premium item shows paywall
- [ ] Achievements list; unlock Early Bird (3 breakfasts) → celebration pop-up → Sweatband available
**Premium (sandbox Apple ID)**
- [ ] Paywall shows **$9.99/month** and **$39.99/year · $3.33/month**, badge **Save 67%**, from the App Store; purchase monthly → Premium active after server verification
- [ ] Restore purchases; log out/in keeps Premium; second account does NOT inherit Premium
- [ ] Expire/refund in sandbox → Premium removed after grace
**Push**
- [ ] Permission prompt is contextual; receive a test/reminder notification; tapping opens the right screen
**Account**
- [ ] Forgot password → email arrives → reset → old sessions signed out
- [ ] Delete account: warning about Apple subscription + "Manage subscriptions" link; after deletion login fails; re-signup is clean
**Polish**
- [ ] Dark mode, Dynamic Type (larger text), VoiceOver on Home/Log/Paywall, landscape not required
- [ ] Legal links open from device; support email correct

## 8. App Review checklist (before Submit)

- [ ] Metadata from `docs/APP_STORE_METADATA.md` (name "NomNom: AI Calorie Tracker", no medical/clinical claims; AI values described as estimates)
- [ ] Screenshots per `docs/APP_STORE_SCREENSHOTS.md` (current UI — Phase 2/3 visuals)
- [ ] Privacy answers per `docs/APP_STORE_PRIVACY_ANSWERS.md`; age rating per `docs/APP_STORE_AGE_RATING.md` (18+ app policy)
- [ ] Review notes + review account per `docs/APP_REVIEW_HANDOFF.md` (normal production auth; no bypass, no demo flag)
- [ ] Subscriptions attached to the build; Terms/Privacy URLs live; `ENABLE_DEV_TOOLS=false`, `REVENUECAT_ALLOW_SANDBOX=false`, `EXPO_PUBLIC_DEV_TOOLS=0`
- [ ] Verify no preview-only UI (Simulate next day, Test Store banners) appears in the signed build

## 9. Rollback / backup note

No remotes were touched, nothing was pushed, no tags created, the `NomNom-1.0.0` backup was not modified. Release-candidate source = working tree on branch `main` at the commit reported in the final response (the Phase 4 / rebalance changes above are the uncommitted diff on top of `fe6845a`, to be committed by the platform on finish).
