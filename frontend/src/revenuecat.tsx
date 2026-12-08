import React, { createContext, useCallback, useContext, useEffect } from "react";
import { Platform } from "react-native";
import Purchases, { LOG_LEVEL } from "react-native-purchases";
import type { CustomerInfo, PurchasesPackage } from "react-native-purchases";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

const REVENUECAT_TEST_API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_TEST_API_KEY;
const REVENUECAT_IOS_API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY;
const REVENUECAT_ANDROID_API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY;

export const REVENUECAT_ENTITLEMENT_IDENTIFIER = "pro"; // from setup: entitlement_lookup_key ("pro" == NomNom Premium)
export const rcEnabled = Platform.OS !== "web" || __DEV__; // web preview uses the Test Store
export const rcSimulated = Platform.OS === "web" || __DEV__; // Test Store — label purchases as simulated

// Release builds use the store key for their platform. Dev and web use the Test Store key when one is set;
// a dev build on a device falls back to the store key (sandbox purchases).
function getRevenueCatApiKey(): string {
  const storeKey = Platform.OS === "ios" ? REVENUECAT_IOS_API_KEY : Platform.OS === "android" ? REVENUECAT_ANDROID_API_KEY : undefined;
  const key = Platform.OS === "web" || __DEV__ ? REVENUECAT_TEST_API_KEY || storeKey : storeKey;
  if (!key) throw new Error(`RevenueCat public API key for ${Platform.OS} not found (see frontend/env.example)`);
  return key;
}

export function initializeRevenueCat() {
  if (!rcEnabled) return;
  Purchases.setLogLevel(__DEV__ ? LOG_LEVEL.DEBUG : LOG_LEVEL.WARN);
  Purchases.configure({ apiKey: getRevenueCatApiKey() });
}

function useSubscriptionContext() {
  const queryClient = useQueryClient();
  const updateIdentity = useCallback(async (id: string, info: CustomerInfo) => {
    await Promise.all([
      queryClient.cancelQueries({ queryKey: ["revenuecat", "customer-info"] }),
      queryClient.cancelQueries({ queryKey: ["revenuecat", "app-user-id"] }),
    ]);
    queryClient.setQueryData(["revenuecat", "customer-info"], info);
    queryClient.setQueryData(["revenuecat", "app-user-id"], id);
  }, [queryClient]);

  const customerInfoQuery = useQuery({
    queryKey: ["revenuecat", "customer-info"],
    queryFn: () => Purchases.getCustomerInfo(),
    enabled: rcEnabled,
    staleTime: 60 * 1000,
  });

  const appUserIdQuery = useQuery({
    queryKey: ["revenuecat", "app-user-id"],
    queryFn: () => Purchases.getAppUserID(),
    enabled: rcEnabled,
    staleTime: 60 * 1000,
  });

  const offeringsQuery = useQuery({
    queryKey: ["revenuecat", "offerings"],
    queryFn: () => Purchases.getOfferings(),
    enabled: rcEnabled,
    staleTime: 300 * 1000,
  });

  useEffect(() => {
    if (!rcEnabled) return;
    const listener = (info: CustomerInfo) => queryClient.setQueryData(["revenuecat", "customer-info"], info);
    Purchases.addCustomerInfoUpdateListener(listener);
    return () => { Purchases.removeCustomerInfoUpdateListener(listener); };
  }, [queryClient]);

  const purchaseMutation = useMutation({
    mutationFn: async (packageToPurchase: PurchasesPackage) => {
      const id = await Purchases.getAppUserID();
      if (!id || id.startsWith("$RCAnonymousID:")) throw new Error("identity_not_ready");
      const { customerInfo } = await Purchases.purchasePackage(packageToPurchase);
      return customerInfo;
    },
    // Browser Mode (purchases-js) doesn't always emit the customer-info listener; seed the cache with the returned info.
    onSuccess: info => queryClient.setQueryData(["revenuecat", "customer-info"], info),
  });

  const restoreMutation = useMutation({
    mutationFn: () => Purchases.restorePurchases(),
    onSuccess: info => queryClient.setQueryData(["revenuecat", "customer-info"], info),
  });

  const isSubscribed = customerInfoQuery.data?.entitlements.active?.[REVENUECAT_ENTITLEMENT_IDENTIFIER] !== undefined;
  const appUserId = appUserIdQuery.data;
  const identityReady = !!appUserId && !appUserId.startsWith("$RCAnonymousID:");

  return {
    updateIdentity,
    customerInfo: customerInfoQuery.data,
    offerings: offeringsQuery.data,
    offeringsError: offeringsQuery.error as Error | null,
    isSubscribed,
    identityReady,
    isLoading: customerInfoQuery.isLoading || offeringsQuery.isLoading,
    purchase: purchaseMutation.mutateAsync,
    restore: restoreMutation.mutateAsync,
    isPurchasing: purchaseMutation.isPending,
    isRestoring: restoreMutation.isPending,
    appUserId: appUserId ?? null,
    refetchCustomerInfo: customerInfoQuery.refetch,
    refetchIdentity: () => { appUserIdQuery.refetch(); customerInfoQuery.refetch(); },
  };
}

type SubscriptionContextValue = ReturnType<typeof useSubscriptionContext>;
const Context = createContext<SubscriptionContextValue | null>(null);

export function SubscriptionProvider({ children }: { children: React.ReactNode }) {
  const value = useSubscriptionContext();
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSubscription() {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("useSubscription must be used within a SubscriptionProvider");
  return ctx;
}
