"""Terms of Service and Privacy Policy for NomNom (Nom Apps LLC), served via /api/legal/*.

Bump the version date when text changes materially; users holding an older version are re-prompted to accept.
Version history: Terms 2026-06-01 → 2026-10-01 (removed the under-age-of-majority parental-consent exception so
eligibility is strictly 18+; removed drafting notes). Privacy 2026-06-01 → 2026-09-30 (§6 storage-location precision)
→ 2026-11-01 (§5 RevenueCat now disclosed as receiving your email address and standard SDK device data, not only an
anonymous identifier, to match current app behaviour).
"""

TERMS_VERSION = "2026-10-01"
PRIVACY_VERSION = "2026-11-01"

_MIN_AGE = "18"

TERMS = {
    "title": "Terms of Service", "version": TERMS_VERSION, "effective": "October 1, 2026",
    "intro": "These Terms of Service (\"Terms\") govern your use of the NomNom mobile application and related services (the \"Service\") provided by Nom Apps LLC (\"we\", \"us\"). Please read them carefully.",
    "sections": [
        {"h": "1. Acceptance of these Terms", "p": [
            "By creating an account, tapping \"I agree\", or using the Service you agree to be bound by these Terms and our Privacy Policy. If you do not agree, do not use the Service.",
            "We record the version and date of the Terms you accepted. If we make material changes we will show you the updated Terms in the app and, where required, ask you to accept them again before continuing."]},
        {"h": "2. Eligibility and age", "p": [
            f"You must be at least {_MIN_AGE} years old and legally able to enter into a contract to use the Service. NomNom tracks calories, body weight and related wellness information and is not designed for children. If you are under {_MIN_AGE}, do not create an account or use the Service."]},
        {"h": "3. Your account", "p": [
            "You need an account (email address and password) to use NomNom. You are responsible for keeping your password confidential and for all activity under your account. Tell us at support@nomappsllc.com immediately if you believe your account has been compromised.",
            "You may set a display name, a public username and a custom name for your Nom character. Usernames may be seen by other users through the friends features; do not use names that impersonate others or are offensive."]},
        {"h": "4. What NomNom does", "p": [
            "NomNom is a nutrition and wellness companion. It lets you log food (by search, barcode, photo, typed description or saved meals), water, exercise, body weight and an optional daily feeling check-in; it calculates estimated calorie and macronutrient targets; it suggests meals; it shows progress charts; it lets you connect with friends; and it animates a character (\"Nom\") that reacts to your entries.",
            "Nom's reactions, levels, streaks, achievements and cosmetics are entertainment and motivation features only. They are not assessments of your body, health or worth."]},
        {"h": "5. Not medical advice", "p": [
            "NomNom provides general nutrition and wellness information for educational and informational purposes only. Nothing in the Service is medical, dietetic, psychological or other professional advice, diagnosis or treatment, and no doctor–patient or similar relationship is created.",
            "Calorie, macronutrient, hydration and target values are estimates produced from published population formulas (for example Mifflin-St Jeor) and food databases. They may be wrong for you. Always consult a qualified healthcare professional before changing your diet or exercise, especially if you are pregnant, breastfeeding, have a history of disordered eating, or have any medical condition.",
            "Daily feeling check-ins (for example \"tired\" or \"sick\") only change how Nom looks and what encouragement you see. NomNom never diagnoses conditions, and you should seek medical care for any health concern. If you are struggling with food or body image, please contact a healthcare provider or a local support line."]},
        {"h": "6. Estimated nutrition information and AI features", "p": [
            "Nutrition values come from third-party databases (USDA FoodData Central and Open Food Facts), from manufacturers via barcodes, from your own manual entries, and from artificial-intelligence estimates when you scan a photo, describe a meal in words, or ask \"What should I eat?\". AI output is clearly labelled as an estimate. AI can misidentify foods, portions and ingredients; you must review and correct results before relying on them.",
            "Meal suggestions consider the dietary preferences and allergies you entered, but they are generated automatically and may still contain ingredients you should avoid. You are solely responsible for checking ingredients and allergens. Free accounts have daily limits on AI features; limits are shown in the app and may change."]},
        {"h": "7. No guarantee of results", "p": [
            "We do not promise any particular health, fitness, weight-loss, weight-gain or performance outcome. Results depend on many factors outside the Service. You use NomNom at your own risk."]},
        {"h": "8. Information you provide", "p": [
            "You are responsible for the accuracy of what you enter, including body measurements, goals, allergies, food entries and feeling check-ins. Only enter information about yourself, or about another person if you have their permission. Do not upload photos that contain other people's faces or sensitive documents."]},
        {"h": "9. Location", "p": [
            "NomNom currently does not request or use your device location. If we add location-based features in the future (for example nearby restaurants), they will be optional, will ask for your permission first, and these Terms and the Privacy Policy will be updated before launch."]},
        {"h": "10. Subscriptions, billing and renewal", "p": [
            "NomNom Premium is an optional auto-renewing subscription (monthly or annual) purchased through the Apple App Store or Google Play. Prices are shown in the app before purchase and may vary by region. Payment is charged to your store account at confirmation of purchase.",
            "Subscriptions renew automatically at the end of each period unless you cancel at least 24 hours before the period ends. You can manage or cancel in your App Store or Google Play subscription settings; deleting the app or your NomNom account does not cancel a store subscription.",
            "If a free trial or introductory price is offered, it is described at the point of purchase; any unused portion of a free trial is forfeited when you purchase a subscription. Subscription entitlements are managed with RevenueCat and are tied to your NomNom account; use \"Restore purchases\" to recover an active subscription on a new device."]},
        {"h": "11. Refunds", "p": [
            "Purchases are processed by Apple or Google under their terms. Refund requests must be made through the store where you purchased (Apple: reportaproblem.apple.com; Google: Play Store order history). We do not control store refund decisions. Where local consumer law gives you additional refund rights, those rights apply."]},
        {"h": "12. Intellectual property", "p": [
            "The Service, including the Nom character, its outfits, artwork, animations, name, text, software and design, is owned by Nom Apps LLC or its licensors and is protected by copyright, trademark and other laws. We grant you a limited, personal, non-transferable, revocable licence to use the app on devices you own or control, for your own non-commercial use.",
            "Food database content is provided under the terms of its respective sources (USDA FoodData Central is public domain; Open Food Facts data is available under the Open Database License)."]},
        {"h": "13. Your content", "p": [
            "You keep ownership of the photos, text and other content you submit. You grant us a worldwide, non-exclusive, royalty-free licence to store, process, display and transmit that content solely to operate and improve the Service for you (for example sending a meal photo to an AI provider to estimate nutrition, or showing your achievement post to your friends according to your privacy settings).",
            "You confirm you have the rights to anything you upload and that it does not violate the law or anyone else's rights."]},
        {"h": "14. Acceptable use", "p": [
            "You agree not to: use the Service for anything unlawful; harass, bully or shame other users (including comments about their body or eating); upload sexual, violent, hateful or otherwise objectionable content; impersonate anyone; attempt to access other users' data; reverse engineer, scrape, overload or interfere with the Service; use automated tools to create accounts or send requests; circumvent free-tier limits or subscription checks; or use the Service to promote disordered eating.",
            "Friends features let you send requests, react to posts (\"high five\") and block users. Block anyone who makes you uncomfortable and report abuse to support@nomappsllc.com."]},
        {"h": "15. Third-party services", "p": [
            "The Service relies on third parties, including: Emergent (application hosting, database hosting and the gateway through which AI requests are sent), OpenAI models (food photo recognition, meal descriptions, meal suggestions and interpretation of free-text feeling check-ins), USDA FoodData Central and Open Food Facts (food data), RevenueCat together with the Apple App Store and Google Play (subscriptions and payments), Apple and Google push-notification services and Emergent's push relay (notifications), and Emergent Object Storage (private storage of meal photos). Their availability and accuracy are outside our control, and their own terms may apply to you."]},
        {"h": "16. Disclaimers", "p": [
            "THE SERVICE IS PROVIDED \"AS IS\" AND \"AS AVAILABLE\" WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, ACCURACY AND NON-INFRINGEMENT. WE DO NOT WARRANT THAT NUTRITION ESTIMATES, AI OUTPUT, TARGETS OR SUGGESTIONS ARE ACCURATE, COMPLETE OR SUITABLE FOR YOU, OR THAT THE SERVICE WILL BE UNINTERRUPTED OR ERROR-FREE. Some jurisdictions do not allow these exclusions, so they may not apply to you."]},
        {"h": "17. Limitation of liability", "p": [
            "TO THE FULLEST EXTENT PERMITTED BY LAW, Nom Apps LLC AND ITS OFFICERS, EMPLOYEES AND SUPPLIERS WILL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL OR PUNITIVE DAMAGES, OR FOR ANY LOSS OF DATA, HEALTH OUTCOME, PROFITS OR GOODWILL, ARISING FROM YOUR USE OF THE SERVICE. OUR TOTAL LIABILITY FOR ALL CLAIMS RELATING TO THE SERVICE IS LIMITED TO THE GREATER OF THE AMOUNT YOU PAID US IN THE 12 MONTHS BEFORE THE CLAIM OR USD 50. Nothing in these Terms limits liability that cannot be limited by law, including for death or personal injury caused by negligence, fraud, or consumer rights that cannot be waived."]},
        {"h": "18. Suspension and termination", "p": [
            "You can stop using NomNom at any time and delete your account from You → Account → Delete account. We may suspend or terminate your account if you breach these Terms, create risk or legal exposure for us or other users, or if we discontinue the Service. On termination your licence ends; sections that by their nature should survive (including intellectual property, disclaimers and limitation of liability) survive."]},
        {"h": "19. Changes to the Service and to these Terms", "p": [
            "We may add, change or remove features, limits and prices. We may update these Terms; the current version and effective date are always shown in the app. Material changes will be presented for acceptance in the app. Continuing to use the Service after non-material changes means you accept them."]},
        {"h": "20. Governing law and disputes", "p": [
            "These Terms are governed by the laws of the State of Wisconsin, United States, without regard to conflict-of-law rules, and disputes will be brought in the courts of the State of Wisconsin, United States, unless mandatory consumer-protection law where you live provides otherwise."]},
        {"h": "21. App store terms", "p": [
            "If you downloaded NomNom from the Apple App Store, Apple's Licensed Application End User License Agreement also applies and Apple is a third-party beneficiary of these Terms with the right to enforce them against you; Apple has no obligation to provide maintenance or support. If you downloaded from Google Play, the Google Play Terms of Service also apply."]},
        {"h": "22. Contact", "p": [
            "Nom Apps LLC, a Wisconsin limited liability company, 222 West Mission Rd, Green Bay, Wisconsin 54301, United States. Questions about these Terms: support@nomappsllc.com."]},
    ],
}

