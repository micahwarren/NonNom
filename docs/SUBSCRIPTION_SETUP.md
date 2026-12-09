# NomNom Premium — subscription setup plan

Status: **PROPOSED**. Nothing below exists in App Store Connect yet (Apple‑blocked). RevenueCat already has the project, the `pro` entitlement, the current offering with `$rc_monthly` / `$rc_annual` packages and a Test Store used by the web preview.

## What the code already does (verified)
- Paywall (`frontend/app/paywall.tsx`): monthly + yearly cards from `offerings.current` (`$rc_monthly`, `$rc_annual`), price/period from the store (never hard‑coded), auto‑renew & cancel‑anytime copy, **Restore Purchases**, Terms + Privacy links, "Manage subscription" deep link to `https://apps.apple.com/account/subscriptions`. Prices are always read from the store; there is no hard‑coded price or pricing warning in the paywall (the former dev‑only pricing banner was removed).
- Premium is **server‑verified only**: `POST /api/me/entitlement` asks RevenueCat's REST API for the account id from the JWT, with atomic compare‑and‑set, sandbox rejection (`REVENUECAT_ALLOW_SANDBOX=false` in prod), grace window on RevenueCat outage (`REVENUECAT_GRACE_SECONDS`), and refund/expiry handling. The client cannot set `plan` (tested: `tests/test_iter14_live_premium.py`, isolation harness "PATCH /me plan=premium ignored").
- Free limits: AI scan/describe daily caps (`FREE_AI_LIMITS`), saved‑meal cap, premium cosmetics → 402 with upsell.
- Release builds use `EXPO_PUBLIC_REVENUECAT_IOS_API_KEY` / `_ANDROID_API_KEY` (public SDK keys); Test Store key only under `__DEV__`/web.

## Proposed App Store Connect configuration
| Item | Proposed value |
|---|---|
| Subscription group | `NomNom Premium` (reference name), group display name "NomNom Premium" |
| Product 1 | **NomNom Premium Monthly** — Product ID `nomnom_premium_monthly` (proposed; confirm before creating) — 1 month — **$9.99/month** (set manually in the ASC price schedule; let Apple auto‑convert other storefronts) |
| Product 2 | **NomNom Premium Yearly** — Product ID `nomnom_premium_yearly` (proposed; confirm before creating) — 1 year — **$39.99/year** (≈ **$3.33/month**; paywall shows **"Save 67%"**, computed from store prices, never hard‑coded) |

> **Approved launch pricing (Oct 2026): $9.99/month · $39.99/year ($3.33/month equivalent, Save 67%).** The earlier $7.99 / $49.99 figures are obsolete — do not use them anywhere in App Store Connect, Google Play Console or RevenueCat.
>
> **Test Store vs production products.** The RevenueCat **Test Store** currently contains `pro_monthly_v2` ($9.99) and `pro_annual_v2` ($39.99), attached to the `pro` entitlement and the `default` offering's `$rc_monthly` / `$rc_annual` packages. These exist only so the web preview / dev builds can exercise the paywall. They are **not** Apple or Google product IDs and must **not** be assumed to be the final production identifiers — create the App Store Connect / Play Console products deliberately (proposed IDs above, or your own), then attach *those* to `pro` and the same packages.
| Free trial / intro offer | none in v1 (avoid "free" language disputes). Can be added later as an introductory offer. |
| Subscription display description (≤ 45 chars) | `Unlimited AI scans + premium Nom cosmetics` |
| Localization | en‑US only for v1 |
| Review screenshot for each IAP | paywall screenshot from TestFlight build |
| App Store Server Notifications V2 URL | RevenueCat's Apple notification URL (from RevenueCat dashboard → Apple App Store config) |
| In‑App Purchase Key (.p8) + Issuer ID + Shared secret | upload to RevenueCat (Apple‑blocked) |

## RevenueCat mapping
| RevenueCat | Value |
|---|---|
| Project app (iOS) | create "NomNom (App Store)" with the final bundle ID → copy **public iOS SDK key** into `EXPO_PUBLIC_REVENUECAT_IOS_API_KEY` for the production build |
| Products | import the production App Store products (proposed `nomnom_premium_monthly`, `nomnom_premium_yearly`) after they exist in ASC at **$9.99 / $39.99**; the Test Store `pro_monthly_v2` / `pro_annual_v2` entries stay Test‑Store‑only |
| Entitlement | `pro` (unchanged; backend `REVENUECAT_ENTITLEMENT_ID` defaults to `pro`, client `REVENUECAT_ENTITLEMENT_IDENTIFIER = "pro"`) ← attach both products |
| Offering | keep `default` (current) → packages `$rc_monthly` → monthly product, `$rc_annual` → yearly product |
| Secret API key | already set server‑side (`REVENUECAT_SECRET_API_KEY`); rotate only if ever exposed |

Android: mirror with Google Play products of the same IDs when the Play listing is created (not Apple‑blocked, optional for iOS launch).

## Paywall wording (current, compliant)
- Title "NomNom Premium", feature list matches real gating (unlimited AI scans/descriptions, premium cosmetics, saved‑meal cap lift).
- Price line uses store `priceString` + period; footer: "Payment is charged to your Apple ID. Subscription renews automatically unless cancelled at least 24 hours before the end of the period. Manage or cancel in Settings › Apple ID › Subscriptions." + Terms / Privacy links + Restore Purchases.
- No "free", no fake discounts, no fabricated product IDs in code.

## Sandbox / TestFlight test checklist (after Apple access)
1. Sandbox tester purchases monthly → paywall closes, Profile shows Premium badge, `GET /api/auth/me` → `plan: "premium"`, `entitlement_source: revenuecat_check`.
2. Yearly purchase on a second sandbox account.
3. Restore Purchases after reinstall and after logout/login on the same Apple ID.
4. Logout → another NomNom account on the same device must **not** inherit Premium (RevenueCat `logIn/logOut` identity switch; backend verifies per account).
5. Sandbox auto‑renew (monthly renews every 5 min) → still Premium after renewal; cancel in sandbox → Premium ends at expiry (`entitlement_expires_at`), cosmetics re‑lock, AI caps return.
6. Refund via sandbox ("Clear purchase history") → revoked within the grace window.
7. RevenueCat outage simulation: block api.revenuecat.com on device Wi‑Fi → recently verified Premium persists for the grace window, then degrades gracefully with the "couldn't verify" toast; no client‑side grant.
8. Sandbox purchases must **not** count as Premium in production: confirm Live `REVENUECAT_ALLOW_SANDBOX=false`.
