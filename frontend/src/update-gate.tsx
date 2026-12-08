// Blocks the app with an "Update NomNom" screen when the server says this build is too old (GET /api/app-config →
// min_version). Lets the backend retire old builds safely after infrastructure moves. Fails open: if the check can't run
// (offline, older server), the app continues normally.
import React, { useEffect, useState } from "react";
import { Linking, Platform, StyleSheet, Text, View } from "react-native";
import Constants from "expo-constants";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeStyles, ThemeColors, fontSize, spacing } from "./theme";
import { BuddyAvatar } from "./buddy";
import { Button } from "./ui";

const BASE = process.env.EXPO_PUBLIC_BACKEND_URL as string;

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(n => parseInt(n, 10) || 0), pb = b.split(".").map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

type AppConfig = { min_version?: string; ios_store_url?: string; android_store_url?: string };

export function UpdateGate({ children }: { children: React.ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  useEffect(() => {
    if (Platform.OS === "web" || !BASE) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    fetch(`${BASE}/api/app-config`, { signal: ctrl.signal })
      .then(r => (r.ok ? r.json() : null)).then(setConfig).catch(() => {}).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, []);
  const current = Constants.expoConfig?.version ?? "0.0.0";
  if (config?.min_version && compareVersions(current, config.min_version) < 0) return <UpdateRequired config={config} />;
  return <>{children}</>;
}

function UpdateRequired({ config }: { config: AppConfig }) {
  const { colors, styles } = useThemeStyles(createStyles);
  const insets = useSafeAreaInsets();
  const url = Platform.OS === "ios" ? config.ios_store_url : config.android_store_url;
  return (
    <View style={[styles.wrap, { backgroundColor: colors.surface, paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.xl }]} testID="update-required-screen">
      <BuddyAvatar state="doing_well" size={120} />
      <Text style={styles.title}>Time for an update</Text>
      <Text style={styles.p}>This version of NomNom is no longer supported. Your history, streak and subscription are safe.</Text>
      {url ? <Button title="Update NomNom" size="lg" icon="download-outline" onPress={() => Linking.openURL(url)} style={styles.cta} testID="update-now" />
        : <Text style={styles.p}>Get the latest version from the {Platform.OS === "android" ? "Play Store" : "App Store"}.</Text>}
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { flex: 1, paddingHorizontal: spacing.xl, gap: spacing.md, alignItems: "center", justifyContent: "center" },
  title: { fontSize: fontSize.xxl, fontWeight: "800", color: colors.onSurface, textAlign: "center" },
  p: { fontSize: fontSize.md, color: colors.textSecondary, lineHeight: 22, textAlign: "center", maxWidth: 360 },
  cta: { alignSelf: "stretch", marginTop: spacing.sm },
});
