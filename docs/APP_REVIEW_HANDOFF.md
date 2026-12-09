# NomNom — App Review handoff

## Notes for App Review (paste into App Store Connect → App Review Information → Notes)
```
NomNom is a calorie, macro and wellness tracker with an animated companion ("Nom") that reacts to what the user logs. An account is required because all data (food logs, weight, photos) is private to the user and syncs to the server.

HOW TO TEST
1. Sign in with the review account below (or create your own; email verification is not required).
2. Onboarding asks for goal, age, height, weight, sex and activity level, then shows a personalized calorie/macro plan.
3. Home: Nom + today's calories. Tap "+" to log food:
   • Search — type "apple" (USDA FoodData Central / Open Food Facts).
   • Barcode — scan any grocery barcode (camera permission requested on first use).
   • Describe — type "two scrambled eggs and toast"; AI returns editable estimates. Edit any value before saving.
   • Photo — take/choose a meal photo; AI returns editable estimates. Estimates can be edited after logging too (tap an item on the Log tab).
4. Log tab: edit, duplicate, delete items; water cups; weight; exercise (type "ran 3 miles in 30 minutes").
5. Nom reacts after logging (mood, voice line). Profile → Customize Nom for cosmetics; some are Premium.
6. Progress tab: weight trend, weekly report; Achievements from Home.
7. Premium: Profile → "Go Premium" shows the paywall (monthly/yearly, Restore Purchases, Terms/Privacy links). Use an App Store sandbox tester to purchase. Premium is verified server‑side through RevenueCat; the review account is a normal free account unless you purchase.
8. Account deletion: Profile → Delete account → type DELETE. This permanently deletes the account and its data (Apple guideline 5.1.1(v)). A warning explains that Apple subscriptions must be cancelled separately.
9. Legal: Profile → Terms / Privacy Policy (also at https://nomappsllc.com/terms and /privacy). Support: support@nomappsllc.com.

NOTES
• AI nutrition values are estimates; users can edit everything. The app is not a medical device and gives no medical advice.
• Notifications are optional meal/water reminders; no marketing pushes.
• The app is intended for adults (18+).
```

## Review account STRATEGY (create after production exists — nothing to do now)
Do **not** use the preview demo account or enable `ENABLE_DEMO_ACCOUNT` in production (that flag bypasses nothing today, but keeping it off avoids a special‑cased account).

1. After the first production deploy, sign up **through the production app** with a dedicated mailbox you control, e.g. `appreview@nomappsllc.com`, strong password stored in your password manager. This is a completely normal account — same auth, same rate limits, same Premium rules.
2. Complete onboarding and seed realistic data by using the app for a day (a few meals, water, a weight, one exercise, one mood check‑in, 2–3 cosmetics equipped). Optionally run `scripts/seed_review_account.md` steps (manual) so the Log/Progress screens aren't empty.
3. Do **not** grant Premium manually. Reviewers test purchases with their own sandbox Apple ID; if you want the reviewer to see Premium cosmetics unlocked, buy the monthly plan on the review account with a **sandbox tester** in TestFlight (sandbox subscriptions renew/expire quickly — note the expiry in the review notes or re‑purchase before submitting).
4. Credentials never expire (no password rotation policy), JWTs are 30‑day and re‑issued on login. Make sure the password is not changed during review.
5. Put email + password in App Store Connect → App Review Information → Sign‑in required. Never commit them to the repo (`memory/test_credentials.md` is git‑ignored and is for preview only).
6. After approval you may keep the account for future reviews; delete it in‑app if you retire it.

## Common rejection checklist (already addressed)
- 5.1.1(v) account deletion in‑app ✅ (`Profile → Delete account`)
- 3.1.2 subscription info on paywall: price, duration, auto‑renew, Terms/Privacy links, Restore ✅
- 5.1.1 permission strings explain benefit (camera/photos/notifications) ✅ `app.json → ios.infoPlist`
- 2.1 demo/review account provided ✅ (strategy above)
- 1.4.1 no medical claims ✅
