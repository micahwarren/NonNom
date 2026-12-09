import React, { useEffect, useState } from "react";
import { Image, Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { useThemeStyles, ThemeColors, fontSize, radius, shadow, spacing } from "@/src/theme";
import { AiItem, api, Meal } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { BuddyAvatar } from "@/src/buddy";
import { Button, Card, ErrorState, Icon, PremiumBadge, ScreenHeader, useToast } from "@/src/ui";
import { ConfirmItems } from "@/src/food-components";
import { track } from "@/src/analytics";
import { AiLogsMeter } from "@/src/ai-meter";
import { NomRow, nomMood } from "@/src/launch-ui";

export default function Scan() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { user, isPremium } = useAuth();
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
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], allowsEditing: true, quality: 0.9 };
    const res = source === "camera" ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (res.canceled || !res.assets?.[0]) return;
    const asset = res.assets[0];
    setImageUri(asset.uri);
    setAnalyzing(true); track("ai_scan_started");
    try {
      // A 12 MP camera shot is 3–6 MB of base64 — the slow part on cellular. 1024 px is plenty for food recognition,
      // uploads in a fraction of the time and the model answers faster on the smaller image.
      const w = asset.width ?? 0, h = asset.height ?? 0;
      const actions = Math.max(w, h) > 1024 ? [{ resize: w >= h ? { width: 1024 } : { height: 1024 } }] : [];
      const shrunk = await manipulateAsync(asset.uri, actions, { compress: 0.75, format: SaveFormat.JPEG, base64: true });
      if (!shrunk.base64) return setError({ msg: "Couldn't read the image data.", status: 0 });
      const r = await api.analyzePhoto(shrunk.base64);
      track("ai_scan_completed", { items: r.items.length });
      setResult({ scan_id: r.scan_id, title: r.title, items: r.items, meal: r.suggested_meal, image_path: r.image_path, confidence: r.confidence });
    } catch (e: any) { setError({ msg: e.message ?? "Buddy couldn't recognize this meal.", status: e.status ?? 0 }); } finally { setAnalyzing(false); }
  }

  async function startOver() {
    if (!result) return;
    const refunded = await api.discardPhoto(result.scan_id);
    setUsage(refunded.usage);
    setResult(null); setImageUri(null); setError(null);
    toast.show(isPremium ? "Unused scan discarded" : "Your unused free scan has been returned", { icon: "refresh" });
  }

  // Nom's cosmetic commentary on the current moment.
  const nom = error ? nomMood("sad", "slow_idle") : analyzing ? nomMood("energetic", "bounce", ["sparkles"]) : result ? nomMood("joyful", "celebrate") : nomMood("hungry", "idle", ["food_cue"]);
  const line = error ? "That one stumped me. Want to try another angle?" : analyzing ? "Ooh, let me look… guessing portions now." : result ? `Here's what I spotted — tweak anything, then log it.` : "Show me your plate! I'll guess, you confirm.";

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Scan Meal" onBack={() => router.back()} close subtitle="AI estimate" />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxxl, gap: spacing.md }} keyboardShouldPersistTaps="handled">
        <NomRow nom={nom} line={line} equipped={user?.buddy?.equipped} testID="scan-nom" />
        {!isPremium && usage && usage.limit != null && <AiLogsMeter used={usage.used} limit={usage.limit} sharedWith="Describe" testID="scan-limit" />}

        {!result && (
          <View style={styles.preview}>
            {imageUri ? <Image source={{ uri: imageUri }} style={styles.previewImg} /> : (
              <View style={styles.placeholder}>
                <View style={styles.lens}><Icon name="camera-outline" size={34} color={colors.brandPrimary} /></View>
                <Text style={styles.hint}>Snap or upload a photo. Buddy identifies the foods and estimates portions, and you confirm before anything is logged.</Text>
              </View>
            )}
            {/* viewfinder corners (decorative) */}
            {([styles.cornerTL, styles.cornerTR, styles.cornerBL, styles.cornerBR] as const).map((c, i) => <View key={i} pointerEvents="none" style={[styles.corner, c]} />)}
            {analyzing && (
              <View style={[styles.overlay, { backgroundColor: colors.surface + "F0" }]} testID="scan-analyzing">
                <BuddyAvatar nom={nomMood("energetic", "bounce", ["sparkles"])} equipped={user?.buddy?.equipped} size={96} showBackground={false} />
                <Text style={styles.overlayText}>Buddy is checking your meal…</Text>
                <View style={styles.dots}>{[0, 1, 2].map(i => <View key={i} style={[styles.dot, { opacity: 0.35 + i * 0.3 }]} />)}</View>
              </View>
            )}
          </View>
        )}

        {!result && (
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <Button title="Camera" icon="camera" onPress={() => pickImage("camera")} disabled={analyzing} style={{ flex: 1 }} testID="pick-camera" />
            <Button title="Gallery" icon="images-outline" variant="secondary" onPress={() => pickImage("library")} disabled={analyzing} style={{ flex: 1 }} testID="pick-library" />
          </View>
        )}
        {permDenied && (
          <Card><Text style={styles.hint}>Camera and photo access let Buddy see your meal. You can enable it in Settings.</Text><Button title="Open Settings" size="sm" variant="secondary" onPress={() => Linking.openSettings()} style={{ marginTop: spacing.sm }} /></Card>
        )}

        {error && (
          <Card>
            {error.status === 402 && !isPremium ? (
              <View style={{ alignItems: "center", gap: spacing.sm }}>
                <PremiumBadge />
                <Text style={styles.errTitle}>Nom used today's free AI logs</Text>
                <Text style={styles.hint}>Scan and Describe Meal share 3 free AI logs a day. Search and barcode logging stay free and unlimited — or go Premium for more AI logging.</Text>
                <View style={{ flexDirection: "row", gap: spacing.sm }}>
                  <Button title="Try Premium" onPress={() => router.push("/paywall")} size="sm" />
                  <Button title="Scan barcode" variant="secondary" size="sm" onPress={() => router.replace("/barcode")} />
                </View>
              </View>
            ) : (
              <ErrorState title="Buddy couldn't recognize this meal." message={error.msg} onRetry={() => pickImage("camera")} secondaryTitle="Enter manually" onSecondary={() => router.replace("/search")} />
            )}
          </Card>
        )}

        {result && (
          <View style={{ gap: spacing.md }} testID="scan-result">
            {imageUri && <Image source={{ uri: imageUri }} style={styles.resultImg} />}
            {result.items.length === 0 && <ErrorState title="No food detected" message="Try a clearer photo, or add items below." />}
            {!isPremium && <Text style={styles.hint} testID="scan-refund-hint">Start over without logging to get this free scan back.</Text>}
            <ConfirmItems title={result.title} items={result.items} meal={result.meal} imagePath={result.image_path} scanId={result.scan_id} source="photo" onDone={() => router.dismissTo("/(tabs)/log")} onCancel={startOver} />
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
