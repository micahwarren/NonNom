import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, spacing, radius } from "@/src/theme";
import { api, LegalDoc } from "@/src/api";
import { Card, ErrorState, LoadingState, ScreenHeader } from "@/src/ui";

// Fill-in-the-blank markers such as [CONTACT EMAIL] left in the served document.
const PLACEHOLDER = /\[[A-Z][A-Z ,]+\]/;

// Renders the Terms of Service / Privacy Policy served by the backend (single source of truth for in-app and web copies).
export default function Legal() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { doc } = useLocalSearchParams<{ doc?: string }>();
  const which: "terms" | "privacy" = doc === "terms" ? "terms" : "privacy";
  const [data, setData] = useState<LegalDoc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => { setErr(null); api.legalDoc(which).then(setData).catch(e => setErr(e.message)); };
  useEffect(load, [which]);
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title={data?.title ?? (which === "terms" ? "Terms of Service" : "Privacy Policy")} subtitle={data ? `Version ${data.version} · effective ${data.effective}` : undefined} onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl }} testID="legal-scroll">
        {err ? <ErrorState message={err} onRetry={load} /> : !data ? <LoadingState rows={6} /> : (
          <>
            {__DEV__ && PLACEHOLDER.test(JSON.stringify(data)) && (
              <Card style={styles.notice}><Text style={styles.noticeText}>Dev only: this document still has [PLACEHOLDERS] to fill in before release.</Text></Card>
            )}
            <Text style={styles.p}>{data.intro}</Text>
            {data.sections.map(sec => (
              <View key={sec.h} style={{ gap: spacing.xs }}>
                <Text style={styles.h}>{sec.h}</Text>
                {sec.p.map((para, i) => <Text key={i} style={styles.p}>{para}</Text>)}
              </View>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  h: { fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface, marginTop: spacing.md },
  p: { fontSize: fontSize.md, color: colors.onSurface, lineHeight: 23 },
  notice: { backgroundColor: colors.surfaceTertiary, borderRadius: radius.md },
  noticeText: { fontSize: fontSize.xs, color: colors.onSurfaceTertiary, lineHeight: 18, fontWeight: "600" },
});
