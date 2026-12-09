# NomNom: AI Calorie Tracker

This workspace is dedicated to NomNom, a nutrition tracker with "Nom", a buddy character that reacts to what you eat and how you feel. The app is live on the App Store. It was built and hosted on Emergent, and **the current goal is to move off Emergent onto infrastructure the owner controls, without losing any existing user data or purchase history.**

## Layout
- `frontend/`: Expo (SDK 57) + expo-router app. Screens are in `app/` and shared code is in `src/`. The home-screen widget was removed in Oct 2026 at the owner's request.
  - API base URL: `EXPO_PUBLIC_BACKEND_URL` (`src/api.ts`, `src/push.ts`). It is **baked into shipped builds**.
  - Subscriptions: `react-native-purchases` (RevenueCat), entitlement `pro`, in `src/revenuecat.tsx` and `src/auth-context.tsx`.
- `api/`: the new Next.js API (Vercel). `supabase/`: database schema, cron and auth email templates.
- `backend/`: the old FastAPI + Motor (MongoDB) app. The entrypoint is `server.py`, routes are in `routes_*.py`, and shared config, auth, AI and storage are in `core.py`.
- `memory/`: product notes (`PRD.md`, `macro_method.md`, `push_setup.md`, `revenuecat.md`).
- `design_guidelines.json`: brand tokens (cream `#FFF9F5`, coral `#FF7369`, Fredoka/Nunito).

## What Emergent provided (old system; see "New architecture" for what replaces each)
| Area | Where | Today | Notes |
|---|---|---|---|
| Database | `core.py` `MONGO_URL`/`DB_NAME` | Emergent-hosted MongoDB | Copy with `mongodump`/`mongorestore` and **keep every `_id`**: user `_id` = RevenueCat app user ID. |
| Auth | `core.py` `JWT_SECRET_KEY` | HS256 JWT, 30 days | Reuse the same secret so signed-in users stay signed in. Password hashes (pwdlib) carry over as-is. |
| AI | `core.py` `ai_json` | `emergentintegrations` `LlmChat` + `EMERGENT_LLM_KEY` → OpenAI | Swap in a direct provider SDK. Callers: `routes_food.py`, `routes_tracking.py`, `mood.py`. |
| Photo storage | `core.py` `put_object_sync`/`get_object_sync` | Emergent object storage | Paths are stored in `food_logs.image_path` / `ai_usage.meta.image_path`. Copy objects to S3/R2 under the **same paths**. |
| Push | `push.py`, `frontend/src/push.ts` | Emergent relay (SuprSend). Device tokens are **not** stored in our DB | The new backend must store tokens itself. The app re-registers on every open. |
| RevenueCat setup | `memory/revenuecat.md` | Set up through Emergent's integration proxy | Confirm the RevenueCat project and the App Store Connect app belong to the owner's accounts. |
| Bundle ID | `frontend/app.json` | **`com.nomappsllc.nomnom`** (confirmed in App Store Connect, Apple ID 6819464573; same ID on the Play app in RevenueCat). No widget or app group any more | **Never change it.** The repo used to say `com.emergent.healthbuddy.cfwaxa`, which was wrong. |
| Legal copy | `backend/legal_docs.py` | Names Emergent as host/AI gateway/push relay | Update before cutover, bump the legal version. |

## Invariants for the migration
- No user, log, check-in, social, referral or `ai_usage` record may be lost. Keep ObjectIds identical.
- `users.plan` / `entitlement_source` carry premium state. The source of truth for purchases is Apple + RevenueCat, keyed by user `_id`.
- Old 1.0 builds keep calling the Emergent URL and have no update prompt. They stop working once Emergent is shut down, so email those users first. From 1.1.0 on, `GET /api/app-config` with `MIN_APP_VERSION` drives the update prompt.
- Secrets live in `.env` files (gitignored). Never commit them.

## Owner facts (confirmed)
- Company: Nom Apps LLC. Apple Team ID `47LP6F2JXD`. (The NomWidget extension was removed in Oct 2026.) Live iOS version 1.0 (App Store ID 6819464573). The next build is 1.1.0. The owner holds their own Apple Developer account.
- RevenueCat project `proj14ab3918` is owned solely by the owner (no Emergent collaborators). As of Dec 2026: 0 active subscriptions, ~5 active customers per 28 days.

## New architecture (replaces Emergent; same as Buildly)
- **Logins:** Supabase Auth (email + password, confirmation email, forgot password). The app uses supabase-js with PKCE; the session is kept in the Keychain (`frontend/src/supabase.ts`). Email links open `nomnom://auth/callback` (`app/auth/callback.tsx`).
- **API:** Next.js on Vercel in `api/`. One catch-all route (`app/api/[[...path]]/route.ts`) feeds a small router (`lib/router.ts`) that keeps the old FastAPI paths, status codes and `{detail}` errors. Routes are in `lib/routes/*.ts`.
  - Auth: `Authorization: Bearer <Supabase access token>`, checked by `lib/auth.ts`.
  - On first sign-in a `profiles` row is created, or a migrated one is claimed by email.
- **Data:** Supabase Postgres (`supabase/setup.sql`, RLS on, server-only) via postgres.js (`DATABASE_URL`). Photos go in the private Storage bucket `meal-photos`, under the same paths as before.
  - IDs are 24-hex strings, the same as the old ObjectIds. **`profiles.id` = RevenueCat app user ID; never change it.**
- **AI:** Gemini by default (`AI_PROVIDER`), OpenAI optional (`lib/ai.ts`).
- **Push:** Expo push tokens in `push_tokens`. Reminders: Supabase pg_cron → `POST /api/cron/reminders` (`supabase/reminders-cron.sql`).
- **Billing:** the same RevenueCat project. Webhook at `POST /api/webhooks/revenuecat`.
- **Builds:** EAS (owner `nom-apps-llc`, `frontend/eas.json`) and the GitHub Actions workflow `.github/workflows/testflight-hosted-mac.yml`.
- **Migration:** `api/scripts/import-emergent.ts` reads the token-gated export endpoints in `backend/routes_migration.py`, which must be deployed on Emergent. The runbook is `MIGRATION.md`.
- **Tests:** `cd api && npm test`. Needs a local Postgres at `TEST_DATABASE_URL`, default `postgresql://postgres@127.0.0.1:54329`. `tests/parity.test.ts` compares the TS logic against the original Python.
- `backend/` is the old FastAPI app as of **Oct 27, 2026** (the real live code, from the owner's private repo `micahwarren/NonNom-v1.0.1`, merged in Dec 2026). It is kept for reference and for the Emergent export only. The only additions on top of Emergent's code are `routes_migration.py` and its two hooks in `server.py`.
- Sign in with Apple (added Oct 2026): the app uses `supabase.auth.signInWithIdToken` with the Apple provider; the profile is claimed by its confirmed email. Account deletion revokes the Apple token and erases the RevenueCat customer.

## Conventions
- Dev-only endpoints are behind `ENABLE_DEV_TOOLS=true`.
- Backend tests: `backend/tests/` (pytest). Several of them call a live server.
