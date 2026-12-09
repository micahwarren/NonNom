# NomNom — Pre-production / release checklist

## 🔴 BLOCKING — Legal (hosting region)
- [x] Hosting/data-residency confirmed by Emergent Support (US + India; MongoDB Atlas; Tigris object storage; TLS in transit, AES-256 at rest; no region/provider published) → Privacy Policy §5/§6/§8 updated, `PRIVACY_VERSION` bumped to 2026-09-30 (existing users re-accept).
- [x] No bracketed placeholders remain in Terms or Privacy Policy (`PLACEHOLDERS == []`, verified via `/api/legal/*`).
- [ ] Re-verify placeholders + wording after attorney review, before App Store / Google Play submission.
- [ ] Optional arbitration / class-action-waiver clause is intentionally **omitted**; only add if drafted by counsel.
- [ ] Attorney review of both documents.

## 🔴 BLOCKING — Configuration (production Secrets)
- [ ] `EMERGENT_LLM_KEY` in Manage → Secrets (Live) must be the **regenerated Universal Key** — set/verify it manually before or at first deploy (Secrets store is separate from preview `.env`; regenerating the key does not auto-rotate it). Redeploy after any change (~5 min propagation).
- [ ] `REVENUECAT_SECRET_API_KEY` (production RevenueCat secret)
- [ ] `REVENUECAT_ALLOW_SANDBOX` **unset/false** in production (preview-only `true`)
- [ ] `ENABLE_DEV_TOOLS`, `ENABLE_DEMO_ACCOUNT`, `DEMO_ACCOUNT_PASSWORD`, `EXPO_PUBLIC_DEV_TOOLS` **not** enabled in production
- [ ] `JWT_SECRET_KEY` distinct production value; `APP_PUBLIC_URL` = production URL; `EXPO_PUBLIC_BACKEND_URL` → production API
- [ ] `EXPO_PUBLIC_REVENUECAT_IOS_API_KEY` / `EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY` = real store app keys
- [ ] `SENDGRID_API_KEY` + `PASSWORD_RESET_FROM_EMAIL` (password reset returns 503 until set)
- [ ] `app.json` → `appleTeamId` (currently `[APPLE_TEAM_ID]`) for the Lock Screen widget target
- [ ] Android push: `google-services.json` + `expo.android.googleServicesFile` (see `memory/push_setup.md`); APNs .p8 + Google service account at build time
- [ ] Optional: `USDA_API_KEY` (avoid DEMO_KEY 30 req/hr), `REVENUECAT_ENTITLEMENT_ID` if not `pro`, `EXPO_PUBLIC_TERMS_URL` / `EXPO_PUBLIC_PRIVACY_URL` if hosting docs externally

## 🟡 Verify after deploy
- [ ] `POST /api/me/entitlement` → 200 for a real subscriber (server-side RevenueCat verification)
- [ ] Legal docs load in-app and from the store-listing URLs
- [ ] Widget + push validated on a real device build (not Expo Go)

> Superseded: the definitive checklist is now /app/PRE_APPLE_HANDOFF.md (Sep 30 2026).
