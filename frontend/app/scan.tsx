import React, { useEffect, useState } from "react";
import { Image, Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { useThemeStyles, ThemeColors, fontSize, radius, shadow, spacing } from "@/src/theme";
import { AiItem, api, Meal } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { BuddyAvatar } from "@/src/buddy";
import { Button, Card, EmptyState, ErrorState, Icon, PremiumBadge, ScreenHeader, useToast } from "@/src/ui";
import { ConfirmItems } from "@/src/food-components";
import { addingTo } from "./search";
import { track } from "@/src/analytics";
import { AiLogsMeter } from "@/src/ai-meter";
import { NomRow, nomMood } from "@/src/launch-ui";

export default function Scan() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { date, meal: mealParam } = useLocalSearchParams<{ date?: string; meal?: Meal }>(); // set when adding to another day / a chosen meal
  const withDate = (pathname: string) => (date || mealParam ? { pathname, params: { ...(date ? { date } : {}), ...(mealParam ? { meal: mealParam } : {}) } } : pathname) as any;
  const finish = () => (date ? router.back() : router.dismissTo("/(tabs)/log"));
  const { user, isPremium } = useAuth();
  const nomName = user?.nom_name || "Nom";
  const toast = useToast();
  const [imageUri, setImageUri] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [result, setResult] = useState<{ scan_id: string; title: string; items: AiItem[]; meal: Meal; image_path: string | null; confidence: string } | null>(null);
  const [error, setError] = useState<{ msg: string; status: number } | null>(null);
  const [usage, setUsage] = useState<{ used: number; limit: number | null } | null>(null);
  const [permDenied, setPermDenied] = useState(false);

  useEffect(() => { api.usage().then(u => setUsage(u.ai_log ?? u.meal_photo_scan)).catch(() => {}); }, [result, isPremium]);
  useEffect(() => { if (isPremium) setError(previous => previous?.status === 402 ? null : previous); }, [isPremium]);

  async function pickImage(source: "camera" | "library") {
    setError(null); setResult(null); setPermDenied(false);
    const perm = source === "camera" ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { setPermDenied(true); return; }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], allowsEditing: true, quality: 0.8 };
    const res = source === "camera" ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (res.canceled || !res.assets?.[0]) return;
    const asset = res.assets[0];
    setImageUri(asset.uri);
    setAnalyzing(true); track("ai_scan_started");
    try {
      // Full-size iPhone photos are several MB; the server takes at most ~4 MB. 1600 px is plenty to recognise food.
      const base64 = await shrinkPhoto(asset.uri, asset.width, asset.height);
      if (!base64) { setError({ msg: "That photo couldn't be opened. Try another one.", status: 0 }); return; }
      const r = await api.analyzePhoto(base64);
      track("ai_scan_completed", { items: r.items.length });
      setResult({ scan_id: r.scan_id, title: r.title, items: r.items, meal: r.suggested_meal, image_path: r.image_path, confidence: r.confidence });
    } catch (e: any) { setError({ msg: e.message ?? "Try a clearer, closer photo, or add it another way.", status: e.status ?? 0 }); } finally { setAnalyzing(false); }
  }

  async function startOver() {
    if (!result) return;
    const refunded = await api.discardPhoto(result.scan_id);
    setUsage(refunded.usage);
    setResult(null); setImageUri(null); setError(null);
    toast.show(isPremium ? "Scan discarded" : "Free scan returned", { icon: "refresh" });
  }

  // Nom's cosmetic commentary on the current moment.
  const nom = error ? nomMood("sad", "slow_idle") : analyzing ? nomMood("energetic", "bounce", ["sparkles"]) : result ? nomMood("joyful", "celebrate") : nomMood("hungry", "idle", ["food_cue"]);
  const line = error ? "That one stumped me. Want to try another angle?" : analyzing ? "Ooh, let me look… guessing portions now." : result ? `Here's what I spotted — tweak anything, then log it.` : "Show me your plate! I'll guess, you confirm.";

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Scan Meal" onBack={() => router.back()} close subtitle={addingTo(mealParam, date)} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxxl, gap: spacing.md }} keyboardShouldPersistTaps="handled">
        <NomRow nom={nom} line={line} equipped={user?.buddy?.equipped} testID="scan-nom" />
        {!isPremium && usage && usage.limit != null && <AiLogsMeter used={usage.used} limit={usage.limit} sharedWith="Describe" testID="scan-limit" />}

        {!result && (
          <View style={styles.preview}>
            {imageUri ? <Image source={{ uri: imageUri }} style={styles.previewImg} /> : (
              <View style={styles.placeholder}>
                <View style={styles.lens}><Icon name="camera-outline" size={34} color={colors.brandPrimary} /></View>
                <Text style={styles.hint}>{nomName} spots each food and estimates portions. You review everything before it's logged.</Text>
              </View>
            )}
            {/* viewfinder corners (decorative) */}
            {([styles.cornerTL, styles.cornerTR, styles.cornerBL, styles.cornerBR] as const).map((c, i) => <View key={i} pointerEvents="none" style={[styles.corner, c]} />)}
            {analyzing && (
              <View style={[styles.overlay, { backgroundColor: colors.surface + "F0" }]} testID="scan-analyzing">
                <BuddyAvatar nom={nomMood("energetic", "bounce", ["sparkles"])} equipped={user?.buddy?.equipped} size={96} showBackground={false} />
                <Text style={styles.overlayText}>{nomName} is checking your meal…</Text>
                <View style={styles.dots}>{[0, 1, 2].map(i => <View key={i} style={[styles.dot, { opacity: 0.35 + i * 0.3 }]} />)}</View>
              </View>
            )}
          </View>
        )}

        {!result && (
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <Button title="Camera" icon="camera" onPress={() => pickImage("camera")} disabled={analyzing} style={{ flex: 1 }} testID="pick-camera" />
            <Button title="Photos" icon="images-outline" variant="secondary" onPress={() => pickImage("library")} disabled={analyzing} style={{ flex: 1 }} testID="pick-library" />
          </View>
        )}
        {permDenied && (
          <Card style={{ alignItems: "center", gap: spacing.md }}>
            <Text style={styles.hint}>Allow camera or photo access in Settings so {nomName} can see your meal.</Text>
            <Button title="Open Settings" size="sm" variant="secondary" onPress={() => Linking.openSettings()} style={{ paddingHorizontal: spacing.xl }} />
          </Card>
        )}

        {error && (
          <Card style={error.status === 402 && !isPremium ? undefined : { padding: 0 }}>
            {error.status === 402 && !isPremium ? (
              <View style={{ alignItems: "center", gap: spacing.sm }}>
                <PremiumBadge />
                <Text style={styles.errTitle}>You've used today's free AI logs</Text>
                <Text style={styles.hint}>Photo and Describe share {usage?.limit ?? 3} free AI logs a day. Barcode and search are always free.</Text>
                <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.xs }}>
                  <Button title="Try Premium" onPress={() => router.push("/paywall")} size="sm" />
                  <Button title="Scan barcode" variant="secondary" size="sm" onPress={() => router.replace(withDate("/barcode"))} />
                </View>
              </View>
            ) : (
              <ErrorState title={`${nomName} couldn't read this photo`} message={error.msg} onRetry={() => pickImage("camera")} retryTitle="Retake" secondaryTitle="Search instead" onSecondary={() => router.replace(withDate("/search"))} />
            )}
          </Card>
        )}

        {result && (
          <View style={{ gap: spacing.md }} testID="scan-result">
            {imageUri && <Image source={{ uri: imageUri }} style={styles.resultImg} />}
            {result.items.length === 0 && <EmptyState icon="image-outline" title="No food spotted" message="Add what you ate below, or start over with a clearer photo." compact />}
            {!isPremium && <Text style={styles.hint} testID="scan-refund-hint">Not right? Start over and you get this free scan back.</Text>}
            <ConfirmItems title={result.title} items={result.items} meal={mealParam ?? result.meal} imagePath={result.image_path} scanId={result.scan_id} source="photo" loggedDate={date} onDone={finish} onCancel={startOver} />
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  preview: { backgroundColor: colors.surfaceSecondary, borderRadius: radius.xl, height: 300, overflow: "hidden", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border, ...shadow.card },
  previewImg: { width: "100%", height: "100%", resizeMode: "cover" },
  resultImg: { width: "100%", height: 180, borderRadius: radius.xl, resizeMode: "cover" },
  placeholder: { alignItems: "center", gap: spacing.md, padding: spacing.xl },
  lens: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center" },
  corner: { position: "absolute", width: 26, height: 26, borderColor: colors.brandPrimary, opacity: 0.9 },
  cornerTL: { top: 10, left: 10, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 8 },
  cornerTR: { top: 10, right: 10, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 8 },
  cornerBL: { bottom: 10, left: 10, borderBottomWidth: 3, borderLeftWidth: 3, borderBottomLeftRadius: 8 },
  cornerBR: { bottom: 10, right: 10, borderBottomWidth: 3, borderRightWidth: 3, borderBottomRightRadius: 8 },
  hint: { color: colors.textSecondary, textAlign: "center", fontSize: fontSize.sm, lineHeight: 20 },
  overlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: spacing.md },
  overlayText: { fontWeight: "800", color: colors.onSurface, fontSize: fontSize.md },
  dots: { flexDirection: "row", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.brandPrimary },
  errTitle: { fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface, textAlign: "center" },
});

// Longest side at most 1600 px, JPEG at 70%: well under the upload limit and still sharp enough for the AI.
async function shrinkPhoto(uri: string, width?: number, height?: number): Promise<string | null> {
  try {
    const ctx = ImageManipulator.manipulate(uri);
    const longest = Math.max(width ?? 0, height ?? 0);
    if (!longest || longest > 1600) ctx.resize((width ?? 0) >= (height ?? 0) ? { width: 1600 } : { height: 1600 });
    const image = await ctx.renderAsync();
    const out = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.7, base64: true });
    return out.base64 ?? null;
  } catch { return null; }
}
