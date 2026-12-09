// Global "Add" bottom sheet (center tab button) + water quick-add helper.
import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "./theme";
import { Icon, IconName, Sheet, useToast } from "./ui";
import { api, Meal } from "./api";
import { track } from "./analytics";

// viewDate: the day the Log tab is showing (YYYY-MM-DD), or null for today. While set, everything added from the
// sheet goes to that day. open({ meal }) preselects a meal (the "Add Food" button under a meal).
type OpenOpts = { meal?: Meal };
type Ctx = { open: (opts?: OpenOpts) => void; close: () => void; setViewDate: (date: string | null) => void };
const AddSheetCtx = createContext<Ctx>({ open: () => {}, close: () => {}, setViewDate: () => {} });
const FOOD_KEYS = new Set(["photo", "barcode", "search", "describe", "saved"]);
const MEAL_LABEL: Record<Meal, string> = { breakfast: "breakfast", lunch: "lunch", dinner: "dinner", snacks: "snacks" };
const dayLabel = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });

const actions = (colors: ThemeColors): { key: string; title: string; sub: string; icon: IconName; route?: string; color: string }[] => [
  { key: "photo", title: "Snap a Photo", sub: "Nom works out what's on the plate", icon: "camera", route: "/scan", color: colors.brandPrimary },
  { key: "describe", title: "Describe It", sub: "Type or say what you ate", icon: "chatbubble-ellipses", route: "/describe", color: colors.carbs },
  { key: "barcode", title: "Scan a Barcode", sub: "Packaged foods", icon: "barcode", route: "/barcode", color: colors.onSurface },
  { key: "search", title: "Search", sub: "Groceries, restaurants and brands", icon: "search", route: "/search", color: colors.protein },
  { key: "water", title: "Water", sub: "250 mL per cup", icon: "water", color: colors.water },
  { key: "weight", title: "Weight", sub: "Keep your trend up to date", icon: "scale", route: "/weight", color: colors.fat },
  { key: "exercise", title: "Exercise", sub: "Activity and calories burned", icon: "walk", route: "/exercise", color: colors.success },
  { key: "saved", title: "Saved Meals", sub: "Your favorites, one tap away", icon: "bookmark", route: "/saved", color: colors.premium },
];

export function AddSheetProvider({ children }: { children: React.ReactNode }) {
  const { colors, styles } = useThemeStyles(createStyles);
  const [visible, setVisible] = useState(false);
  const [waterMode, setWaterMode] = useState(false);
  const router = useRouter();
  const toast = useToast();
  const [viewDate, setViewDate] = useState<string | null>(null);
  const [meal, setMeal] = useState<Meal | null>(null);
  const open = useCallback((opts?: OpenOpts) => { setWaterMode(false); setMeal(opts?.meal ?? null); setVisible(true); }, []);
  const close = useCallback(() => setVisible(false), []);
  const value = useMemo(() => ({ open, close, setViewDate }), [open, close]);

  async function addWater(ml: number) {
    close();
    const cups = Math.abs(ml) / 250, cupWord = `${cups} ${cups === 1 ? "cup" : "cups"}`;
    try {
      if (ml < 0) { await api.removeWater(-ml, viewDate ?? undefined); track("water_removed", { ml: -ml }); return; }  // quiet correction: no toast
      const r = await api.logWater(ml, viewDate ?? undefined);
      track("water_logged", { ml });
      toast.show(`Added ${cupWord} of water (${ml} mL)`, { icon: "water", actionTitle: "Undo", onAction: () => api.undoWater(r.id).catch(() => {}) });
    } catch (e: any) { toast.show(e.message ?? "Couldn't log water", { icon: "alert-circle" }); }
  }

  // Close the sheet first, then open the screen once its fade-out is underway — presenting a native modal while the
  // RN <Modal> is still dismissing is what makes taps feel laggy (and, on iOS, can leave the stack half-transitioned).
  function go(route: string, params: Record<string, string>) {
    close();
    const target = Object.keys(params).length ? { pathname: route, params } : route;
    setTimeout(() => router.push(target as any), 180);
  }

  return (
    <AddSheetCtx.Provider value={value}>
      {children}
      <Sheet visible={visible} onClose={close} title={waterMode ? "Add water" : meal ? `Add to ${MEAL_LABEL[meal]}${viewDate ? ` · ${dayLabel(viewDate)}` : ""}` : viewDate ? `Add to ${dayLabel(viewDate)}` : "What would you like to log?"} testID="add-log-sheet">
        {waterMode ? (
          <View style={{ gap: spacing.sm, paddingBottom: spacing.sm }}>
            <View style={styles.waterRow}>
              {[250, 500, 750].map(ml => (
                <Pressable key={ml} testID={`sheet-water-${ml}`} onPress={() => addWater(ml)} style={({ pressed }) => [styles.waterBtn, pressed && { opacity: 0.8 }]} accessibilityRole="button" accessibilityLabel={`Add ${ml} milliliters`}>
                  <Icon name="water" size={18} color={colors.water} />
                  <Text style={styles.waterText}>+ {ml / 250} {ml === 250 ? "cup" : "cups"}</Text>
                </Pressable>
              ))}
            </View>
            <Pressable testID="sheet-water-remove" onPress={() => addWater(-250)} style={({ pressed }) => [styles.waterRemove, pressed && { opacity: 0.8 }]} accessibilityRole="button" accessibilityLabel="Remove 250 milliliters">
              <Icon name="remove-circle-outline" size={18} color={colors.textSecondary} />
              <Text style={styles.waterRemoveText}>Remove 1 cup (added too much?)</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.grid}>
            {actions(colors).filter(a => !meal || FOOD_KEYS.has(a.key)).map(a => (
              <Pressable key={a.key} testID={`add-${a.key}`} accessibilityRole="button" accessibilityLabel={a.title}
                onPress={() => { if (a.key === "water") { setWaterMode(true); return; } if (!a.route) return;
                  const params: Record<string, string> = {};
                  if (viewDate) params.date = viewDate;
                  if (meal && FOOD_KEYS.has(a.key)) params.meal = meal;
                  go(a.route, params); }}
                style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.surfaceTertiary }]}>
                <View style={[styles.actionIcon, { backgroundColor: a.color + "1F" }]}><Icon name={a.icon} size={22} color={a.color} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.actionTitle}>{a.title}</Text>
                  <Text style={styles.actionSub}>{a.sub}</Text>
                </View>
                <Icon name="chevron-forward" size={16} color={colors.muted} />
              </Pressable>
            ))}
          </View>
        )}
      </Sheet>
    </AddSheetCtx.Provider>
  );
}

export const useAddSheet = () => useContext(AddSheetCtx);

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  grid: { gap: 2 },
  action: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: 10, paddingHorizontal: spacing.sm, borderRadius: radius.md, minHeight: 56 },
  actionIcon: { width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  actionTitle: { fontSize: fontSize.md, fontWeight: "700", color: colors.onSurface },
  actionSub: { fontSize: fontSize.xs, color: colors.textSecondary, marginTop: 1 },
  waterRow: { flexDirection: "row", gap: spacing.sm },
  waterBtn: { flex: 1, height: 64, borderRadius: radius.md, backgroundColor: colors.water + "18", alignItems: "center", justifyContent: "center", gap: 4 },
  waterText: { fontWeight: "800", color: colors.onSurface },
  waterRemove: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.xs, minHeight: 44, borderRadius: radius.md, backgroundColor: colors.surfaceTertiary },
  waterRemoveText: { fontWeight: "700", color: colors.textSecondary, fontSize: fontSize.sm },
});
