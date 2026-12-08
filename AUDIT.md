# NomNom audit — December 8, 2026

Scope: the app (`frontend/`), the new API (`api/`), the database (`supabase/`), the move off Emergent (`api/scripts/import-emergent.ts`, `MIGRATION.md`), and the build and release setup.
The original audit was read-only. The status below was added after the fixes on the night of December 8.
"Needs check" means the problem depends on setup or on a real device, so it should be confirmed before fixing.

Legend: 🔴 must fix before 1.1.0 ships · 🟠 should fix before 1.1.0 · 🟡 later / nice to have


## Status after the overnight fixes

**Fixed in code and deployed to the API:** #2, #3, #4, #5, #6 (encryption flag added; iPad stays on because 1.0 supported it), #7 (no live RevenueCat answer means no Premium), #8 (AI slots reserved before calling, mood AI capped at 10 a day, rolling 24-hour cap), #9, #10, #11, #12, #13, #15, #16, #17, #18, #19, #20, #21, #22, #23, #24, #25 (age check, signup analytics, Achievements retry, strong passwords already on), #30–#34 (runbook reordered; the importer now refuses to run once Supabase has newer logs than Emergent, unless `--force`).
Also fixed overnight: user reports with a `reports` table, photo shrinking before upload, a sign-out that clears push, reminders and widget, and the "Can't connect" screen.

**Needs the owner:**
- #1: fill in the legal placeholders (company address, contact email, privacy contact email, governing law state, minimum age). The banner and placeholders go once these are in.
- #26, #27: `eas init`, `EXPO_TOKEN` in GitHub, and the App Store Connect API key, widget signing and push key in `eas credentials`.
- #28: a custom API domain (for example `api.nomappsllc.com`) before building 1.1.0.
- #6/#34: Supabase Pro before switch day.
- Section 6: add `REVENUECAT_SECRET_API_KEY`, `USDA_API_KEY` and `APP_PUBLIC_URL` in Vercel. Without the RevenueCat key, nobody can get Premium from the server's check.
- Create the `support@nomappsllc.com` mailbox.

**Still open (lower priority):** #14 (sandbox purchases grant Premium; handy for TestFlight), #29 (brand fonts not loaded), #31 (one bad row still stops the import; the practice copy will show it), #35 (check old passwords during the practice copy), a per-IP rate limit (use the Vercel firewall), size caps on saved meals, and a low-risk push-token takeover.

---

## 1. Blockers for App Store review

| # | Problem | Where | Fix |
|---|---|---|---|
| 🔴 1 | **The Terms and Privacy Policy are unfinished drafts.** They still contain `[CONTACT EMAIL]`, `[COMPANY ADDRESS]`, `[MINIMUM AGE…]`, `[GOVERNING LAW…]` and a note to a lawyer. The app also shows a banner saying "should be reviewed by a qualified attorney". The Privacy Policy says passwords use Argon2, but Supabase uses bcrypt. | `api/lib/legalDocs.ts`, `frontend/app/legal.tsx:28` | Owner supplies the details. Then remove the banner and add a check that refuses to serve placeholders. |
| 🔴 2 | **The Terms and Privacy links on the sign-up screen send you back to Login**, and the form is wiped. Reviewers tap these. | `frontend/app/_layout.tsx:59` | Let signed-out users open `/legal`. |
| 🟠 3 | The paywall promises **"Future premium features"**, which Apple rejects. | `frontend/app/paywall.tsx:14` | Remove the line. |
| 🟠 4 | Users can block but can't **report** other users. Apple requires a report option for user-generated content such as names and posts (guideline 1.2). | `frontend/app/friends.tsx` | Add a "Report" action next to Block. |
| 🟠 5 | A **microphone permission** prompt is probably added even though the app never records audio *(needs check in a build)*. The camera prompt text doesn't mention barcode scanning. | `frontend/app.json` plugins | Set `microphonePermission: false` and reword the camera text. |
| 🟡 6 | No `ITSAppUsesNonExemptEncryption=false` setting, so every TestFlight upload asks the export-compliance question. `supportsTablet: true` means Apple also reviews on iPad. | `frontend/app.json` | Add the flag. Turn off tablet support or check the iPad layouts. |

## 2. Security and money

