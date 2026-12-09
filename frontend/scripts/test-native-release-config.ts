// Source-level guards for the authorized NomWidget removal; no network/account writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const app = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo;
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const pluginNames = app.plugins.map((p: string | [string, unknown]) => typeof p === "string" ? p : p[0]);

test("production identity and Expo entry remain unchanged", () => {
  assert.equal(app.ios.bundleIdentifier, "com.nomappsllc.nomnom");
  assert.equal(app.android.package, "com.nomappsllc.nomnom");
  assert.equal(app.scheme, "nomnom");
  assert.equal(pkg.main, "expo-router/entry");
});

test("no App Group entitlement or Apple-targets plugin is configured", () => {
  assert.equal(app.ios.entitlements?.["com.apple.security.application-groups"], undefined);
  assert.equal(pluginNames.includes("@bacons/apple-targets"), false);
  assert.equal(app.extra?.eas?.build?.experimental?.ios?.appExtensions?.length ?? 0, 0);
});

test("Apple-targets is absent from dependency manifests and installation", () => {
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    assert.equal(pkg[field]?.["@bacons/apple-targets"], undefined);
  }
  assert.equal(existsSync(join(root, "node_modules/@bacons/apple-targets")), false);
  if (existsSync(join(root, "yarn.lock"))) {
    assert.doesNotMatch(readFileSync(join(root, "yarn.lock"), "utf8"), /@bacons\/apple-targets/);
  }
});

test("extension targets, bridge, snapshot model and obsolete tests are gone", () => {
  for (const path of ["targets", "src/widget-sync.tsx", "src/widget-sync.ts", "src/widget-state.ts", "scripts/test-widget-state.ts"]) {
    assert.equal(existsSync(join(root, path)), false, path);
  }
});

test("no runtime source imports or calls widget integration", () => {
  function visit(folder: string) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
        assert.doesNotMatch(readFileSync(path, "utf8"), /widget-sync|widget-state|WidgetSync|clearWidgetState|@bacons\/apple-targets|ExtensionStorage|NomWidget/, path);
      }
    }
  }
  visit(join(root, "app"));
  visit(join(root, "src"));
});

test("logout preserves subscription, token and notification cleanup order", () => {
  const auth = readFileSync(join(root, "src/auth-context.tsx"), "utf8");
  const body = auth.slice(auth.indexOf("async function signOut"), auth.indexOf("async function refresh"));
  let previous = -1;
  for (const call of ["await inFlight.current?.promise", "await unregisterPush()", "clearReminders()", "clearPushState()",
    "await clearAuthToken()", "setUser(null)", "await clearIdentity()"]) {
    const position = body.indexOf(call);
    assert.ok(position > previous, `Missing or reordered logout operation: ${call}`);
    previous = position;
  }
  assert.match(body, /remindersSyncedFor\.current = null/);
  assert.doesNotMatch(body, /await Purchases\.logOut\(/); // would mint a new anonymous RevenueCat customer
  assert.match(auth, /registerEntitlementSync\(syncPremium\)/);
});

test("notifications, camera and subscription dependencies stay enabled", () => {
  for (const name of ["expo-notifications", "expo-camera"]) assert.ok(pluginNames.includes(name), name);
  for (const name of ["expo-notifications", "react-native-purchases", "react-native-purchases-ui"]) assert.ok(pkg.dependencies[name], name);
  assert.ok(app.ios.infoPlist.NSCameraUsageDescription);
  assert.ok(app.ios.infoPlist.NSPhotoLibraryUsageDescription);
  assert.ok(app.ios.infoPlist.NSUserNotificationsUsageDescription);
  assert.ok(app.android.permissions.includes("POST_NOTIFICATIONS"));
});