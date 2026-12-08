import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import Purchases from "react-native-purchases";
import type { CustomerInfo } from "react-native-purchases";
import { api, ApiError, clearAuthToken, getAuthToken, PublicUser, registerEntitlementSync } from "./api";
import { clearLegacyToken } from "./auth-storage";
import { AUTH_REDIRECT, authMessage, supabase, supabaseConfigured } from "./supabase";
import { rcEnabled, REVENUECAT_ENTITLEMENT_IDENTIFIER, useSubscription } from "./revenuecat";
import { track } from "./analytics";
import { clearReminders, syncReminders } from "./reminders";
import { registerForPush, unregisterPush } from "./push";
import { clearWidget } from "./widget-sync";

type PurchaseSnapshot = { userId: string; info: CustomerInfo };
type AuthCtx = {
  user: PublicUser | null; loading: boolean; isPremium: boolean;
  /** Signed in, but the account couldn't be loaded (offline or the server is down). */
  offline: boolean; retry: () => Promise<void>;
  purchaseIdentityError: string | null;
  syncPremium: (purchase?: PurchaseSnapshot) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  /** "confirm_email" when Supabase requires the user to tap the link in their inbox before signing in. */
  signUp: (email: string, password: string, name: string, inviteCode?: string) => Promise<"signed_in" | "confirm_email">;
  signOut: () => Promise<void>; refresh: () => Promise<void>;
  setUser: (u: PublicUser | null) => void;
};
const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [purchaseIdentityError, setPurchaseIdentityError] = useState<string | null>(null);
  const userRef = useRef<PublicUser | null>(null);
  const binding = useRef<string | null>(null);
  const inFlight = useRef<{ id: string; promise: Promise<void> } | null>(null);
  const remindersSyncedFor = useRef<string | null>(null);
  const { customerInfo, updateIdentity } = useSubscription();

  const setUser = useCallback((next: PublicUser | null) => {
    userRef.current = next;
    setUserState(next);
  }, []);

  const syncPremium = useCallback(async (purchase?: PurchaseSnapshot) => {
    const account = userRef.current;
    if (!account || !rcEnabled) return;
    if (purchase && purchase.userId !== account.id) throw new ApiError(409, "Your account changed. Please restore purchases for the current account.");
    if (inFlight.current?.id === account.id) {
      if (!purchase) return inFlight.current.promise;
      // A purchase result is newer than an already-running free snapshot.
      // Finish that write, then explicitly mirror the returned SDK entitlement.
      await inFlight.current.promise.catch(() => {});
      if (userRef.current?.id !== account.id) throw new ApiError(409, "Your account changed. Please try again.");
    }
    const promise = (async () => {
      try {
        let info;
        if (binding.current !== account.id || await Purchases.getAppUserID() !== account.id) {
          const login = await Purchases.logIn(account.id);
          info = login.customerInfo;
        } else {
          info = purchase?.info ?? await Purchases.getCustomerInfo();
        }
        if (userRef.current?.id !== account.id || await Purchases.getAppUserID() !== account.id) {
          throw new Error("Your account changed. Please try again.");
        }
        binding.current = account.id;
        const premium = !!info.entitlements.active[REVENUECAT_ENTITLEMENT_IDENTIFIER];
        // A resolved SDK snapshot, not cached UI flags, determines the mirror.
        let synced = await api.syncEntitlement(premium);
        if (userRef.current?.id !== account.id) return;
        // A fresh purchase reaches the server through RevenueCat's webhook a few seconds later; wait for it.
        for (let i = 0; premium && synced.plan !== "premium" && i < 8; i++) {
          await new Promise(r => setTimeout(r, 2000));
          if (userRef.current?.id !== account.id) return;
          synced = await api.me();
        }
        await updateIdentity(account.id, info);
        setUser(synced);
        setPurchaseIdentityError(null);
        if (__DEV__) console.info("[RevenueCat] entitlement mirrored", { appUserId: account.id, premium, serverPlan: synced.plan });
      } catch (error) {
        if (__DEV__) console.warn("[RevenueCat] account sync failed", error instanceof Error ? error.message : String(error));
        if (userRef.current?.id === account.id) setPurchaseIdentityError(String(error));
        throw new ApiError(503, "Couldn't confirm your subscription right now. Please try again; your Premium access has not been changed.");
      }
    })();
    inFlight.current = { id: account.id, promise };
    try { await promise; }
    finally { if (inFlight.current?.promise === promise) inFlight.current = null; }
  }, [setUser, updateIdentity]);

  useEffect(() => registerEntitlementSync(syncPremium), [syncPremium]);
  // Load the signed-in account. A network failure is not a sign-out: show "can't connect" and try again later.
  const restore = useCallback(async () => {
    try {
      if (await getAuthToken()) { setUser(await api.me()); }
      setOffline(false);
    } catch (error: any) {
      if (error?.status === 401) { await clearAuthToken(); setOffline(false); }
      else setOffline(true);
    }
  }, [setUser]);
  useEffect(() => {
    let active = true;
    (async () => {
      try { await clearLegacyToken(); await restore(); }
      finally { if (active) setLoading(false); }
    })();
    // Sign-ins that finish outside the login screen (email confirmation link) and sessions that end elsewhere.
    const sub = supabaseConfigured ? supabase().auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" && userRef.current) setUser(null);
      if (event === "SIGNED_IN" && session && !userRef.current) {
        setTimeout(() => { api.me().then(u => { if (active && !userRef.current) setUser(u); }).catch(() => {}); }, 0);
      }
    }).data.subscription : null;
    return () => { active = false; sub?.unsubscribe(); };
  }, [setUser, restore]);
  useEffect(() => {
    if (!offline) return;
    const sub = AppState.addEventListener("change", state => { if (state === "active") void restore(); });
    return () => sub.remove();
  }, [offline, restore]);

  useEffect(() => { if (user?.id) void syncPremium().catch(() => {}); }, [user?.id, syncPremium]);
  // SDK listeners also fire after purchase/restore/expiry; compare only confirmed
  // snapshots, and avoid writing unknown or anonymous state as "free".
  const entitlement = customerInfo?.entitlements.active[REVENUECAT_ENTITLEMENT_IDENTIFIER];
  const entitlementKey = customerInfo ? `${!!entitlement}:${entitlement?.expirationDate ?? ""}` : "";
  useEffect(() => {
    if (userRef.current && binding.current === userRef.current.id && entitlementKey) void syncPremium().catch(() => {});
  }, [entitlementKey, syncPremium]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", state => { if (state === "active") void syncPremium().catch(() => {}); });
    return () => sub.remove();
  }, [syncPremium]);
  useEffect(() => {
    if (!user) return;
    const key = `${user.id}:${!!user.onboarding_complete}`;
    if (remindersSyncedFor.current === key) return;
    remindersSyncedFor.current = key;
    // Remote push first (tokens rotate, so every app open re-registers); local reminders then skip what the server sends.
    // The permission prompt waits until onboarding is done, so it doesn't greet people the moment they sign up.
    registerForPush(user.id, { prompt: !!user.onboarding_complete }).catch(() => false)
      .then(() => user.onboarding_complete ? syncReminders(user.notifications).catch(() => {}) : undefined);
  }, [user]);

  async function signIn(email: string, password: string) {
    const { error } = await supabase().auth.signInWithPassword({ email: email.trim(), password });
    if (error) throw new ApiError(error.status ?? 400, authMessage(error, "Couldn't sign in."));
    try { setUser(await api.me()); }
    catch (e) { await clearAuthToken(); throw e; }
  }
  async function signUp(email: string, password: string, name: string, inviteCode?: string) {
    // The API creates the NomNom profile from this metadata on the first request after sign-in.
    const legal = await api.legalVersions();
    const { data, error } = await supabase().auth.signUp({
      email: email.trim(), password,
      options: {
        emailRedirectTo: AUTH_REDIRECT,
        data: {
          name: name.trim(), invite_code: inviteCode?.trim() || undefined,
          terms_version: legal.terms_version, privacy_version: legal.privacy_version, accepted_at: new Date().toISOString(),
        },
      },
    });
    if (error) throw new ApiError(error.status ?? 400, authMessage(error, "Couldn't create your account."));
    // With "Confirm email" on, Supabase returns no session (and, for an existing address, a user with no identities).
    if (!data.session) {
      if (data.user && (data.user.identities?.length ?? 0) === 0) throw new ApiError(409, "An account with this email already exists");
      return "confirm_email" as const;
    }
    setUser(await api.me());
    track("signup_completed");
    return "signed_in" as const;
  }
  async function signOut() {
    // Finish old-account sync before removing its token or changing SDK identity.
    await inFlight.current?.promise.catch(() => {});
    // Nothing of this account should keep running on the device: server pushes, local reminders, the widget.
    await unregisterPush();
    await clearReminders().catch(() => {});
    clearWidget();
    await clearAuthToken();
    setUser(null); setOffline(false); binding.current = null; remindersSyncedFor.current = null;
    if (rcEnabled) {
      try { const info = await Purchases.logOut(); await updateIdentity(await Purchases.getAppUserID(), info); }
      catch (error) { setPurchaseIdentityError(String(error)); }
    }
  }
  async function refresh() {
    const id = userRef.current?.id;
    try {
      await inFlight.current?.promise.catch(() => {});
      const next = await api.me();
      if (id && id === userRef.current?.id) setUser(next);
    } catch {}
  }
  // Do not advertise Premium until the backend that enforces limits agrees.
  const isPremium = user?.plan === "premium";
  return <Ctx.Provider value={{ user, loading, isPremium, offline, retry: restore, purchaseIdentityError, syncPremium, signIn, signUp, signOut, refresh, setUser }}>{children}</Ctx.Provider>;
}

export function useAuthToken() {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    getAuthToken().then(setToken);
    // Supabase access tokens last an hour; photo URLs carry the token, so follow refreshes.
    if (!supabaseConfigured) return;
    const sub = supabase().auth.onAuthStateChange((_event, session) => setToken(session?.access_token ?? null)).data.subscription;
    return () => sub.unsubscribe();
  }, []);
  return token;
}
export function useAuth() {
  const value = useContext(Ctx);
  if (!value) throw new Error("useAuth outside provider");
  return value;
}