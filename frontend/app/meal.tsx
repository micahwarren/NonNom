// Edit an AI-logged meal after it's been saved: rename, fix ingredients (by hand or by telling Nom), move, re-log, delete.
import React, { useEffect, useState } from "react";
import { Image, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { api, FoodEntry, Meal, fileUrl } from "@/src/api";
import { useAuthToken } from "@/src/auth-context";
import { Button, ErrorState, Field, Icon, LoadingState, MealPicker, ScreenHeader, useToast } from "@/src/ui";
import { AiItemsEditor, ConfirmAiItem, MacroLine, aiTotals, toAiItems, toConfirmItems } from "@/src/food-components";
import { track } from "@/src/analytics";

export default function MealScreen() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const toast = useToast();
  const token = useAuthToken();
  // date: the day the Log tab was showing (absent = today). "Log again" copies the meal onto that day.
  const { id, date } = useLocalSearchParams<{ id: string; date?: string }>();
  const [entry, setEntry] = useState<FoodEntry | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [items, setItems] = useState<ConfirmAiItem[]>([]);
  const [meal, setMeal] = useState<Meal>("lunch");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!id) return;
    api.food(id).then(e => { setEntry(e); setTitle(e.name); setMeal(e.meal); setItems(toConfirmItems(e.ingredients ?? [])); }).catch(e => setErr(e.message));
  }, [id]);

  const goBack = () => router.canGoBack() ? router.back() : router.replace("/(tabs)/log");
  const totals = aiTotals(items);
  const dirty = !!entry && (title.trim() !== entry.name || meal !== entry.meal || JSON.stringify(toAiItems(items)) !== JSON.stringify(toAiItems(toConfirmItems(entry.ingredients ?? []))));

  async function save() {
    if (!entry) return;
    if (!items.length) return toast.show("Keep at least one ingredient, or delete the meal instead.", { icon: "alert-circle" });
    if (!title.trim()) return toast.show("Give this meal a name", { icon: "alert-circle" });
    setBusy(true);
    try {
      await api.editFood(entry.id, { name: title.trim(), meal, ingredients: toAiItems(items) });
      track("meal_edited", { ingredients: items.length });
      toast.show("Meal updated");
      goBack();
    } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  async function del() {
    if (!entry) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setBusy(true);
    try { await api.deleteFood(entry.id); toast.show("Meal removed"); goBack(); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  async function dup() {
    if (!entry) return;
    setBusy(true);
    try { await api.duplicateFood(entry.id, meal, date || undefined); track("meal_logged", { source: "duplicate" }); toast.show("Logged again"); goBack(); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Edit meal" onBack={goBack} close subtitle={entry?.data_source === "ai_estimate" ? "AI estimate" : undefined} />
      <ScrollView contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled" testID="meal-scroll">
        {err ? <ErrorState message={err} onRetry={goBack} /> : !entry ? <LoadingState rows={4} /> : (
          <>
            {entry.image_path ? <Image source={{ uri: fileUrl(entry.image_path, token) }} style={styles.photo} accessibilityIgnoresInvertColors testID="meal-photo" /> : null}
            <View style={styles.banner}><Icon name="sparkles" size={14} color={colors.protein} /><Text style={styles.bannerText}>{entry.user_corrected ? "You've corrected this meal. Your values are kept and never overwritten by AI." : "Tap an ingredient to edit it, or tell Nom what's wrong and it'll re-estimate."}</Text></View>
            <Field label="Meal name" value={title} onChangeText={setTitle} maxLength={120} testID="meal-title" />
            <Text style={styles.label}>Ingredients</Text>
            <AiItemsEditor items={items} onChange={setItems} onTitle={setTitle} scanId={entry.scan_id} source="meal_edit" disabled={busy} testIDPrefix="meal" />
            <View style={styles.totalCard}>
              <Text style={styles.totalLabel}>Meal total</Text>
              <Text style={styles.totalCal} testID="meal-total">{Math.round(totals.cal)} kcal</Text>
              <MacroLine p={totals.p} c={totals.c} f={totals.f} size={fontSize.sm} />
            </View>
            <Text style={styles.label}>Meal</Text>
            <MealPicker value={meal} onChange={setMeal} />
            <View style={{ height: spacing.sm }} />
            <Button title="Save changes" onPress={save} loading={busy} disabled={!dirty} size="lg" testID="meal-save" />
            <View style={{ flexDirection: "row", gap: spacing.sm }}>
              <Button title="Log again" icon="copy-outline" variant="secondary" onPress={dup} disabled={busy} style={{ flex: 1 }} testID="meal-duplicate" />
              <Button title={confirmDelete ? "Tap to confirm" : "Delete"} icon="trash-outline" variant={confirmDelete ? "danger" : "ghost"} onPress={del} disabled={busy} style={{ flex: 1 }} testID="meal-delete" />
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  wrap: { padding: spacing.lg, paddingBottom: spacing.xxxl, gap: spacing.md },
  photo: { width: "100%", height: 180, borderRadius: radius.xl, resizeMode: "cover", backgroundColor: colors.skeleton },
  banner: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.protein + "14", padding: spacing.sm, borderRadius: radius.md },
  bannerText: { fontSize: fontSize.xs, fontWeight: "700", color: colors.protein, flex: 1 },
  label: { fontSize: fontSize.sm, fontWeight: "700", color: colors.onSurface, marginTop: spacing.xs },
  totalCard: { backgroundColor: colors.surfaceTertiary, borderRadius: radius.lg, padding: spacing.lg, gap: 2 },
  totalLabel: { fontSize: fontSize.xs, fontWeight: "800", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.5 },
  totalCal: { fontSize: fontSize.xxl, fontWeight: "800", color: colors.onSurface },
});
