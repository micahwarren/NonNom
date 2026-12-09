# NomWidget removal — verified source change

## Authorized scope
The owner explicitly requested and confirmed removal of NomWidget, `@bacons/apple-targets`, its app.json plugin, the `targets/` directory, App Group entitlement, all widget synchronization/imports and obsolete widget-only tests. Preserve `com.nomappsllc.nomnom`, notifications, subscriptions and non-widget functionality.

## Changes
- Removed `@bacons/apple-targets` with Yarn. `package.json` is exactly the previous manifest minus that single dependency; no other dependency, script or `main` change. The lockfile pruned45 obsolete resolution entries with **no retained package version changes**.
- Removed the Apple-targets plugin and its widget-only Team-ID placeholder from `frontend/app.json`.
- Removed `ios.entitlements.com.apple.security.application-groups`. All other app.json configuration, including bundle ID, Android package/version, app version, notification plugin and permissions, matches the pre-change file.
- Deleted `frontend/targets/nom-widget/NomWidget.swift`, `expo-target.config.js`, and the now-empty `frontend/targets/` directory.
- Deleted `frontend/src/widget-sync.tsx`, `widget-state.ts` and `scripts/test-widget-state.ts`.
- Home: only the WidgetSync import and offscreen render were removed. Its remaining source is identical to the baseline.
- Auth context: only the clearWidgetState import and call were removed. The remaining auth source is identical to the baseline, preserving entitlement synchronization, push unregistering, token clearing, reminder/push-state cleanup, account-state reset and RevenueCat identity handling.
- Removed obsolete widget wording from the nickname helper and Privacy Policy; no legal API shape or backend business logic changed.
- Updated active Apple/TestFlight/review/metadata documentation so it no longer directs the owner to provision the removed extension/App Group.
- Added seven source-level removal/preservation tests in `frontend/scripts/test-native-release-config.ts`.

## Verification
- `tsc --noEmit`: **PASS**.
- Node tests: **24/24 PASS** (7 new removal/config guards, 6 Nom-motion, 7 reminders, 4 achievement celebrations).
- Resolved Expo public configuration and introspection: bundle ID **com.nomappsllc.nomnom**; no Apple-targets plugin, no App Group entitlement, no extension configuration. Introspected main-app iOS entitlement **aps-environment remains present**.
- No `targets/`, `ios/` or `android/` source folder exists, so no stale generated native widget project remains locally.
- Dependency installation confirms the Apple-targets package is absent. No active widget bridge imports/calls remain in app/src.
- Independent report `/app/test_reports/iteration_26.json`: no new product issues; source checks and isolated browser flow passed.
- Browser: actual Home and Profile render, nickname text no longer references widgets, logout reaches the auth gate, the stored token clears, and push-unregister is attempted once. **MOCKED browser-only fixture responses** were installed before navigation; no real account writes, external RevenueCat requests, purchases or entitlement grants.
- Served `/api/legal/privacy`: HTTP200; removed widget-sharing statements are absent. This read-only request required no account.
- Baseline comparison: exactly6 expected existing runtime files modified and5 widget files deleted; no unexpected runtime drift. Yarn lockfile separately checked. Test-agent edits were limited to its test report/artifacts.
- Lint: auth context, new config tests and legal Python pass. Existing unrelated JSX-apostrophe/hook-dependency warnings in other existing lines were not changed; no build failure or widget-removal regression was found.

## Compatibility and limits
- The legacy `NomState.widgetState` field in the shared backend/frontend state contract is retained for API compatibility. It does not create an extension, import a widget bridge, or write shared storage. The backend Nom engine and schema remain untouched.
- Generic unrelated libraries were not removed or upgraded.
- Existing Apple portal identifiers, certificates, provisioning profiles, APNs keys, Android signing credentials, EAS project and managed build records were not changed.
- No native iOS build, signing refresh, publication or build retry was performed. A fresh build must use this source to confirm the extension is absent in the signed binary. Removal eliminates widget-specific source/provisioning requirements but does **not** prove that the previously reported main-app provisioning mismatch is resolved.
- Earlier Android107/104 preparation artifacts and source fingerprints predate this authorized widget removal and must not be represented as tests of the new source.