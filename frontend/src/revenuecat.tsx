import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import Purchases from "react-native-purchases";
import type { CustomerInfo, PurchasesPackage } from "react-native-purchases";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { bindRevenueCatIdentity, isAnonymous, rcEnabled, rcSimulated, REVENUECAT_ENTITLEMENT_IDENTIFIER } from "./revenuecat-identity";

export { rcEnabled, rcSimulated, REVENUECAT_ENTITLEMENT_IDENTIFIER };

function useSubscriptionContext() {
  const queryClient = useQueryClient();
  // Account id the SDK is currently bound to (null until the first authenticated bind, and after sign-out).
  const [boundId, setBoundId] = useState<string | null>(null);
  const updateIdentity = useCallback(async (id: string, info: CustomerInfo) => {
    await Promise.all([
      queryClient.cancelQueries({ queryKey: ["revenuecat", "customer-info"] }),
      queryClient.cancelQueries({ queryKey: ["revenuecat", "app-user-id"] }),
    ]);
    queryClient.setQueryData(["revenuecat", "customer-info"], info);
    queryClient.setQueryData(["revenuecat", "app-user-id"], id);
    setBoundId(id);
  }, [queryClient]);

  /** Configure-with-id or logIn(id) as needed, then publish the identity to the cache. */
  const bind = useCallback((appUserId: string, email: string | null | undefined, fresh?: CustomerInfo) => bindRevenueCatIdentity(appUserId, email, fresh), []);

  /** Sign-out: forget the old account's cached entitlement locally. The SDK identity is left as-is (no logOut), so
   *  signing back into the same account reuses the same RevenueCat customer. */
  const clearIdentity = useCallback(async () => {
    setBoundId(null);
    await queryClient.cancelQueries({ queryKey: ["revenuecat"] });
    queryClient.removeQueries({ queryKey: ["revenuecat", "customer-info"] });
    queryClient.removeQueries({ queryKey: ["revenuecat", "app-user-id"] });
  }, [queryClient]);

  const ready = rcEnabled && !!boundId;

  const customerInfoQuery = useQuery({
    queryKey: ["revenuecat", "customer-info"],
    queryFn: () => Purchases.getCustomerInfo(),
    enabled: ready,
    staleTime: 60 * 1000,
  });

  const appUserIdQuery = useQuery({
    queryKey: ["revenuecat", "app-user-id"],
    queryFn: () => Purchases.getAppUserID(),
    enabled: ready,
    staleTime: 60 * 1000,
  });

  const offeringsQuery = useQuery({
    queryKey: ["revenuecat", "offerings"],
    queryFn: () => Purchases.getOfferings(),
    enabled: ready,
    staleTime: 300 * 1000,
  });

  useEffect(() => {
    if (!ready) return;
    const listener = (info: CustomerInfo) => queryClient.setQueryData(["revenuecat", "customer-info"], info);
    Purchases.addCustomerInfoUpdateListener(listener);
    return () => { Purchases.removeCustomerInfoUpdateListener(listener); };
  }, [queryClient, ready]);

  const purchaseMutation = useMutation({
    mutationFn: async (packageToPurchase: PurchasesPackage) => {
      const id = await Purchases.getAppUserID();
      if (!boundId || id !== boundId || isAnonymous(id)) throw new Error("identity_not_ready");
      const { customerInfo } = await Purchases.purchasePackage(packageToPurchase);
      return customerInfo;
    },
    onSuccess: info => queryClient.setQueryData(["revenuecat", "customer-info"], info),
  });

  const restoreMutation = useMutation({
    mutationFn: async () => {
      if (!rcEnabled) throw new Error("Restore Purchases is available in the iOS and Android app.");
      if (!boundId || (await Purchases.getAppUserID()) !== boundId) throw new Error("identity_not_ready");
      return Purchases.restorePurchases();
    },
    onSuccess: info => queryClient.setQueryData(["revenuecat", "customer-info"], info),
  });

  const isSubscribed = customerInfoQuery.data?.entitlements.active?.[REVENUECAT_ENTITLEMENT_IDENTIFIER] !== undefined;
  const appUserId = appUserIdQuery.data;
  const identityReady = !!boundId && appUserId === boundId && !isAnonymous(appUserId);

  return {
    updateIdentity,
    bind,
    clearIdentity,
    customerInfo: customerInfoQuery.data,
    offerings: offeringsQuery.data,
    offeringsError: offeringsQuery.error as Error | null,
    isSubscribed,
    identityReady,
    // Native: loading until the account is bound and offerings/customer info arrive. Web: never loading (no SDK).
    isLoading: rcEnabled && (!ready || customerInfoQuery.isLoading || offeringsQuery.isLoading),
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
