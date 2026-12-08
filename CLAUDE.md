# NomNom: AI Calorie Tracker

This workspace is dedicated to NomNom, a nutrition tracker with "Nom", a buddy character that reacts to what you eat and how you feel. The app is live on the App Store. It was built and hosted on Emergent, and **the current goal is to move off Emergent onto infrastructure the owner controls, without losing any existing user data or purchase history.**

## Layout
- `frontend/`: Expo (SDK 57) + expo-router app. Screens are in `app/` and shared code is in `src/`. The iOS widget target is in `targets/`.
  - API base URL: `EXPO_PUBLIC_BACKEND_URL` (`src/api.ts`, `src/push.ts`). It is **baked into shipped builds**.
  - Subscriptions: `react-native-purchases` (RevenueCat), entitlement `pro`, in `src/revenuecat.tsx` and `src/auth-context.tsx`.
- `backend/`: FastAPI + Motor (MongoDB). The entrypoint is `server.py`, routes are in `routes_*.py`, and shared config, auth, AI and storage are in `core.py`.
- `memory/`: product notes (`PRD.md`, `macro_method.md`, `push_setup.md`, `revenuecat.md`).
- `design_guidelines.json`: brand tokens (cream `#FFF9F5`, coral `#FF7369`, Fredoka/Nunito).

## Emergent dependencies to replace
| Area | Where | Today | Notes |
|---|---|---|---|
| Database | `core.py` `MONGO_URL`/`DB_NAME` | Emergent-hosted MongoDB | Copy with `mongodump`/`mongorestore` and **keep every `_id`**: user `_id` = RevenueCat app user ID. |
| Auth | `core.py` `JWT_SECRET_KEY` | HS256 JWT, 30 days | Reuse the same secret so signed-in users stay signed in. Password hashes (pwdlib) carry over as-is. |
| AI | `core.py` `ai_json` | `emergentintegrations` `LlmChat` + `EMERGENT_LLM_KEY` → OpenAI | Swap in a direct provider SDK. Callers: `routes_food.py`, `routes_tracking.py`, `mood.py`. |
| Photo storage | `core.py` `put_object_sync`/`get_object_sync` | Emergent object storage | Paths are stored in `food_logs.image_path` / `ai_usage.meta.image_path`. Copy objects to S3/R2 under the **same paths**. |
| Push | `push.py`, `frontend/src/push.ts` | Emergent relay (SuprSend). Device tokens are **not** stored in our DB | The new backend must store tokens itself. The app re-registers on every open. |
| RevenueCat setup | `memory/revenuecat.md` | Set up through Emergent's integration proxy | Confirm the RevenueCat project and the App Store Connect app belong to the owner's accounts. |
| Bundle ID | `frontend/app.json` | **`com.nomappsllc.nomnom`** (confirmed in App Store Connect, Apple ID 6819464573; same ID on the Play app in RevenueCat). Widget app group `group.com.nomappsllc.nomnom` | **Never change it.** The repo used to say `com.emergent.healthbuddy.cfwaxa`, which was wrong. |
| Legal copy | `backend/legal_docs.py` | Names Emergent as host/AI gateway/push relay | Update before cutover, bump the legal version. |

## Invariants for the migration
- No user, log, check-in, social, referral or `ai_usage` record may be lost. Keep ObjectIds identical.
- `users.plan` / `entitlement_source` carry premium state. The source of truth for purchases is Apple + RevenueCat, keyed by user `_id`.
- Old app builds keep calling the Emergent URL until users update. Plan for that (for example, turn the Emergent backend into a pass-through to the new API after the data cutover, plus a minimum-version prompt).
- Secrets live in `.env` files (gitignored). Never commit them.

## Owner facts (confirmed)
- Company: Nom Apps LLC. Apple Team ID `47LP6F2JXD`. Widget bundle ID `com.nomappsllc.nomnom.NomWidget`. Live iOS version 1.0 (App Store ID 6819464573). The next build is 1.1.0. The owner holds their own Apple Developer account.
- RevenueCat project `proj14ab3918` is owned solely by the owner (no Emergent collaborators). As of Dec 2026: 0 active subscriptions, ~5 active customers per 28 days.

## Migration status
The code is ready on branch `claude/eloquent-mendel-qjz14j`. The step-by-step plan is in `MIGRATION.md`.
- Every Emergent dependency is behind an env switch (`AI_PROVIDER`, `STORAGE_PROVIDER`, `PUSH_PROVIDER`). The defaults keep Emergent behaviour.
- `backend/server.py` picks `api_app.py` (normal) or `proxy.py` (`PROXY_UPSTREAM_URL` set).
- New: `routes_billing.py` (RevenueCat webhook), `routes_migration.py` (token-gated export + `MAINTENANCE_MODE`), `scripts/migration/import_from_export.py`, `GET /api/app-config` + `frontend/src/update-gate.tsx`.
- Self-hosting: `backend/Dockerfile`, `backend/requirements.prod.txt`, `backend/env.example`.
- Still to do: legal copy, `eas init` (EAS project ID).

## Conventions
- Dev-only endpoints are behind `ENABLE_DEV_TOOLS=true`.
- Backend tests: `backend/tests/` (pytest). Several of them call a live server.
