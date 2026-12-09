# NomNom — Age Rating questionnaire worksheet (App Store Connect, 2025+ questionnaire)

Answers are based strictly on the shipping code (verified Sep 30 2026). Do **not** pre‑select a rating; App Store Connect computes it from these answers.

| Question | Answer | Evidence |
|---|---|---|
| Violence (cartoon/fantasy, realistic, prolonged, graphic) | **None** | No violent content; Nom is a cartoon food buddy |
| Sexual content or nudity | **None** | |
| Profanity or crude humor | **None** in app copy; user text (meal descriptions, posts) is private/friends‑only, see UGC | |
| Alcohol, tobacco, or drug use or references | **None / infrequent‑mild at most** — users may log alcoholic drinks as food items (user‑entered, no promotion). Suggest **"None"**; if reviewer disagrees, "Infrequent/Mild" | Food database may return beer/wine entries |
| Horror/fear themes | None | |
| Mature/suggestive themes | None | |
| Simulated gambling | **No** | |
| Contests | **No** | Achievements are personal, no prizes |
| Unrestricted web access | **No** | Only fixed links (support, legal, subscription management) via the system browser |
| **Medical / Treatment information** | **No** — NomNom provides wellness tracking and general nutrition estimates; it does not diagnose, treat or recommend treatment. Terms §1/§8 and the description say "not a medical device / no medical advice" | `legal_docs.py` |
| **Health or Wellness topics** | **Yes** — calorie/macro tracking, weight, exercise, mood check‑ins | core features |
| **User‑generated content** | **Yes** — meal descriptions, saved‑meal names, Nom name, friends‑feed posts and reactions, usernames. Mitigations Apple asks about: content is private or friends‑only (no public feed); users can **block** (`/api/social/block`), remove friends, and report via support@nomappsllc.com; accounts can be deleted; Terms §6 prohibit abusive content. There is **no free‑text public posting** — feed posts are system‑generated milestone cards (streak/achievement) with reactions; no chat/DM. | `routes_social.py` |
| **Social media / sharing features** | **Yes (limited)** — friend requests by username search / invite code, milestone feed, "high five" reactions. No messaging, no photo sharing, no public profiles beyond name/username/Nom | |
| Messaging / chat | **No** | no DM/chat endpoints |
| Advertising | **No** ads | no ad SDK |
| In‑app purchases | **Yes** (auto‑renewable subscription) | RevenueCat |
| Loot boxes / random items | **No** | cosmetics are fixed unlocks |
| Age assurance / verification | **No age verification mechanism** beyond self‑attestation ("I am 18 or older" at signup) and an age field (≥18 enforced server‑side since Sep 30 2026) | `signup.tsx`, `routes_auth.ProfileIn` |
| Parental controls | **No** (adult‑only service) | |

## Two different "ages"
- **Apple content age rating** — what the questionnaire computes (likely 12+ or 13+ class because of Health/Wellness + UGC with mitigations). Accept whatever ASC calculates; do not understate.
- **NomNom contractual minimum age — 18+** (Terms §2; signup attestation; server rejects age < 18). This is stricter than the content rating and is a policy of Nom Apps LLC, not Apple. Keep the two consistent in copy: description says "Intended for adults 18 and over."

Attorney‑review note: if you ever want to lower the minimum age to 13–17, the Privacy Policy, COPPA/age‑gating and Health‑data handling must be re‑reviewed first.
