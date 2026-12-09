import { QueryClientProvider } from "@tanstack/react-query";
import { Stack, useRouter, useSegments, useGlobalSearchParams } from "expo-router";
import { LogBox, Platform, StyleSheet, View } from "react-native";
import Animated, { FadeOut } from "react-native-reanimated";
import * as Notifications from "expo-notifications";
import * as Linking from "expo-linking";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useFonts } from "expo-font";
import React, { useEffect } from "react";

import { ErrorBoundary } from "@/src/components/error-boundary";
import { queryClient } from "@/src/query-client";
import { AuthProvider, useAuth } from "@/src/auth-context";
import { SubscriptionProvider } from "@/src/revenuecat";
import { ToastProvider } from "@/src/ui";
import { AddSheetProvider } from "@/src/add-sheet";
import { initializeTheme, useTheme } from "@/src/theme";
import { BuddyReactionProvider } from "@/src/buddy-reaction-context";
import { PushNudge } from "@/src/push-nudge";
import { AchievementCelebration } from "@/src/achievement-celebration";
import { LaunchMoment, useReduceMotion } from "@/src/launch-ui";

// Push notifications (Emergent managed relay). Foreground display + Android channel MUST be configured at module scope so
// they exist before the first notification arrives. Guarded: none of these APIs exist on web.
if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowAlert: true, shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
}
if (Platform.OS === "android") {
  Notifications.setNotificationChannelAsync("default", { name: "Default", importance: Notifications.AndroidImportance.MAX, sound: "default" });
}

// Keep native errors visible while investigating startup issues; browser
// bundling alone cannot verify an Expo Go launch on a physical device.
LogBox.ignoreAllLogs(false);

// RevenueCat is configured lazily with the signed-in account's permanent id (see bindRevenueCatIdentity) — never at
// launch without an App User ID, which would create an anonymous customer.

function RouterGate() {
  const { colors } = useTheme();
  const { user, loading } = useAuth();
  const reduceMotion = useReduceMotion();
  const segments = useSegments();
  const { edit } = useGlobalSearchParams<{ edit?: string }>();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    const inAuth = segments[0] === "(auth)";
    const inOnboarding = segments[0] === "onboarding";
    const inLegal = segments[0] === "legal-update" || segments[0] === "legal";
    if (!user && !inAuth && !inLegal) router.replace("/(auth)/login");
    else if (user && user.legal?.update_required && !inLegal) router.replace("/legal-update");
    else if (user && !user.legal?.update_required && !user.onboarding_complete && !inOnboarding) router.replace("/onboarding");
    else if (user && !user.legal?.update_required && user.onboarding_complete && (inAuth || (inOnboarding && edit !== "1"))) router.replace("/(tabs)");
  }, [user?.id, user?.onboarding_complete, user?.legal?.update_required, loading, segments[0], edit]);

  // Push taps: warm (app open) and cold start (app was killed). Routes via action_url / deeplink, else just foregrounds.
  useEffect(() => {
    if (Platform.OS === "web") return;
    const open = (data: Record<string, any> | undefined) => {
      const url = data?.deeplink || data?.action_url;
      if (!url) return;
      if (String(url).startsWith("http")) Linking.openURL(String(url)); else router.push(String(url) as any);
    };
    const tapSub = Notifications.addNotificationResponseReceivedListener(response => open(response.notification.request.content.data as any));
    Notifications.getLastNotificationResponseAsync().then(response => { if (response) open(response.notification.request.content.data as any); }).catch(() => {});
    return () => { tapSub.remove(); };
  }, []);

  // Intro → app: the Stack mounts underneath while the intro fades out over it (no hard cut). Skipped under reduced motion.
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      {!loading && (
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.surface } }}>
          <Stack.Screen name="paywall" options={{ presentation: "modal" }} />
          <Stack.Screen name="scan" options={{ presentation: "modal" }} />
          <Stack.Screen name="barcode" options={{ presentation: "modal" }} />
          <Stack.Screen name="describe" options={{ presentation: "modal" }} />
          <Stack.Screen name="search" options={{ presentation: "modal" }} />
          <Stack.Screen name="meal" options={{ presentation: "modal" }} />
          <Stack.Screen name="weight" options={{ presentation: "modal" }} />
          <Stack.Screen name="exercise" options={{ presentation: "modal" }} />
          <Stack.Screen name="feed-me" options={{ presentation: "modal" }} />
        </Stack>
      )}
      {loading && (
        <Animated.View pointerEvents="none" exiting={reduceMotion ? undefined : FadeOut.duration(340)} style={StyleSheet.absoluteFill}>
          <LaunchMoment />
        </Animated.View>
      )}
    </View>
  );
}

export default function RootLayout() {
  const { colors, scheme, ready } = useTheme();
  useFonts({ Ionicons: require("@react-native-vector-icons/ionicons/fonts/Ionicons.ttf") });
  useEffect(() => { void initializeTheme(); }, []);
  if (!ready) return <View style={{ flex: 1, backgroundColor: colors.surface }} />;
  return (
    <ErrorBoundary>
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.surface }}>
        <SafeAreaProvider>
          <QueryClientProvider client={queryClient}>
            <SubscriptionProvider>
              <KeyboardProvider>
                <AuthProvider>
                  <ToastProvider>
                    <BuddyReactionProvider>
                    <AddSheetProvider>
                      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
                      <RouterGate />
                      <PushNudge />
                      <AchievementCelebration />
                    </AddSheetProvider>
                    </BuddyReactionProvider>
                  </ToastProvider>
                </AuthProvider>
              </KeyboardProvider>
            </SubscriptionProvider>
          </QueryClientProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </ErrorBoundary>
  );
}
