# Actual result of the 2026-10-05 04:37–04:39 attempt

## Verified status

- Managed source version: `82eb0fac-8011-45d2-984b-75670b904a89`.
- EAS project: `adae65a8-fc6a-4927-bcf8-eb068c07255a` (same as the prior attempt).
- EAS build: `4f790165-7df3-41cd-b684-89960988a0ed`.
- Submission log reports remote versionCode **106 → 107**.
- CodeBuild: **BUILD SUCCEEDED** at `2026-10-05 04:39:03.344412 UTC`; POST_BUILD and UPLOAD_ARTIFACTS also succeeded.
- Because submission used `--no-wait`, that log alone proves acceptance, not native compilation. The agent separately opened the exact public EAS result page. It reports **Status: Succeeded**, **APK**, **Android internal distribution build**.
- Public evidence: https://expo.dev/accounts/emergent-em-user-88329d1f-5e44-4421-85e8-9e5450d806e8/projects/health-buddy-223/builds/4f790165-7df3-41cd-b684-89960988a0ed
- The APK binary itself has not been downloaded/decoded in this investigation. Version107 is verified from the submission log, not a fresh manifest extraction. No production AAB from this attempt exists in the supplied evidence.

## The filtered “errors” are not executed fatal failures

| Entry | Actual executed evidence | Classification |
|---|---|---|
| `No local keystore found...` | `keystore.p12` downloaded successfully at04:38:22; credentials generated; EAS used local Android credentials; native build succeeded | Error string inside an untriggered shell condition, not missing credentials |
| `eas project:init failed` | CLI says project already linked to the existing project ID | Error string inside a shell failure branch, not an init failure |
| `git rev-parse --show-toplevel` exit128 | `EAS_NO_VCS=1`; falls back to current working directory and continues | Nonfatal warning in the exported build workspace; local repo remains intact |
| Webhook error-handler strings | Actual output says `Webhook already registered` | Registration failure branch did not run |
| npm/Node deprecation and peer warnings | Yarn completed in25.68seconds; native EAS build ultimately succeeded | Nonfatal in this attempt |
| Earlier HTTP503 | Does not appear in this newer complete run; a real EAS build ID was returned | Prior attempt’s submission failure, not the current result |

Do not generate replacement signing credentials, initialize a new Expo project, add fake Git history, or change MongoDB/Docker/supervisor to address these filtered lines.

## Actual remaining mismatch: APK was requested

The managed wrapper sets:

```
EAS_PROFILE="${_ANDROID_BUILD_TYPE:-apk}"
```

The footer explicitly confirms **Build type: apk**. That selects the generated `apk` profile (`distribution: internal`, `android.buildType: apk`). This is why the output is an APK.

The same wrapper already generates the correct alternative:

```json
{
  "app-bundle": {
    "autoIncrement": true,
    "android": {
      "buildType": "app-bundle",
      "credentialsSource": "local"
    }
  }
}
```

For the single intended Google Play build, the **managed build request** must set `_ANDROID_BUILD_TYPE=app-bundle`, yielding `EAS_PROFILE=app-bundle`. Preserve the existing Expo project and production signing credentials. A local eas.json edit would not fix this selection: the platform recreates that file after installing dependencies. No app feature/code repair is indicated.

## Read-only/local preflight rerun

- Current source app.json: NomNom, versionName1.0.1, Android package `com.nomappsllc.nomnom`, local versionCode104.
- No local dynamic app.config.js/ts, eas.json or extra.eas.projectId. The supplied successful wrapper injects the project ID and generates eas.json; their absence locally is not a broken cloud project.
- All **110** frozen source hashes match; zero application/config drift since the prepared candidate.
- `git rev-parse --show-toplevel` works in the local source repo (`/app`). No Git metadata was added to the exported CodeBuild workspace.
- `tsc --noEmit`: **PASS**.
- Existing frontend source/unit contracts: **24/24 PASS**, zero failures/skips (widgets7, reminders7, Nom motion6, achievement celebrations4). This is not full Android-device, backend/security or Play-billing regression.
- No keystore/credential files are committed to source, as expected. Existing managed credentials were neither generated nor replaced.

## Version and action limits

Remote versioning remains authoritative. The log now establishes that remote versions have reached107; do not promise104 or reset the remote counter blindly. The next auto-incremented job may be108 or higher if other attempts occurred; verify the resulting AAB.

The agent cannot trigger managed publishing/build controls; local EAS commands are explicitly blocked, and that restriction was not bypassed. **No retry was launched by this agent.** Do not launch another APK. Once the managed request is confirmed as app-bundle, the owner/operator can submit the one authorized AAB attempt.

Result: successful internal APK build, not the requested Play-ready AAB. The earlier503 is not an active error in this run. Exact AAB manifest/AD_ID and full disposable-account/device/Play verification remain pending.