# Moving NomNom off Emergent → Supabase + Vercel

The new setup matches Buildly:

| Piece | Service | Folder |
|---|---|---|
| Logins and emails (sign up, confirm, forgot password) | Supabase Auth, with emails sent through Resend | `supabase/email-templates/` |
| Database and meal photos | Supabase Postgres + Storage (private bucket `meal-photos`) | `supabase/setup.sql` |
| API that the app calls | Next.js on Vercel | `api/` |
| Meal and streak reminders | Supabase pg_cron calls the API every 5 minutes | `supabase/reminders-cron.sql` |
| Purchases | The same RevenueCat project (`proj14ab3918`). Nothing moves. | |
| App builds | EAS (owner `nom-apps-llc`) + GitHub Actions → TestFlight | `frontend/eas.json`, `.github/workflows/` |

**Never paste keys or passwords into a chat.** Put them in the service dashboards (Vercel, Supabase, EAS, GitHub secrets) or in a local `.env.local` file, which git ignores.

Everyone keeps their account. Every user keeps the same ID, which is also their RevenueCat ID, so purchase history stays attached.

---

## 1. Supabase (about 15 min)
1. Create a project at supabase.com named "NomNom" in a US region. Save the database password in your password manager.
2. Go to **SQL Editor**, paste all of `supabase/setup.sql`, and click Run.
3. Go to **Authentication → Sign In / Providers → Email**:
   - Turn on Email.
   - Turn on Confirm email.
   - Set the minimum password length to 8.
4. Go to **Authentication → URL Configuration**:
   - Site URL: `https://nomappsllc.com` (a real web page, so a stray link never lands on an error page)
   - Redirect URLs: add `nomnom://auth/callback` and `nomnom://auth/callback?next=reset`
5. Go to **Authentication → Emails → Templates**. Paste each template from `supabase/email-templates/` (Confirm signup, Reset password). The subject line is in the comment at the top of each file.
   - These emails contain a **6-digit code** that the user types into the app, so they work even when the email is opened on a computer. Under **Authentication → Sign In / Providers → Email**, check that the email OTP length is **6**.
6. Turn on **Sign in with Apple** (the app has had it since October): **Authentication → Sign In / Providers → Apple** → enable, and under **Client IDs** enter `com.nomappsllc.nomnom`. No secret key is needed for sign-in from the iPhone app.
7. Apply `supabase/migrations/2026-12-09-emergent-october.sql` in the SQL Editor (tables and columns Emergent added in October). On a brand-new project, `setup.sql` already includes them.
8. Set up emails through Resend, replacing SendGrid. Supabase's built-in sender is limited to a few emails an hour.
   1. Create an account at resend.com and add your domain. Then add the DNS records Resend shows you.
   2. Create an API key in Resend.
   3. In Supabase, go to **Authentication → Emails → SMTP Settings** and turn on custom SMTP:
      - Host `smtp.resend.com`, port `465`, user `resend`.
      - Password: the Resend API key. Type it into this field yourself.
      - Sender: `NomNom <hello@yourdomain>`.

## 2. Vercel API (about 10 min)
1. Import this GitHub repo on vercel.com. Set **Root Directory** to `api`.
2. Add the environment variables from `api/env.example`. Get the values from these places:
   - **Supabase → Project Settings:** the Transaction pooler database URL, the project URL and the service role key.
   - **Google AI Studio:** a Gemini API key.
   - **RevenueCat:** your secret API key, plus a webhook auth value you invent.
   - **CRON_SECRET:** generate it with `openssl rand -hex 32`.
3. Deploy. Then open `https://<your-api>.vercel.app/api/health`. It should show `{"ok":true}`.

## 3. Reminders and RevenueCat
1. In Supabase, go to **Database → Extensions** and enable `pg_cron` and `pg_net`.
2. Go to **Project Settings → Vault** and add a secret named `nomnom_cron_secret`. Its value is the same as CRON_SECRET in Vercel.
3. In `supabase/reminders-cron.sql`, replace `YOUR-API.vercel.app` with your API address. Then run the file in the SQL Editor.
4. In RevenueCat, go to **Project settings → Integrations → Webhooks** and add a webhook:
   - URL: `https://<your-api>.vercel.app/api/webhooks/revenuecat`
   - Authorization header: `Bearer ` followed by the same value as REVENUECAT_WEBHOOK_AUTH.
