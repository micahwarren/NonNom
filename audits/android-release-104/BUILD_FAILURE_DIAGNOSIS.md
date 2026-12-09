# Android attempt 2026-10-05 04:15 UTC — evidence-based diagnosis

> **Historical failed attempt. Superseded by the successful 04:37–04:39 submission and EAS APK build `4f790165-7df3-41cd-b684-89960988a0ed`.** See `BUILD_107_RESULT.md`. The later run reports remote version107 and still selects APK; it does NOT repeat the503 failure.

## Actual failure

```
✔ Uploaded to EAS
✔ Computed project fingerprint
Build request failed.
Network error: Service Unavailable
Response status: 503 Service Unavailable
Error: build command failed.
```

The CodeBuild wrapper failed at the EAS build-submission request, after installation, authentication/project linking, signing-credential preparation, archive upload and fingerprint computation had succeeded. No Gradle/native compilation or MongoDB/Atlas application startup failure is shown.

This is an upstream EAS/service-path HTTP503. A transient service problem is plausible, but the exact server/proxy cause is not established by these logs. Nor does the failing CLI response establish whether EAS accepted a build record before returning an error. Current public Expo status reports no incident; that cannot prove the earlier request succeeded or identify its cause.

No application-code change, MongoDB change, dependency churn, Docker modification or Metro/supervisor change is causally justified by this evidence. None was made.

## Confirmed artifact-mode mismatch

The footer says `Build type: apk`; the generated `apk` profile uses internal distribution and `android.buildType: apk`. The intended release is a Google Play production **AAB**. The managed retry must select the **app-bundle/AAB** mode, not APK. The generated `app-bundle` profile already exists in the logged build wrapper, so modifying app source to simulate it is unnecessary and unreliable.

`Resolved preview environment` is consistent with that internal APK profile. On its own it does not prove which backend URL would be embedded; inspect the actual successful AAB later.

## Version104: correction to earlier preparation assumptions

The actual managed pipeline writes:

```
cli: { appVersionSource: 'remote' }
autoIncrement: true
```

And the logs explicitly confirm:

```
Incrementing versionCode from 103 to 104.
Incremented versionCode from 103 to 104.
android.versionCode field in app config is ignored when version source is set to remote
```

Thus the local `android.versionCode: 104` previously prepared does **not** force the native build code in this managed workflow. The wrapper also rewrites app.json from build-form values. Remote state is authoritative. A subsequent auto-incremented retry may use105; failed submission must not be assumed to roll the counter back.

Before retrying, the owner/platform operator must inspect the EAS build history for a record near **2026-10-05 04:15:09 UTC** and read the current remote Android counter. If exact104 is required, an authorized operator must reconcile those records safely before changing version settings. Do not blindly reset or reuse an allocated version, cancel a possibly accepted job, or start concurrent retries.

Official version behavior: https://docs.expo.dev/build-reference/app-versions/

## Access and verification limits

- A managed Expo session exists locally, but the environment explicitly blocks **all EAS CLI commands**, including `eas build:list --help`.
- That guard was not bypassed; no session, token, signing key or password was printed or supplied elsewhere.
- No new build, retry, publication, remote version reset, cancellation or credential change was executed by this agent.
- The generic deployment checker repeated an unrelated `--tunnel` warning. Earlier independent RCA/publicHTTP checks already establish platform ingress works without ngrok; the warning does not explain an EAS503. No supervisor changes were made.
- All110 prepared application/runtime file hashes still match the recorded candidate. Diagnostic documents are the only new files/edits from this investigation.

## Managed support correlation

- Expo project: `adae65a8-fc6a-4927-bcf8-eb068c07255a`.
- Managed job identifier visible in logs: `7ac8b4f4-cbaa-4b05-ba9c-49a7e15c0a9e`.
- Managed source version: `4c043bbc-7f6d-4607-a573-ded6b9d29a1f`.
- Request failure: **2026-10-05 04:15:09 UTC**.
- Profile observed: **APK**, not the requested AAB.
- Remote increment reported: **103 → 104**.

## Next step and release gate

1. Verify build acceptance/history and the remote counter through supported managed build controls/support.
2. Select Android **AAB/app-bundle** and confirm the intended version strategy; retry the upstream submission only after checking for an existing accepted job.
3. If503 repeats, provide the correlation identifiers above to the managed build operator; do not patch unrelated app files.
4. Upload the successful signed AAB. Verify actual package/version/SHA256/merged AD_ID permission and then perform the authorized disposable-account regression against its actual release backend.

**NO-GO for production submission of this attempt:** EAS submission failed and the selected artifact mode was APK instead of AAB. No application-code release blocker was demonstrated. Exact-AAB validation and Android/Play manual checks remain pending and are not claimed as failures or passes.