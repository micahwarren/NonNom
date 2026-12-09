# NomNom Android release candidate 104

## Authorized scope
- Latest intended application functionality; no new features or redesigns.
- Build metadata: retain production display version 1.0.1 and Android package `com.nomappsllc.nomnom`; versionCode 104.
- No Advertising ID permission, dependency or configuration changes.
- User authorized dedicated disposable QA-account writes only. Existing accounts must not be modified. No real purchases, promotional entitlement grants, or existing subscription changes.
- Publish/build actions require the owner to operate the platform buttons. No claim is made that code has been published or build 104 generated until the artifact is available and verified.

## Evidence levels
1. Source regression before publication: validate the frozen code candidate and isolated unit/API tests. This is NOT a test of an Android binary.
2. Release artifact after upload: SHA-256, package, versionName/versionCode, final merged permission list, packaged dependencies/SDKs and embedded release configuration.
3. Post-publication backend: validate the backend actually referenced by that artifact, only with authorized disposable accounts. Record all untested or skipped cases.
4. Android device / Play billing: manual checklist where native execution or store interaction cannot be performed here. Never substitute browser success for a native-device pass.

## Current state
- Metadata prepared; publication and exact build-104 AAB remain pending.
- The provided prior artifact is versionCode 103. Its lack of AD_ID permission is prior-artifact evidence only, not proof for build 104.
- Final GO/NO-GO recommendation is pending artifact and regression evidence. Missing evidence is recorded separately from confirmed application defects.

## Preparation verification
- Expo resolved public config: versionName **1.0.1**, versionCode **104**, package **com.nomappsllc.nomnom**. No explicitly requested AD_ID permission. This does not replace inspecting the final merged AAB manifest.
- TypeScript `tsc --noEmit`: PASS.
- Existing frontend source/unit contracts: **24/24 PASS** (7 widget-state, 7 reminder, 6 Nom-motion, 4 achievement-celebration tests). These are source-level tests, not native device test results.
- `source-fingerprint.json` records 110 current runtime/config/asset source hashes. The only intended application/config edit is the version metadata in `frontend/app.json`. Dependencies, permissions, RevenueCat, navigation and features unchanged.
- Initial static publication checker reported a missing Expo `--tunnel` flag. Independent read-only RCA confirmed this was a **false positive**: existing platform ingress and EXPO_PACKAGER_PROXY_URL serve the app with HTTP200 and `/status` reports `packager-status:running`. Supervisor was intentionally NOT changed.
- No disposable QA accounts have been created yet. Full write-flow regression is reserved for the artifact/backend actually associated with build104, per the requested sequence. Existing shared QA/Premium accounts must not be used for mutation tests.
- The generic checker repeated the tunnel warning and additionally requested committing `.env` secrets and adding an unused `CORS_ORIGINS` setting. These recommendations were **not applied**. Actual read-only OPTIONS preflight returns HTTP200 with the expected allowed origin/headers/methods; runtime CORS is already configured in `server.py` and no backend module reads `CORS_ORIGINS`. Secret files remain excluded from Git. These are not confirmed release-blocking defects. The generic checker did not return a corrected pass; do not misstate it as passed.
- Rechecked all110 frozen file hashes after preparation: zero drift. Public `/api/` returns200 with NomNom/statusok; Metro `/status` returns200/running. This is preparation evidence, not final Android approval.

## Owner action required
The agent has no publish/mobile-build execution control in this session. After preparation is confirmed, use the platform's existing Republish / Android production build controls and return the generated AAB. Verify the build settings show code104. Uploading the result enables exact-binary SHA/version/merged-manifest inspection and appropriately scoped post-publication regression.

## Actual managed attempt failed at EAS submission

**Update:** this section describes the earlier04:15attempt only. The newer04:37–04:39attempt and native EAS build succeeded as **APK107**, according to the submission log and separately accessed EAS result page. See `BUILD_107_RESULT.md`. The remaining confirmed mismatch is the selectedAPKprofile instead ofapp-bundle. No native compile, project-link, keystore or webhook failure is evidenced in the newer run.

See `BUILD_FAILURE_DIAGNOSIS.md`. The supplied attempt uploaded successfully, then EAS returned HTTP503. It also selected **APK**, not the requested **AAB**. The logs prove the pipeline uses remote auto-increment and already reported103→104; local app.json104 does not force native104. Earlier generic support guidance suggesting local control was incorrect for this actual pipeline. Verify managed history/counter before retry; the next auto-increment may be105. No app-code/dependency/Docker/permission changes were justified or made. No final104AAB has been verified.

## Planned coverage
Login/signup, onboarding, manual food CRUD, real AI Scan/Describe estimates and confirmation, barcode lookup/manual-entry flow, calories/macros consistency, water, weight, exercise (including celebration/modal regression), Feed Me free refresh/paid picks behavior, achievements/customization gating, account deletion/token invalidation/data isolation, Premium verification and grace using isolated deterministic tests, logout/login persistence, input validation and relevant ownership/security regressions.

Existing test modules with hardcoded shared QA/Premium accounts MUST NOT be run against those accounts. Unit/mocked entitlement tests do not establish a real Google Play purchase/restore pass.