| # | Problem | Where | Fix |
|---|---|---|---|
| 🔴 7 | **Anyone can make themselves Premium** with one request (`POST /me/entitlement {premium:true}`). That gives unlimited AI scans, which you pay for. The old Emergent backend had the same hole. `REVENUECAT_SECRET_API_KEY` **isn't set in Vercel**, so the server can't double-check purchases. | `api/lib/routes/auth.ts:178` | Verify with RevenueCat on the server before granting Premium. Add the RevenueCat secret key to Vercel. |
| 🟠 8 | **The free AI limit can be bypassed** by sending many requests at once. Mood check-ins call the AI with no limit at all. Changing the device time zone can roughly double the daily allowance. There is no rate limiting. | `api/lib/aiUsage.ts`, `api/lib/mood.ts`, `api/lib/routes/food.ts` | Reserve the AI slot before calling the AI. Put a daily cap on mood AI calls. Add a basic per-user rate limit. |
| 🟠 9 | **Refunds don't remove Premium.** CANCELLATION and BILLING_ISSUE events are ignored. When RevenueCat can't be reached, TRANSFER events guess. | `api/lib/routes/billing.ts` | Re-check RevenueCat on every event. When RevenueCat can't be reached, skip instead of guessing. |
| 🟠 10 | **A photo's file path is accepted from the app without checks.** With a leaked path, one user could view another user's meal photo. Deleting their own account would also delete that photo. | `api/lib/routes/food.ts`, `api/lib/routes/tracking.ts:443` | Only accept `nomnom/uploads/<own id>/<uuid>.jpg`. |
| 🟠 11 | **A demo account with a public password** (`demo@nomnom.app` / `DemoPass123!`) is in the Emergent database and would be copied into production. | `backend/api_app.py:36`, importer | Skip it in the import. Create a private App Review account instead. |
| 🟡 12 | Account claiming relies on the Supabase "Confirm email" setting staying on. If it's ever turned off, someone could take over a migrated account. | `api/lib/auth.ts:52` | Require a confirmed email before linking. |
| 🟡 13 | A blocked user can re-friend you with your invite code. | `api/lib/social.ts:236` | Check blocks when an invite is redeemed. |
| 🟡 14 | Purchases made in sandbox/TestFlight grant real Premium in production. | `api/lib/routes/billing.ts` | Decide whether that's OK (it's handy for testing). |

## 3. Bugs users would notice

| # | Problem | Where | Fix |
|---|---|---|---|
| 🟠 15 | **Opening the app offline, or while the API is slow, shows the Login screen** even though the user is still signed in. Logging in from there fails too, because they're offline. It looks like they were logged out. | `frontend/src/auth-context.tsx:213` | Show a "Can't connect — Retry" screen instead, and retry when the app comes back to the foreground. |
| 🟠 16 | **A brief Supabase outage signs everyone out**: any failure to check the login counts as "invalid token". | `api/lib/auth.ts` | Return "try again" (503) on network errors, or verify logins locally, which also makes every request faster. |
| 🟠 17 | **Large photos may fail to scan.** Vercel caps uploads at 4.5 MB and the app sends full-size photos *(needs check with a real iPhone photo)*. Slow AI replies get cut off at 60 seconds and shown as a raw error. | `frontend/app/scan.tsx:32`, `api/lib/ai.ts` | Resize photos to about 1600 px before upload. Set the AI timeout to about 40 s. Show a friendly message for non-JSON errors. |
| 🟠 18 | **A purchase can succeed while the app says it failed** (Apple charged, server sync blipped). "Start Premium" can also stay greyed out for the whole session. | `frontend/app/paywall.tsx:44`, `frontend/src/auth-context.tsx:192` | After the store confirms, show "Activating…" and retry in the background. |
| 🟠 19 | **After signing out or deleting the account**, local reminders keep firing and the home-screen widget still shows the old user's data. | `frontend/src/auth-context.tsx:280` | Clear reminders, the widget data and the push token when signing out. |
| 🟠 20 | **The notification permission prompt appears right after sign-up**, before onboarding and with no explanation, so many people tap "Don't Allow". | `frontend/src/auth-context.tsx:244` | Ask after onboarding, with a short note from Nom. |
| 🟠 21 | **Users upgrading from 1.0 are silently signed out.** Migrated users whose password couldn't be carried over only see "Invalid email or password". | `frontend/src/auth-storage.ts`, `frontend/app/(auth)/login.tsx` | Show "We've upgraded accounts — log in again, or tap Forgot password". |
| 🟡 22 | The email confirmation link briefly shows Login. If loading the profile fails at that moment, the user gets stuck there. | `frontend/app/auth/callback.tsx` | Wait for the profile to load before leaving the screen. |
| 🟡 23 | Error messages are hidden behind pop-up sheets, for example a failed "Delete account". | `frontend/src/ui.tsx:283` | Show errors inside the sheet. |
| 🟡 24 | Tapping a notification when the app is fully closed probably doesn't open the right screen *(needs check on a device)*. | `frontend/app/_layout.tsx:74` | Navigate once the app has finished loading. |
| 🟡 25 | Smaller issues: Achievements "Retry" stays stuck on the error; changing units and the Support email can fail silently; onboarding accepts ages under 13; the sign-up form doesn't offer iOS strong passwords; the "signup_completed" analytics event never fires; Premium granted outside RevenueCat is removed on launch. | various | Quick fixes. |