PRIVACY = {
    "title": "Privacy Policy", "version": PRIVACY_VERSION, "effective": "November 1, 2026",
    "intro": "This Privacy Policy explains what NomNom, operated by Nom Apps LLC, collects, why, where it goes and the choices you have. It was written from an audit of the app's implementation.",
    "sections": [
        {"h": "1. Information you give us", "p": [
            "Account: email address, password (stored only as a salted Argon2 hash — we cannot read it), display name, username, custom Nom name, optional invite code, and the version/date of the Terms and Privacy Policy you accepted.",
            "Profile and goals: goal (lose, maintain, gain, improve), age, sex (optional), height, current weight, starting weight, goal weight, weekly pace, activity level, dietary preference, allergies, and preferred units. From these we calculate calorie, protein, carbohydrate, fat, fiber and water targets, which you can edit.",
            "Nutrition logs: foods you log (name, brand, serving, quantity, meal, nutrients, source, barcode), water entries, exercise entries (activity, duration, estimated calories burned), body-weight entries, and saved meals.",
            "Meal photos: if you use photo scanning, the photo is sent for AI analysis and stored privately in your account so it can be shown next to that log entry.",
            "Feeling check-ins: the standardized feeling states you pick (for example \"tired\", \"sick\", \"happy\") and, if you type one, your short free-text note. These are stored per day so Nom can react and so your history can show patterns. We do not use them to diagnose anything.",
            "Nom customization: the shape, color, outfit and accessories you equip; achievements and levels.",
            "Social: friend requests, friendships, blocks, reactions, invite codes and the automatic achievement posts shared with friends according to your privacy toggles. Your weight, calorie totals, food entries, photos and feeling check-ins are never shared with friends.",
            "Support messages you send to us."]},
        {"h": "1a. Third-party sign-in (Sign in with Apple)", "p": [
            "You may create or access your account with Sign in with Apple instead of a password. When you do, Apple sends NomNom a signed identity token containing a unique, app-specific Apple user identifier, the email address you chose to share (your real address or, if you select Hide My Email, an Apple private-relay address that forwards to you), and whether Apple has verified that email. On the very first authorization only, your device also passes the name you chose to share.",
            "We store the Apple user identifier (to recognize you next time), the shared email address as your account email, and the shared name as your display name. If the Apple-verified email matches an existing NomNom account, Apple sign-in is linked to that account rather than creating a second one, so your history, Premium entitlement and Nom are preserved. We do not receive or store your Apple ID password, payment details, contacts or any other Apple account data. To meet Apple's requirements, we also store an Apple-issued refresh token that is used for exactly one purpose: revoking NomNom's access to your Apple ID when you delete your account. The identity token itself is verified and then discarded. Accounts created with Apple have no password; you can still delete the account, export your data and manage all settings in the same way as a password account."]},
        {"h": "2. Information collected automatically", "p": [
            "Device and app data: your device's time-zone offset (so \"today\" is calculated correctly), platform (iOS/Android/web), app version, and a device push-notification token if you enable notifications.",
            "Usage analytics: first-party event names (for example \"food_logged\", \"water_logged\", \"paywall_viewed\") with limited properties, stored in our own database. We deliberately strip body weight and calorie values from analytics events and we do not use third-party advertising or analytics SDKs.",
            "AI usage counts: how many AI scans, descriptions and suggestions you used each day, to enforce free-tier limits.",
            "Server logs: standard request logs (timestamps, endpoints, status codes, errors) kept for security and debugging. We avoid writing food, weight or feeling content into logs.",
            "Cookies: the mobile app does not use cookies. The web preview stores your session token and appearance preference in local device storage only."]},
        {"h": "3. Location", "p": [
            "NomNom does not request device location and does not store coordinates. Camera and photo-library access are optional and requested only when you choose photo scanning; we do not read photo location metadata. If a location feature is ever added, it will be opt-in and this Policy will be updated first."]},
        {"h": "4. How we use information", "p": [
            "To run the Service: authenticate you, calculate targets, show your logs, charts, streaks, Nom reactions and weekly reports.",
            "To provide AI features you request: identify foods in a photo, parse typed meals, suggest meals that fit your remaining targets and stated diet/allergies, and map a free-text feeling note to standard states when keyword matching fails.",
            "To operate subscriptions: confirm your Premium entitlement and unlock premium features.",
            "To send notifications you opted into: meal, water and streak reminders (scheduled on your device) and push notifications about friend activity and achievements (sent through our push provider).",
            "To keep the Service safe: prevent abuse, enforce limits, debug errors, and respond to support requests.",
            "To improve NomNom using aggregated, de-identified usage statistics. We do not sell personal information and we do not use it for targeted advertising."]},
        {"h": "5. Who receives your information", "p": [
            "Emergent — hosts the NomNom backend, provides our database (MongoDB Atlas) and private file storage (Tigris, an S3-compatible object-storage service used for meal photos), and operates the gateway through which AI requests and push notifications are relayed. Emergent has told us it does not sell personal information.",
            "OpenAI (via the Emergent gateway) — receives meal photos, typed meal descriptions, your remaining nutrition targets, dietary preferences, allergies, today's food names and free-text feeling notes only when you use those features. We do not send your name, email or identifiers. Provider terms govern their retention; we do not permit use of your data to train their models where the gateway allows us to opt out.",
            "USDA FoodData Central and Open Food Facts — receive only the search text or barcode you look up, not your identity.",
            "RevenueCat, Apple App Store and Google Play — process subscription purchases. RevenueCat receives an app user ID equal to your NomNom account ID, the email address on your account (so our support team can look up your subscription), purchase receipts, and standard SDK device data (a device identifier where your platform permits it, OS, app version and locale); Apple/Google hold your payment details, which we never see.",
            "Apple Push Notification service, Firebase Cloud Messaging and Emergent's push relay (SuprSend) — receive your device token and the notification text in order to deliver notifications you enabled.",
            "SendGrid (Twilio) — sends our password-reset emails and receives your email address and the one-time code for that purpose only; SendGrid keeps delivery logs under its own retention policy.",
            "Other users — only your username, display name, Nom appearance and, subject to your privacy toggles, streak, achievements and goal-completion posts.",
            "Authorities or others when required by law, to protect rights and safety, or as part of a merger or acquisition (you would be notified)."]},
        {"h": "6. Where information is stored", "p": [
            "Your NomNom data (account, profile, logs, feeling check-ins and meal photos) may be processed and stored on infrastructure operated for us by Emergent in the United States and India. Emergent manages where each production deployment is placed; we do not choose a specific data-center location, the exact location can differ between deployments, and Emergent does not publish the region of its database or file-storage services. If you live outside the United States or India, using NomNom means your information will be transferred to and stored in those countries.",
            "The service providers listed above may process information in additional countries in accordance with their own terms, privacy policies, and applicable data-protection requirements. If you are in the EU or UK, the legal bases we rely on are performance of our contract with you (running the Service), your consent (camera/photos, notifications, optional feeling check-ins and free text) and our legitimate interests (security, abuse prevention, aggregated analytics). You may withdraw consent at any time in the app."]},
        {"h": "7. How long we keep information", "p": [
            "Your account data, logs, photos and check-ins are kept while your account is active so your history remains available. Search and barcode results are cached without your identity for 7–30 days. Server logs are kept for up to 90 days. When you delete your account (section 9), personal data is deleted promptly, typically within 30 days from backups. We may keep de-identified aggregates and records we must retain for tax, legal or fraud-prevention purposes (for example subscription transaction records held by the stores and RevenueCat)."]},
        {"h": "8. Security", "p": [
            "All traffic between the app and our servers is encrypted in transit (TLS/HTTPS), and Emergent states that stored data is encrypted at rest using AES-256. Passwords are hashed with Argon2. API access requires a signed session token and every request is scoped to your own account. Meal photos are private and served only with your session. No system is perfectly secure; contact support@nomappsllc.com if you suspect a problem."]},
        {"h": "9. Your choices and rights", "p": [
            "Access and correct: everything you entered can be viewed and edited in the app (You → Personal information, My Goal, Daily Targets; Log; Progress). Request a machine-readable export at support@nomappsllc.com.",
            "Delete: You → Account → Delete account permanently deletes your account (including accounts created with Sign in with Apple — we also revoke NomNom's Apple sign-in grant and delete the matching subscription customer record at RevenueCat), profile, goal history, food/water/exercise/weight logs, meal photos (the stored image content is erased immediately), feeling check-ins, saved meals, AI usage records, analytics events, reminder records, friendships, blocks, posts, reactions and invite records. Referral records that link a friend to your invite are anonymized. Your account ID (and, for RevenueCat, your email address) may persist in RevenueCat's and the push relay's own records until they expire under those providers' retention policies, and previously sent emails remain in SendGrid's delivery logs. Active store subscriptions must be cancelled in the App Store or Google Play separately.",
            "Notifications: manage toggles in You → Notifications and in your device settings. Camera/photos: manage in device settings. Feeling check-ins and free text are optional and can be cleared for the day.",
            "Depending on where you live you may also have rights to object, restrict processing, port your data, or complain to a supervisory authority. Contact support@nomappsllc.com; we respond within 30 days. We do not discriminate against you for exercising your rights."]},
        {"h": "10. Sensitive information", "p": [
            "Weight, food intake, exercise, feeling check-ins and information such as \"sick\" may be considered health-related in some jurisdictions. We collect them only because you enter them to use the Service, use them solely to provide the features described here, never sell them, and never share them with friends, advertisers or data brokers."]},
        {"h": "11. Children", "p": [
            f"NomNom is not directed to children under {_MIN_AGE}. We do not knowingly collect personal information from children below that age; if you believe a child has provided data, contact support@nomappsllc.com and we will delete it."]},
        {"h": "12. Changes to this Policy", "p": [
            "We will post the new version and effective date in the app. For material changes we will show you the updated Policy in the app before you continue, and where required ask for your consent again."]},
        {"h": "13. Contact", "p": [
            "Nom Apps LLC, a Wisconsin limited liability company, 222 West Mission Rd, Green Bay, Wisconsin 54301, United States. Privacy questions and requests: support@nomappsllc.com."]},
    ],
}

LEGAL_DOCS = {"terms": TERMS, "privacy": PRIVACY}


def acceptance_status(user: dict) -> dict:
    acc = user.get("legal_acceptance") or {}
    return {
        "terms_version": acc.get("terms_version"), "privacy_version": acc.get("privacy_version"),
        "accepted_at": acc["accepted_at"].isoformat() if hasattr(acc.get("accepted_at"), "isoformat") else acc.get("accepted_at"),
        "current_terms_version": TERMS_VERSION, "current_privacy_version": PRIVACY_VERSION,
        "update_required": acc.get("terms_version") != TERMS_VERSION or acc.get("privacy_version") != PRIVACY_VERSION,
    }
