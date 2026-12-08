import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { api } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { BuddyAvatar } from "@/src/buddy";
import { Button, Row, useToast } from "@/src/ui";

// Shown once when the Terms or Privacy Policy version changed since the user last accepted (or for accounts created before
// consent tracking existed). Users can read both documents before agreeing.
export default function LegalUpdate() {
  const { colors, styles } = useThemeStyles(createStyles);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { user, setUser, signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  const first = !user?.legal?.terms_version;
  async function accept() {
    setBusy(true);
    try { const legal = await api.acceptLegal(); if (user) setUser({ ...user, legal }); router.replace("/(tabs)"); }
    catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScrollView contentContainerStyle={[styles.wrap, { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.xl }]} testID="legal-update-screen">
        <BuddyAvatar state="doing_well" equipped={user?.buddy?.equipped} size={120} />
        <Text style={styles.title}>{first ? "Before you start" : "We've updated our policies"}</Text>
        <Text style={styles.p}>{first
          ? "Please review and accept our Terms of Service and Privacy Policy. They explain how NomNom works, that it isn't medical advice, and what data we store."
          : "Please review the latest versions and accept them to keep using NomNom."}</Text>
        <View style={styles.links}>
          <Row icon="document-text-outline" title="Terms of Service" subtitle={user?.legal?.current_terms_version ? `Version ${user.legal.current_terms_version}` : undefined} onPress={() => router.push("/legal?doc=terms" as any)} testID="legal-update-terms" />
          <View style={styles.divider} />
          <Row icon="shield-checkmark-outline" title="Privacy Policy" subtitle={user?.legal?.current_privacy_version ? `Version ${user.legal.current_privacy_version}` : undefined} onPress={() => router.push("/legal?doc=privacy" as any)} testID="legal-update-privacy" />
        </View>
        <Button title="I agree" size="lg" onPress={accept} loading={busy} testID="legal-update-accept" style={styles.wide} />
        <Button title="Log out" variant="ghost" onPress={signOut} testID="legal-update-logout" style={styles.wide} />
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { flexGrow: 1, justifyContent: "center", paddingHorizontal: spacing.xl, gap: spacing.md, alignItems: "center", width: "100%", maxWidth: 480, alignSelf: "center" },
  title: { fontSize: fontSize.xxl, fontWeight: "800", color: colors.onSurface, textAlign: "center" },
  p: { fontSize: fontSize.md, color: colors.textSecondary, lineHeight: 22, textAlign: "center" },
  links: { alignSelf: "stretch", backgroundColor: colors.surfaceSecondary, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, overflow: "hidden", marginVertical: spacing.sm },
  divider: { height: 1, backgroundColor: colors.divider, marginLeft: spacing.lg },
  wide: { alignSelf: "stretch" },
});
