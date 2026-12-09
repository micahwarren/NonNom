// Pure RevenueCat identity rules (no React/JSX) so they can be unit-tested in Node with mocked native modules.
import { Platform } from "react-native";
import Purchases, { LOG_LEVEL } from "react-native-purchases";
import type { CustomerInfo } from "react-native-purchases";

const REVENUECAT_TEST_API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_TEST_API_KEY;
const REVENUECAT_IOS_API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY;
const REVENUECAT_ANDROID_API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY;

export const REVENUECAT_ENTITLEMENT_IDENTIFIER = "pro"; // from setup: entitlement_lookup_key ("pro" == NomNom Premium)
// RevenueCat runs on native iOS/Android only. Web preview, dev servers and browser test runs never touch the SDK, so they
// can't create customers or pollute RevenueCat analytics.
export const rcEnabled = Platform.OS === "ios" || Platform.OS === "android";
export const rcSimulated = rcEnabled && __DEV__; // dev-client builds use the Test Store — label purchases as simulated

// Release builds use the store key for their platform. Dev builds use the Test Store key when one is set and
// otherwise fall back to the store key (sandbox purchases). Release builds never need the Test Store key.
function getRevenueCatApiKey(): string {
  const storeKey = Platform.OS === "ios" ? REVENUECAT_IOS_API_KEY : Platform.OS === "android" ? REVENUECAT_ANDROID_API_KEY : undefined;
  const key = __DEV__ ? REVENUECAT_TEST_API_KEY || storeKey : storeKey;
  if (!key) throw new Error(`RevenueCat public API key for ${Platform.OS} not found (see frontend/env.example)`);
  return key;
}

export const isAnonymous = (id: string | null | undefined) => !id || id.startsWith("$RCAnonymousID:");

let configured = false;

/**
 * Bind the SDK to a NomNom account. The permanent account id is the only App User ID we ever use:
 *  - first call in the process → `configure({ appUserID })`, so RevenueCat never mints an anonymous customer;
 *  - later calls with a different id (account switch) → `logIn(id)`;
 *  - same id → no identity change, just the cached/fresh CustomerInfo.
 * `logOut()` is intentionally never called: it would create a new anonymous customer on every sign-out.
 */
export async function bindRevenueCatIdentity(appUserId: string, email: string | null | undefined, fresh?: CustomerInfo): Promise<CustomerInfo> {
  if (!rcEnabled) throw new Error("RevenueCat is unavailable on this platform");
  if (!appUserId || isAnonymous(appUserId)) throw new Error("RevenueCat requires an authenticated account id");
  let info: CustomerInfo;
  if (!configured) {
    Purchases.setLogLevel(__DEV__ ? LOG_LEVEL.DEBUG : LOG_LEVEL.WARN);
    Purchases.configure({ apiKey: getRevenueCatApiKey(), appUserID: appUserId });
    configured = true;
    info = await Purchases.getCustomerInfo();
  } else if ((await Purchases.getAppUserID()) !== appUserId) {
    info = (await Purchases.logIn(appUserId)).customerInfo;
  } else {
    info = fresh ?? await Purchases.getCustomerInfo();
  }
  // Reserved `$email` attribute so support can find this customer by their NomNom login email in the dashboard.
  // Email is only an attribute — never the identifier.
  if (email) Purchases.setEmail(email).catch((e: unknown) => { if (__DEV__) console.warn("[RevenueCat] setEmail failed", e); });
  return info;
}