## 4. Release setup (TestFlight)

| # | Problem | Fix |
|---|---|---|
| 🔴 26 | **Push notifications can't work yet**, because there is no EAS project ID. Builds may fail too. | Create the Expo project (step 1 of the TestFlight setup) and commit its ID. |
| 🔴 27 | **The GitHub workflow will fail at upload and signing.** It needs an App Store Connect API key in EAS, a signing profile for the widget target `com.nomappsllc.nomnom.NomWidget`, and the Apple push key. | Cover all three when running `eas credentials`. |
| 🟠 28 | **The API address baked into the app is `nomnom-api-beta.vercel.app`.** Once 1.1.0 ships it can never change, the same lock-in we're leaving Emergent to escape. | Point a domain you own at Vercel, for example `api.nomappsllc.com`, before building 1.1.0. |
| 🟡 29 | Fonts from the design guide (Fredoka/Nunito) are never loaded, so the app uses system fonts. White text on coral, and grey on cream, are hard to read. About 10 unused packages are installed. | Polish pass. |

## 5. Moving data off Emergent

| # | Problem | Fix |
|---|---|---|
| 🔴 30 | **The runbook copies the data before 1.1.0 exists.** Anything 1.0 users log after the copy is lost, or they're locked out for days during App Review. Re-running the import later would overwrite newer data. | Reorder: practice copy → build, test and get 1.1.0 approved with manual release → maintenance on → final copy → release. Never re-run the import after that. |
| 🟠 31 | **One bad row stops the whole import** (for example duplicate usernames or emails, or a duplicate friendship), and the dry run can't catch it. | Rehearse against a scratch database. Skip bad rows into a reject file instead of stopping. |
| 🟠 32 | Re-running the import doesn't apply deletions or password changes. An account deleted on Emergent between the practice copy and the final copy would come back. | Wipe the practice copy before the final copy. |
| 🟠 33 | During the transition, users may get every reminder twice (Emergent and Supabase both send). | Turn off Emergent's scheduler at the final copy. |
| 🟠 34 | Backups: Supabase Free has no downloadable backups. The only copy of the Emergent data would be on your laptop. | Supabase Pro before cutover, and keep an encrypted copy of the export. |
| 🟡 35 | Whether old passwords carry over depends on Supabase accepting the old (argon2) password hashes *(needs check during the practice copy)*. Billing rows for deleted users are dropped. The import check only counts users. | Check during the practice run. |

## 6. Missing settings in Vercel

- `REVENUECAT_SECRET_API_KEY`: needed for #7 and #9.
- `USDA_API_KEY`: food search currently uses the shared `DEMO_KEY` (30 requests an hour), which will run out. A free key is at api.data.gov.
- `APP_PUBLIC_URL`: without it, invite links have no URL.

## What's in good shape

- Every endpoint the app calls exists in the new API, with the same fields, status codes and error format.
- Data access is scoped per user throughout (no cross-user reads of logs, posts or friends). The database is locked down with RLS, and the photo bucket is private.
- The webhook and cron secrets are compared safely, and webhook replays are de-duplicated.
- Account deletion is complete: data, photos and the login.
- The paywall has Restore, Manage, prices and auto-renew text.
- Every Emergent collection is exported and imported with the same IDs, so RevenueCat purchase history stays attached.
- Supabase login uses PKCE with the session kept in the iOS Keychain, and password reset is handled properly.
