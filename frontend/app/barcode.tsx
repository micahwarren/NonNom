import React, { useEffect, useRef, useState } from "react";
import { Linking, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { api, DbFood, Meal } from "@/src/api";
import { Button, Card, ErrorState, Icon } from "@/src/ui";
import { DbFoodSheet } from "@/src/food-components";
import { ManualSheet, addingTo } from "./search";
import { track } from "@/src/analytics";

type Status = "idle" | "looking" | "found" | "notfound" | "error";

// Camera-first scanner. Full-screen native preview (no letterboxing/crop → native sharpness), continuous autofocus
// (expo-camera's default; `autofocus="on"` is single-shot-and-lock on iOS and is deliberately NOT used), dimmed mask
// around a clear target window, and only essential controls: close, flashlight, optional 1.5× zoom.
export default function BarcodeScreen() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { date, meal: mealParam } = useLocalSearchParams<{ date?: string; meal?: Meal }>(); // set when adding to another day / a chosen meal
  const withDate = (pathname: string) => (date || mealParam ? { pathname, params: { ...(date ? { date } : {}), ...(mealParam ? { meal: mealParam } : {}) } } : pathname) as any;
  const target = addingTo(mealParam, date);
  const insets = useSafeAreaInsets();
  const { width: sw, height: sh } = useWindowDimensions();
  const win = { w: Math.round(sw * 0.82), h: Math.round(sh * 0.26) };  // explicit px so the mask is identical on every platform
  const [permission, requestPermission] = useCameraPermissions();
  const [status, setStatus] = useState<Status>("idle");
  const [product, setProduct] = useState<DbFood | null>(null);
  const [errMsg, setErrMsg] = useState("");
  const [manual, setManual] = useState(false);
  const lastCode = useRef<string | null>(null);
  const [torch, setTorch] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => { if (permission && !permission.granted && permission.canAskAgain) requestPermission(); }, [permission?.granted]);

  async function lookup(raw: string) {
    const code = raw.replace(/\D/g, "");
    // Scanners fire many frames per second: one lookup per code until reset, no cooldown on failure.
    if (status === "looking" || lastCode.current === code || code.length < 6) return;
    lastCode.current = code;
    setStatus("looking");
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    try {
      const r = await api.barcode(code);
      track("barcode_scanned", { found: true });
      setProduct(r.product); setStatus("found");
    } catch (e: any) {
      track("barcode_scanned", { found: false });
      if (e.status === 404) setStatus("notfound"); else { setErrMsg(e.message); setStatus("error"); }
    }
  }
  function reset() { lastCode.current = null; setProduct(null); setStatus("idle"); }
  // Sheet first, screen second — see search.tsx loggedFromSheet.
  function loggedFromSheet() { reset(); setManual(false); setTimeout(() => router.back(), 320); }

  const cameraOk = permission?.granted && Platform.OS !== "web";
  const topPad = Math.max(insets.top, spacing.md);

  return (
    <View style={styles.root} testID="barcode-screen">
      {cameraOk ? (
        <CameraView style={StyleSheet.absoluteFill} facing="back" enableTorch={torch} zoom={zoomed ? 0.15 : 0}
          barcodeScannerSettings={{ barcodeTypes: ["ean13", "ean8", "upc_a", "upc_e", "code128", "code39", "code93", "itf14", "codabar"] }}
          onBarcodeScanned={status === "idle" ? r => lookup(r.data) : undefined} />
      ) : (
        <View style={styles.noCam}>
          <Icon name="camera-outline" size={40} color={colors.onSurfaceInverse} />
          {Platform.OS === "web" ? <Text style={styles.noCamText}>Barcode scanning uses the phone camera.</Text>
            : permission && !permission.granted ? (
              <>
                <Text style={styles.noCamText}>Allow camera access to scan packaged foods.</Text>
                {permission.canAskAgain ? <Button title="Allow camera" onPress={requestPermission} size="sm" testID="barcode-allow" /> : <Button title="Open Settings" onPress={() => Linking.openSettings()} size="sm" />}
              </>
            ) : null}
        </View>
      )}

      {/* Dimmed mask with a clear target window; the frame corners pulse brand colour while looking up. */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <View style={styles.maskRow} />
        <View style={[styles.maskMid, { height: win.h }]}>
          <View style={styles.maskSide} />
          <View style={[styles.window, { width: win.w, height: win.h }]} testID="barcode-frame">
            {CORNERS.map(c => <View key={c.key} style={[styles.corner, c.style, status === "looking" && { borderColor: colors.onSurfaceInverse }]} />)}
            <View style={styles.scanLine} />
          </View>
          <View style={styles.maskSide} />
        </View>
        <View style={styles.maskRow} />
      </View>

      <View style={[styles.topBar, { top: topPad }]}>
        <Pressable onPress={() => router.back()} style={styles.circleBtn} accessibilityRole="button" accessibilityLabel="Close scanner" hitSlop={8} testID="barcode-close">
          <Icon name="close" size={22} color={colors.onSurfaceInverse} />
        </Pressable>
        {!!target && <View style={styles.targetPill} testID="barcode-target"><Text style={styles.targetText} numberOfLines={1}>{target}</Text></View>}
        {cameraOk && (
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <Pressable onPress={() => setZoomed(z => !z)} style={[styles.circleBtn, zoomed && styles.circleBtnOn]} accessibilityRole="button" accessibilityLabel={zoomed ? "Zoom out" : "Zoom in"} testID="barcode-zoom">
              <Text style={[styles.zoomText, zoomed && { color: colors.onBrandPrimary }]}>{zoomed ? "1.5×" : "1×"}</Text>
            </Pressable>
            <Pressable onPress={() => setTorch(t => !t)} style={[styles.circleBtn, torch && styles.circleBtnOn]} accessibilityRole="button" accessibilityLabel={torch ? "Turn flashlight off" : "Turn flashlight on"} testID="barcode-torch">
              <Icon name={torch ? "flash" : "flash-off-outline"} size={20} color={torch ? colors.onBrandPrimary : colors.onSurfaceInverse} />
            </Pressable>
          </View>
        )}
      </View>

      {(status === "notfound" || status === "error") && (
        <View style={[styles.resultDock, { paddingBottom: Math.max(insets.bottom, spacing.lg) }]}>
          <Card>
            {status === "notfound" ? (
              <>
                <ErrorState title="Product not found" message="Search by name, enter it from the label, or snap a photo." onRetry={reset} retryTitle="Scan again" />
                <View style={{ flexDirection: "row", gap: spacing.sm }}>
                  <Button title="Search" variant="secondary" size="sm" onPress={() => router.replace(withDate("/search"))} style={{ flex: 1 }} />
                  <Button title="Enter manually" variant="secondary" size="sm" onPress={() => setManual(true)} style={{ flex: 1 }} testID="barcode-manual" />
                  <Button title="Photo" variant="secondary" size="sm" onPress={() => router.replace(withDate("/scan"))} style={{ flex: 1 }} />
                </View>
              </>
            ) : <ErrorState title="Lookup failed" message={errMsg} onRetry={reset} retryTitle="Scan again" secondaryTitle="Enter manually" onSecondary={() => setManual(true)} />}
          </Card>
        </View>
      )}

      <DbFoodSheet food={status === "found" ? product : null} onClose={reset} onLogged={loggedFromSheet} source="barcode" loggedDate={date} />
      <ManualSheet visible={manual} onClose={() => setManual(false)} meal={mealParam} onLogged={loggedFromSheet} loggedDate={date} />
    </View>
  );
}