5. Still in RevenueCat, open the iOS app settings and check that the **In-App Purchase key (P8)** is uploaded.

## 4. Practice copy from Emergent
This step needs the export endpoints running on Emergent. **Don't deploy this branch to Emergent**: Emergent's own code is newer for the old backend. Copy in only the two files that add the export:
1. In Emergent, open the code view (`</>`) → **Terminal**, and run:
   ```bash
   cd /app/backend && cp server.py server.py.bak && for f in routes_migration.py server.py; do curl -fsSL -o $f https://raw.githubusercontent.com/micahwarren/NonNom/claude/eloquent-mendel-qjz14j/backend/$f; done && python3 -c "import ast;ast.parse(open('server.py').read())" && echo OK
   ```
   `server.py` here is Emergent's Oct 27 file plus the export router and the maintenance switch, nothing else.
2. In Emergent's environment settings, set `MIGRATION_EXPORT_TOKEN` to a random value of 32 or more characters.
3. Republish (Deploy) on Emergent.
2. On your computer, create `api/.env.local` with these values:
   - `EMERGENT_URL`
   - `MIGRATION_EXPORT_TOKEN`
   - `DATABASE_URL`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
3. Do a practice copy. In the `api/` folder, run `npm install`, then `npx tsx scripts/import-emergent.ts`.
   - Read the summary. Every user should be present with the same ID.
   - The script saves a full local backup in `api/emergent-export/`. Keep that folder private and encrypted (for example an encrypted disk image).
   - Use the practice copy to test the app in step 5. It is not the real data yet.

## 5. Build 1.1.0 and get it approved (do not release yet)
1. In `frontend/`, run `npx eas-cli init`. It adds the EAS project ID to `app.json`; commit that change.
2. Add the app's public settings to EAS (`eas env:create --environment production ...`). The full list is in `frontend/env.example`:
   - `EXPO_PUBLIC_BACKEND_URL`: the API address. Use your own domain (for example `https://api.nomappsllc.com`), not the `vercel.app` one: it is baked into every build.
   - `EXPO_PUBLIC_SUPABASE_URL`
   - `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
   - The two RevenueCat public keys
3. Run `npx eas-cli credentials` once for iOS to set up signing for `com.nomappsllc.nomnom` plus the push key (the widget was removed in October, so there is no widget target).
4. In GitHub, go to **Settings → Secrets → Actions** and add `EXPO_TOKEN`. Create it at expo.dev → Access tokens.
5. In GitHub, go to **Actions → "TestFlight on a hosted Mac" → Run workflow**.
6. Test the TestFlight build against the practice copy:
   - Log in as an existing user.
   - Sign up as a new user and confirm the email.
   - Use Forgot password.
   - Scan a meal, and log food on yesterday and tomorrow.
   - Restore purchases.
   - Get a reminder.
7. Submit 1.1.0 for review with **"Manually release this version"** selected. Wait for approval.

## 6. Switch day: final copy and release
Do these in one sitting, in this order.
1. Upgrade Supabase to Pro (daily backups) if you have not already.
2. On Emergent, set `MAINTENANCE_MODE=true` and turn off its reminder scheduler, so nothing changes and nobody gets double reminders.
3. Wipe the practice data so test sign-ups and test logs do not mix with real ones. In the Supabase SQL Editor, delete the rows in the app tables (profiles, food_logs, and the rest) and the practice logins in **Authentication → Users**. Keep the schema.
4. Run `npx tsx scripts/import-emergent.ts` again. Check the summary: every user present with the same ID, no errors.
5. Users whose old password couldn't be carried over are listed in `emergent-export/needs-password-reset.txt`. They tap **Forgot password?** once.
6. In App Store Connect, release 1.1.0.
7. Once 1.1.0 is live, set `MIN_APP_VERSION=1.1.0` in Vercel. Older 1.1+ installs will then be asked to update.
8. From now on Supabase holds the real data. **Never run the import again**: it would overwrite newer changes with old Emergent data.

## 7. Leave Emergent
Do this once 1.1.0 has been live for a week or two:
1. Shut the Emergent backend down. Installs of 1.0 still call Emergent, and 1.0 has no update prompt. After the shutdown those users get errors until they update from the App Store. With about 5 active users, the simplest fix is to email them before the switch.
2. Remove `MIGRATION_EXPORT_TOKEN`.
3. Cancel Emergent and SendGrid.
4. Keep the `api/emergent-export/` backup somewhere private, or delete it.
