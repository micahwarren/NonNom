# NomNom — App Store screenshot plan (8 images, iPhone 6.7" 1290×2796 + 6.5"/6.1" exports)

Capture from the **first TestFlight build on a real iPhone** (Settings → Developer → status bar overrides: 9:41, full battery/signal). Use a dedicated showcase account with ~3 weeks of realistic data (same recipe as the preview `showcase@nomnom.app` seed: Maya, 29, 168 cm, 71.5→65 kg goal, 22‑day streak). Light mode. Never show real customer data, emails, or the dev "Simulate next day" row. Premium badge visible only where noted. Headlines are claims‑safe (no "accurate", "guaranteed", "medical").

| # | Headline | Subheadline | Screen / state | Must be visible | Must NOT be visible | Premium? | Why here |
|---|---|---|---|---|---|---|---|
| 1 | **Meet Your Nutrition Buddy** | Nom reacts to what you eat, drink and move | Home tab, mid‑day (~70% of goal), Nom "doing well" with a voice line bubble | Nom, calorie ring "560 cal left", water + protein chips, today's date | Dev row, empty states, debugging text | No | First impression = the differentiator (Nom) |
| 2 | **Log Food in Seconds** | Type what you ate — AI fills in the numbers | Describe screen with "grilled chicken salad with avocado and a small iced latte" typed and the AI result list showing 2–3 items with editable calories | Edit affordance on an item, "Estimate" wording, Add‑to‑log button | Spinner, error toasts | No | Core logging promise |
| 3 | **Snap It. Let AI Help.** | Photo estimates you can adjust before saving | Photo scan result sheet with a real meal photo (your own plate) and item list | "Estimate — tap to adjust" label, confidence/edit controls | Camera permission dialogs, blurry photo, brand logos on packaging | No | Shows AI photo flow + user control (compliance) |
| 4 | **Calories & Macros Made Simple** | Your plan, today's totals, what's left | Log tab with breakfast/lunch/snack groups and the daily macro bar | Totals per meal, protein/carbs/fat bar, water cups | Negative "over by" states | No | Clarity of tracking |
| 5 | **Your Buddy Reacts With You** | Hungry, thirsty, thriving — Nom shows it | Mood check‑in result or Home right after logging water: Nom "energetic" + reaction line | Expression change, mood chips | Sick/sad expressions (keep tone positive) | No | Emotional hook |
| 6 | **See Your Progress** | Weight trend, weekly report, consistency | Progress tab, 30‑day range, downward weight trend "Down 5.7 lb", weekly summary card | Chart with ≥6 points, avg calories, consistency days | Zero/empty chart | No | Outcome without promising results |
| 7 | **Build Habits. Earn Achievements.** | Streaks, protein, hydration, movement | Achievements screen with ~8 unlocked + confetti celebration of "22‑day streak" | Unlock count, mix of locked/unlocked | Locked‑only grid | No | Retention story |
| 8 | **Make Nom Yours** | Shapes, skins, hats and backgrounds | Customize screen, Nom in a hat + sunrise background, cosmetics grid | Preview updates, a couple of Premium‑badged items visible | Paywall modal, prices | Yes (badge only) | Ends on delight + hints at Premium |

Production notes
- Device frame + headline band composition as in `backend/static/store-screenshots/` (generated mockups from the web preview; those are **drafts only** — replace with TestFlight captures).
- Keep text ≤ 2 lines, ≥ 44 pt headline, cream/peach gradient background (`#FFF6F0 → #FFE2D6`), brand mark "NomNom".
- Also export 6.5" (1284×2778) and, if targeting iPad later, 12.9" frames. App Store accepts up to 10 images; 8 is the plan.
- Privacy: showcase account only; crop any email in the Profile header if a Profile shot is ever added.