const MASK = "rgba(0,0,0,0.45)";
const CR = radius.md;
// Four L-shaped corner brackets; explicit per-corner styles (no undefined overrides) so web and native agree.
const CORNERS = [
  { key: "tl", style: { top: -2, left: -2, borderTopWidth: 4, borderLeftWidth: 4, borderTopLeftRadius: CR } },
  { key: "tr", style: { top: -2, right: -2, borderTopWidth: 4, borderRightWidth: 4, borderTopRightRadius: CR } },
  { key: "bl", style: { bottom: -2, left: -2, borderBottomWidth: 4, borderLeftWidth: 4, borderBottomLeftRadius: CR } },
  { key: "br", style: { bottom: -2, right: -2, borderBottomWidth: 4, borderRightWidth: 4, borderBottomRightRadius: CR } },
] as const;
const createStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surfaceInverse },
  noCam: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: spacing.md, padding: spacing.xl },
  noCamText: { color: colors.onSurfaceInverse, textAlign: "center", fontSize: fontSize.sm, opacity: 0.85, lineHeight: 20 },
  maskRow: { flex: 1, backgroundColor: MASK },
  maskMid: { flexDirection: "row" },
  maskSide: { flex: 1, backgroundColor: MASK },
  window: {},
  corner: { position: "absolute", width: 34, height: 34, borderColor: colors.brandPrimary },
  scanLine: { position: "absolute", left: spacing.md, right: spacing.md, top: "50%", height: 2, backgroundColor: colors.brandPrimary, opacity: 0.55, borderRadius: 1 },
  topBar: { position: "absolute", left: spacing.lg, right: spacing.lg, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  circleBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center" },
  circleBtnOn: { backgroundColor: colors.brandPrimary },
  targetPill: { flexShrink: 1, marginHorizontal: spacing.sm, backgroundColor: "rgba(0,0,0,0.45)", borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: 6 },
  targetText: { color: colors.onSurfaceInverse, fontWeight: "700", fontSize: fontSize.xs },
  zoomText: { fontWeight: "900", color: colors.onSurfaceInverse, fontSize: fontSize.sm },
  resultDock: { position: "absolute", left: spacing.lg, right: spacing.lg, bottom: 0 },
});
