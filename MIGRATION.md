# Moving NomNom off Emergent: runbook

Goal: run NomNom on accounts you own without losing a single user record, photo, login or subscription.

**Rule of thumb:** until step 6, the live Emergent app keeps running exactly as it is today. Rolling back before then means doing nothing.

## How the pieces fit
- **Same IDs everywhere.** Each user's MongoDB `_id` is also their RevenueCat ID. The export keeps every `_id`, so purchases still match the right person.
- **Same login secret.** Copying `JWT_SECRET_KEY` from Emergent means nobody gets logged out.
- **Purchases live with Apple + RevenueCat, not Emergent.** Keep the bundle ID `com.nomappsllc.nomnom` (confirmed in App Store Connect; App Store app ID 6819464573) and the same RevenueCat project, and subscriptions carry over automatically.
- **Old app versions.** The installed app has the Emergent URL built in. You'll get both servers working, whichever URL a phone calls:
  - **Before cutover:** the new server runs in pass-through mode and forwards to Emergent.
  - **At cutover:** they swap. The new server runs normally, and Emergent forwards to it.
  - **Result:** there's one database at all times, and no phone ever breaks.

## Code switches (all off by default, so the code behaves exactly like today)
| Setting | Effect |
|---|---|
| `AI_PROVIDER=openai` + `OPENAI_API_KEY` | AI features call OpenAI directly instead of through Emergent |
| `STORAGE_PROVIDER=s3` + `S3_*` | Meal photos go to your bucket (Cloudflare R2 / AWS S3), using the same file paths |
| `PUSH_PROVIDER=expo` | Push via Expo Push Service. Device tokens are stored in `push_tokens` |
| `REVENUECAT_WEBHOOK_AUTH` | Enables `POST /api/webhooks/revenuecat`: the server learns about purchases from RevenueCat directly and logs each event in `billing_events` |
| `MIGRATION_EXPORT_TOKEN` | Enables `/api/admin/export/*` (used by `scripts/migration/import_from_export.py`) |
| `MAINTENANCE_MODE=true` | Writes return a friendly 503 while the final copy runs |
| `PROXY_UPSTREAM_URL` | The whole server becomes a pass-through to that URL (no database needed) |
| `MIN_APP_VERSION` + store URLs | Builds older than this show an "Update NomNom" screen |
| `RUN_SCHEDULER=false` | Turns off the reminder loop (only one live server may run it) |

The full settings template is in `backend/env.example`.

## Step 1: accounts (you)
- [x] **App Store Connect:** app is in your Nom Apps LLC account (bundle ID `com.nomappsllc.nomnom`, version 1.0 live).
- [ ] **Apple Developer → Identifiers → App Groups:** make sure `group.com.nomappsllc.nomnom` exists and is enabled on the app ID (the home-screen widget needs it). Expo's build tool can also create it.
- [x] **RevenueCat:** project `proj14ab3918` is owned by you alone. Still to check: the App Store app's In-App Purchase key was created in your Apple account.
- [ ] **Expo:** create an account, then run `npx eas init` in `frontend/`. This sets the project ID that new builds and push tokens need.
- [ ] **MongoDB Atlas** cluster, **Cloudflare R2** bucket (private), **OpenAI** API key, and a host for the API (Railway, Render or Fly; the `backend/Dockerfile` works on all of them).
- [ ] **A domain for the API**, e.g. `api.yourdomain.com`.
- [ ] **From the Emergent backend's `.env`:** copy `JWT_SECRET_KEY` and note the live backend URL (`EXPO_PUBLIC_BACKEND_URL` in Emergent's frontend `.env`).

## Step 2: put this code on Emergent (no behaviour change)
Deploy this branch to the Emergent backend, either by asking the Emergent agent to pull it from GitHub or by pasting the changed files. Nothing changes for users: every new switch is off. From then on Emergent also records Expo push tokens, so they get copied over later.

## Step 3: new server in pass-through mode
Deploy `backend/` to your host with only `PROXY_UPSTREAM_URL=<Emergent backend URL>`. Point `api.yourdomain.com` at it. Check `https://api.yourdomain.com/api/` returns `{"app":"NomNom",...}` (forwarded from Emergent).

## Step 4: ship the app update
- In `frontend/`, set `EXPO_PUBLIC_BACKEND_URL=https://api.yourdomain.com` and keep the same RevenueCat public keys.
- Bump the version (e.g. 1.1.0), then build and submit with EAS (`eas build -p ios`, `eas submit -p ios`).
- The update also includes the update gate and Expo push tokens.
- It's safe to release any time, because the new domain is still forwarding to Emergent.

## Step 5: rehearsal copy
On Emergent, set `MIGRATION_EXPORT_TOKEN` (40+ random characters). On your computer:
```bash
pip install pymongo requests boto3
```
```bash
SOURCE_URL=<Emergent backend URL> MIGRATION_EXPORT_TOKEN=... TARGET_MONGO_URL=... TARGET_DB=nomnom S3_BUCKET=... S3_ENDPOINT_URL=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... python scripts/migration/import_from_export.py
```
Then run a **second** copy of the backend (staging, not on your main domain) in normal mode against the new database. Check:
- [ ] Log in with a real existing account (yours). History, streak, Nom and photos all show.
- [ ] Your premium status is correct. "Restore purchases" works.
- [ ] Photo scan, describe, "What should I eat?" and the feelings check-in work (OpenAI key).
- [ ] The count table from the script shows no "FEWER IN TARGET" rows.

## Step 6: cutover (about 15 minutes, best late at night)
1. On Emergent, set `MAINTENANCE_MODE=true`. Reads keep working; writes pause with a friendly message.
2. Run the import again with `--fresh`. Confirm the counts match.
3. On your host, switch from pass-through to normal mode:
   - Remove `PROXY_UPSTREAM_URL`.
   - Set the full settings, including `JWT_SECRET_KEY` (same as Emergent), `AI_PROVIDER=openai`, `STORAGE_PROVIDER=s3`, `PUSH_PROVIDER=expo`, `RUN_SCHEDULER=true` and `REVENUECAT_WEBHOOK_AUTH`.
4. On Emergent, set `PROXY_UPSTREAM_URL=https://api.yourdomain.com` and remove `MAINTENANCE_MODE`. Old app versions now go through to the new server.
5. In RevenueCat → Integrations → Webhooks, add `https://api.yourdomain.com/api/webhooks/revenuecat` with header `Bearer <REVENUECAT_WEBHOOK_AUTH>` and send a test event.
6. Smoke test on your phone (old build and new build).

**Rollback during step 6:** set Emergent back to normal mode (remove `PROXY_UPSTREAM_URL` and `MAINTENANCE_MODE`) and the new host back to `PROXY_UPSTREAM_URL=<Emergent URL>`. Emergent's database was never modified.

## Step 7: after cutover
- Remove `MIGRATION_EXPORT_TOKEN` from Emergent.
- Once most users have updated, set `MIN_APP_VERSION=1.1.0` (with `IOS_STORE_URL`) on your server. Older builds then ask to update. Only builds that include the update gate can show it, so keep Emergent forwarding until old-build traffic (`x-nomnom-via: emergent-proxy` in your logs) is near zero. Then cancel Emergent.
- Push notifications reach each user once they open an updated build (it registers an Expo token). Old builds stop getting pushes after cutover.
- Update the Terms and Privacy Policy (`backend/legal_docs.py`) to name your new providers, and bump the version so users re-accept.
