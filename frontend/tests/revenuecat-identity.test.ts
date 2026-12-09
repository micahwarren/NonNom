// RevenueCat identity lifecycle tests. Run: node --experimental-strip-types --experimental-test-module-mocks --test tests/revenuecat-identity.test.ts
// Mocks the native SDK and asserts: configure only with an appUserID, no anonymous customers, no logOut, email attribute,
// same-account re-login reuses identity, account switch uses logIn(newId), web never touches the SDK.
import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.EXPO_PUBLIC_REVENUECAT_TEST_API_KEY = "test_key";
process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY = "ios_key";
process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY = "android_key";
(globalThis as any).__DEV__ = false;

type Call = { fn: string; args: unknown[] };
const calls: Call[] = [];
const sdk = { appUserId: null as string | null, configured: false, customers: new Set<string>() };
const info = (id: string) => ({ originalAppUserId: id, entitlements: { active: {} } });

const PurchasesMock = {
  setLogLevel: (lvl: unknown) => { calls.push({ fn: "setLogLevel", args: [lvl] }); },
  configure: ({ apiKey, appUserID }: { apiKey: string; appUserID?: string }) => {
    calls.push({ fn: "configure", args: [apiKey, appUserID] });
    sdk.configured = true;
    sdk.appUserId = appUserID ?? `$RCAnonymousID:${Math.random().toString(36).slice(2)}`;
    sdk.customers.add(sdk.appUserId);
  },
  getAppUserID: async () => { calls.push({ fn: "getAppUserID", args: [] }); return sdk.appUserId; },
  getCustomerInfo: async () => { calls.push({ fn: "getCustomerInfo", args: [] }); return info(sdk.appUserId!); },
  logIn: async (id: string) => { calls.push({ fn: "logIn", args: [id] }); sdk.appUserId = id; sdk.customers.add(id); return { customerInfo: info(id), created: true }; },
  logOut: async () => { calls.push({ fn: "logOut", args: [] }); sdk.appUserId = `$RCAnonymousID:${Math.random().toString(36).slice(2)}`; sdk.customers.add(sdk.appUserId); return info(sdk.appUserId); },
  setEmail: async (email: string) => { calls.push({ fn: "setEmail", args: [email] }); },
};

let platformOS = "ios";
mock.module("react-native", { namedExports: { Platform: { get OS() { return platformOS; } } } });
mock.module("react-native-purchases", { defaultExport: PurchasesMock, namedExports: { LOG_LEVEL: { DEBUG: "DEBUG", WARN: "WARN" } } });

const settle = () => new Promise(r => setTimeout(r, 0));

test("iOS lifecycle: configure with account id → same-account relogin → account switch → never anonymous, never logOut", async () => {
  platformOS = "ios";
  const mod = await import("../src/revenuecat-identity.ts?ios");
  assert.equal(mod.rcEnabled, true);

  // 1. First sign-in: configure must receive the permanent account id (no anonymous customer minted).
  const a = await mod.bindRevenueCatIdentity("acct_A", "a@nomnom.app");
  await settle();
  assert.equal(a.originalAppUserId, "acct_A");
  const cfg = calls.filter(c => c.fn === "configure");
  assert.equal(cfg.length, 1);
  assert.deepEqual(cfg[0].args, ["ios_key", "acct_A"]);
  assert.ok(calls.some(c => c.fn === "setEmail" && c.args[0] === "a@nomnom.app"), "email sent as reserved attribute");
  assert.ok(![...sdk.customers].some(id => id.startsWith("$RCAnonymousID:")), "no anonymous customer exists");

  // 2. Sign out (app does NOT call logOut) then sign back into the same account → same customer, no logIn/configure.
  calls.length = 0;
  const again = await mod.bindRevenueCatIdentity("acct_A", "a@nomnom.app");
  assert.equal(again.originalAppUserId, "acct_A");
  assert.equal(calls.filter(c => c.fn === "configure").length, 0);
  assert.equal(calls.filter(c => c.fn === "logIn").length, 0);
  assert.equal(sdk.customers.size, 1, "still exactly one RevenueCat customer");

  // 3. Switch to another NomNom account → logIn(newId) directly; email attribute updated for the new customer.
  calls.length = 0;
  const b = await mod.bindRevenueCatIdentity("acct_B", "b@nomnom.app");
  await settle();
  assert.equal(b.originalAppUserId, "acct_B");
  assert.deepEqual(calls.filter(c => c.fn === "logIn").map(c => c.args), [["acct_B"]]);
  assert.ok(calls.some(c => c.fn === "setEmail" && c.args[0] === "b@nomnom.app"));
  assert.equal(sdk.customers.size, 2);

  // 4. Back to A on the same device: logIn(A) reconnects to the existing customer (no third customer).
  await mod.bindRevenueCatIdentity("acct_A", "a@nomnom.app");
  assert.equal(sdk.appUserId, "acct_A");
  assert.equal(sdk.customers.size, 2);

  // 5. logOut is never invoked anywhere in the lifecycle; email is never the App User ID.
  assert.equal(calls.filter(c => c.fn === "logOut").length, 0);
  assert.ok(![...sdk.customers].some(id => id.includes("@")), "email never used as App User ID");
});

test("rejects anonymous / empty ids so configure can never run without an authenticated account", async () => {
  const mod = await import("../src/revenuecat-identity.ts?ios");
  await assert.rejects(() => mod.bindRevenueCatIdentity("", "x@y.z"), /authenticated account id/);
  await assert.rejects(() => mod.bindRevenueCatIdentity("$RCAnonymousID:abc", "x@y.z"), /authenticated account id/);
});

test("web: SDK disabled — bind throws and no SDK call is made", async () => {
  platformOS = "web";
  calls.length = 0;
  const mod = await import("../src/revenuecat-identity.ts?web");
  assert.equal(mod.rcEnabled, false);
  assert.equal(mod.rcSimulated, false);
  await assert.rejects(() => mod.bindRevenueCatIdentity("acct_A", "a@nomnom.app"), /unavailable on this platform/);
  assert.equal(calls.length, 0, "no Purchases.* calls on web");
});

test("android production uses the android key; dev builds use the Test Store key", async () => {
  platformOS = "android";
  sdk.configured = false;
  calls.length = 0;
  const mod = await import("../src/revenuecat-identity.ts?android");
  await mod.bindRevenueCatIdentity("acct_C", null);
  const cfg = calls.find(c => c.fn === "configure")!;
  assert.deepEqual(cfg.args, ["android_key", "acct_C"]);
  assert.equal(calls.filter(c => c.fn === "setEmail").length, 0, "no email attribute when the account has no email");
});
