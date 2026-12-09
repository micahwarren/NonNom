# NomNom — App Store Metadata (proposed, ready to paste)

All text below is written to Apple's limits and avoids unverifiable claims (no "most accurate", "guaranteed", "medically proven", "doctor approved"). AI nutrition values are always described as **estimates**.

| Field | Value | Limit / check |
|---|---|---|
| **App name** | `NomNom: AI Calorie Tracker` | 30 chars max → **26** ✅ |
| **Subtitle** | `AI Food & Macro Tracking` | 30 max → **24** ✅ |
| **Primary category** | Health & Fitness | |
| **Secondary category** | Food & Drink | |
| **Bundle ID (final)** | `com.nomappsllc.nomnom` | ✅ Locked — use this exact value for the App Store Connect record (see note) |
| **Support URL** | `https://nomappsllc.com/support` | Page must exist before submission (can redirect to `mailto:support@nomappsllc.com`) |
| **Marketing URL** (optional) | `https://nomappsllc.com` | |
| **Privacy Policy URL** | `https://nomappsllc.com/privacy` → serve the live text from `GET /api/legal/privacy` | Required; must be a public URL |
| **Terms (EULA) URL** | `https://nomappsllc.com/terms` → `GET /api/legal/terms` | Apple's standard EULA applies unless you provide this |
| **Copyright** | `© 2026 Nom Apps LLC` | |
| **Age rating** | computed by App Store Connect — see `APP_STORE_AGE_RATING.md` | |
| **Price** | Free, with in‑app subscription (see `SUBSCRIPTION_SETUP.md`) | |

> **Bundle ID note.** The permanent iOS bundle ID and Android package remain `com.nomappsllc.nomnom`, configured in `app.json`. The owner removed the iOS widget and App Group entitlement; no widget extension identifier or App Group registration is required by the current app. Use the same main bundle ID on the RevenueCat iOS app. The build‑platform‑generated `com.emergent.healthbuddy.cfwaxa` is **obsolete** and must not be registered anywhere.

## Promotional text (170 max → 151)
```
Meet Nom, the food buddy who reacts to what you eat. Log meals by typing, scanning a barcode or snapping a photo — AI does the estimating, you stay in control.
```

## Description (4000 max → ~2,350)
```
NomNom makes calorie and macro tracking feel less like homework — because you're not doing it alone. Nom, your animated food buddy, reacts to what you log, cheers your streaks and nudges you to drink water.

LOG FOOD IN SECONDS
• Describe a meal in plain words ("two eggs and toast") and let AI estimate calories, protein, carbs and fat
• Snap a photo of your plate for an AI estimate you can adjust before saving
• Scan barcodes and search a large food database (USDA FoodData Central and Open Food Facts)
• Save favorite meals and log them with one tap
• Edit any AI estimate before or after logging — you always have the final say

CALORIES & MACROS MADE SIMPLE
• Personalized daily calorie and macro goals from your profile and goal
• Clear daily view of what you've eaten and what's left
• Water, weight and exercise tracking in the same place
• Describe a workout in a sentence for a personalized calorie-burn estimate

YOUR BUDDY REACTS WITH YOU
• Nom's mood reflects your day — on track, hungry, thirsty, sleepy after a big dinner
• A quick daily "how are you feeling?" check-in shapes Nom's look
• Dozens of achievements for streaks, protein, hydration and movement
• Customize Nom with shapes, skins, hats, outfits and backgrounds

SEE YOUR PROGRESS
• Weight trend and weekly summaries, from the last 7 days to a full year
• Weekly report with your average intake and consistency
• Optional friends feed: share high fives and cheer each other's streaks

PRIVACY FIRST
• Your logs and photos are private by default
• Delete your account and its data from inside the app at any time

NOMNOM PREMIUM (optional subscription)
Unlock unlimited AI meal scanning and descriptions, premium Nom cosmetics and more. Monthly and yearly plans; cancel anytime in your Apple ID settings.

Nutrition values are estimates meant to guide everyday choices. NomNom is a wellness tracker, not a medical device, and does not provide medical advice. For individual dietary or medical guidance, talk to a qualified professional. Intended for adults 18 and over.

Questions? support@nomappsllc.com
```

## Keywords (100 bytes max → 99)
```
calorie counter,macro tracker,food log,nutrition,diet,protein,barcode,meal scanner,weight,water,AI
```
No competitor trademarks are used.

## What's New (v1.0.0)
```
Welcome to NomNom! Log food by typing, barcode or photo, track calories and macros, and meet Nom — the buddy who reacts to your day.
```

## Subscription display wording (App Store Connect → In‑App Purchases)
- **Group display name:** NomNom Premium
- **Monthly display name:** Premium Monthly — *Description:* "Unlimited AI meal scans & descriptions, premium Nom cosmetics." (max 45/55 chars respectively — verify in ASC)
- **Yearly display name:** Premium Yearly — *Description:* same as above.
- Paywall copy already states price, period, auto‑renewal, cancel‑anytime, Restore Purchases, and links Terms/Privacy (`frontend/app/paywall.tsx`).

## Reviewer notes
See `APP_REVIEW_HANDOFF.md` (copy the "Notes for App Review" block).
