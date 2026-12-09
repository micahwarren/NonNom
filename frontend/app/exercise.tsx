// AI-assisted exercise logger. The AI only interprets the sentence (activity / intensity / duration / distance); calories are
// computed server-side as MET × body weight × hours from the Compendium of Physical Activities, and every value is editable
// before and after logging. Estimates are labelled as estimates throughout.
import React, { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, Switch } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { api, ExerciseActivity, ExerciseEntry, ExerciseLevel, ExerciseParse } from "@/src/api";
import { Button, Card, Chip, ErrorState, Field, Icon, ScreenHeader, Sheet, useToast } from "@/src/ui";
import { track } from "@/src/analytics";
import { useAuth } from "@/src/auth-context";
import { dayName, weightToKg, weightValue } from "@/src/units";

const EXAMPLES = ["Ran 3 miles in 25 minutes", "Walked for 45 minutes at a moderate pace", "Lifted weights for an hour", "Played basketball for 90 minutes"];

type Draft = { activity: string; activity_key: string; intensity: string | null; duration: string; calories: string; details: string; levels: ExerciseLevel[]; met: number; assumptions: string[]; source: "ai" | "manual"; caloriesTouched: boolean; noEstimate: boolean };

export default function ExerciseScreen() {
  const { colors, styles } = useThemeStyles(createStyles);
  const router = useRouter();
  const { date } = useLocalSearchParams<{ date?: string }>(); // set when adding to another day (YYYY-MM-DD)
  const toast = useToast();
  const { isPremium, user, setUser } = useAuth();
  const units = user?.profile?.units ?? "imperial";
  const unitLabel = units === "metric" ? "kg" : "lb";
  const [weightInput, setWeightInput] = useState("");
  const adds = user?.exercise_adds_calories === true;
  async function toggleBudget(v: boolean) {
    try { setUser(await api.updateMe({ exercise_adds_calories: v })); toast.show(v ? "Exercise calories now raise your daily goal" : "Exercise tracked without changing your goal", { icon: "walk" }); }
    catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); }
  }
  // Shown on the entry screen AND the confirm screen so it's always obvious what logging exercise does to your food budget.
  const budgetBox = (
        <View style={styles.budgetBox} testID="exercise-budget-mode">
          <View style={{ flex: 1 }}>
            <Text style={styles.budgetTitle}>{adds ? "Adds to your food budget" : "Tracked only. Food budget unchanged"}</Text>
            <Text style={styles.hint}>{adds ? "Estimated burn is added to that day's calories. You don't need to eat it all back." : "Your calorie goal stays the same. The burn is still logged, shown, and counts toward achievements."}</Text>
          </View>
          <Switch value={adds} onValueChange={toggleBudget} trackColor={{ true: colors.brandPrimary, false: colors.border }} accessibilityLabel="Add exercise calories to daily goal" testID="exercise-budget-switch" />
        </View>
  );
  const [savingWeight, setSavingWeight] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ msg: string; status: number } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [catalog, setCatalog] = useState<ExerciseActivity[]>([]);
  const [manual, setManual] = useState(false);
  const [today, setToday] = useState<ExerciseEntry[]>([]);
  const [editing, setEditing] = useState<ExerciseEntry | null>(null);
  const hasWeight = !!user?.profile?.weight_kg;

  const loadToday = useCallback(() => { api.exerciseList(date || undefined).then(r => setToday(r.items)).catch(() => {}); }, [date]);
  useEffect(() => { loadToday(); api.exerciseCatalog().then(r => setCatalog(r.activities)).catch(() => {}); }, [loadToday]);
  useEffect(() => { if (isPremium) setError(p => (p?.status === 402 ? null : p)); }, [isPremium]);

  async function parse() {
    if (text.trim().length < 3) return;
    setBusy(true); setError(null);
    try {
      const r: ExerciseParse = await api.parseExercise(text.trim());
      track("exercise_ai_parsed", { activity: r.activity_key, needs_duration: r.needs_duration });
      setDraft({ activity: r.activity, activity_key: r.activity_key, intensity: r.intensity, duration: r.duration_min ? String(r.duration_min) : "", calories: r.calories_burned != null ? String(r.calories_burned) : "", details: r.details, levels: r.levels, met: r.met, assumptions: r.assumptions, source: "ai", caloriesTouched: false, noEstimate: false });
      if (r.needs_duration) toast.show("How long did you go? Add the duration to get an estimate.", { icon: "time-outline" });
    } catch (e: any) { setError({ msg: e.message, status: e.status ?? 0 }); } finally { setBusy(false); }
  }

  function startManual(a: ExerciseActivity) {
    setDraft({ activity: a.name, activity_key: a.key, intensity: a.default, duration: "30", calories: "", details: "", levels: a.levels, met: a.levels.find(l => l.key === a.default)?.met ?? 5, assumptions: [], source: "manual", caloriesTouched: false, noEstimate: false });
    setManual(false);
  }

  // Deterministic re-estimate whenever duration/intensity change (unless the user typed their own calories).
  useEffect(() => {
    if (!draft || draft.caloriesTouched || !hasWeight) return;
    const d = parseInt(draft.duration, 10);
    if (!d || d < 1) { setDraft(x => (x ? { ...x, calories: "" } : x)); return; }
    let cancelled = false;
    api.estimateExercise(draft.activity_key, draft.intensity, Math.min(d, 600)).then(r => { if (!cancelled) setDraft(x => (x && !x.caloriesTouched ? { ...x, calories: r.calories_burned != null ? String(r.calories_burned) : "", met: r.met } : x)); }).catch(() => {});
    return () => { cancelled = true; };
  }, [draft?.duration, draft?.intensity, draft?.activity_key, draft?.caloriesTouched, hasWeight]);

  // Weight is required for a personalised MET estimate; we never assume one. Saving updates the profile (and weight trend).
  async function saveWeight() {
    const v = parseFloat(weightInput);
    if (!Number.isFinite(v) || v <= 0) return toast.show(`Enter your weight in ${unitLabel}`, { icon: "alert-circle" });
    const kg = Math.round(weightToKg(v, units) * 10) / 10;
    if (kg < 30 || kg > 350) return toast.show("That weight looks off — please check the units", { icon: "alert-circle" });
    setSavingWeight(true);
    try { setUser(await api.updateMe({ profile: { ...(user?.profile ?? {}), weight_kg: kg } as any })); toast.show(`Saved ${weightValue(kg, units).toFixed(1)} ${unitLabel}`, { icon: "checkmark-circle" }); setDraft(d => (d ? { ...d, noEstimate: false, caloriesTouched: false } : d)); }
    catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setSavingWeight(false); }
  }

  async function save() {
    if (!draft) return;
    const d = parseInt(draft.duration, 10);
    const hasCal = draft.calories.trim() !== "";
    const c = hasCal ? parseInt(draft.calories, 10) : null;
    if (!draft.activity.trim()) return toast.show("Name the activity", { icon: "alert-circle" });
    if (!d || d < 1) return toast.show("Add how many minutes you were active", { icon: "alert-circle" });
    if (!hasWeight && !hasCal && !draft.noEstimate) return toast.show("Add your weight for an estimate, or choose to log without one", { icon: "alert-circle" });
    if (c !== null && (!Number.isFinite(c) || c < 0)) return toast.show("Calories must be 0 or more", { icon: "alert-circle" });
    setBusy(true);
    try {
      await api.logExercise({ activity: draft.activity.trim(), duration_min: Math.min(d, 600), calories_burned: c === null ? null : Math.min(c, 5000), activity_key: draft.activity_key, intensity: draft.intensity, met: draft.met, details: draft.details || null, source: draft.source, user_corrected: draft.caloriesTouched, logged_date: date || undefined });
      track("exercise_logged", { source: draft.source });
      toast.show("Exercise logged", { icon: "checkmark-circle" });
      setDraft(null); setText(""); loadToday();
    } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }

  const levelLabel = (key: string | null) => draft?.levels.find(l => l.key === key)?.label ?? key ?? "";

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScreenHeader title="Log Exercise" onBack={() => router.back()} close subtitle={date ? `Adding to ${new Date(date + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}` : undefined} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl }} keyboardShouldPersistTaps="handled">
        {!draft ? (
          <>
            <Card style={{ padding: spacing.md }}>
              <TextInput value={text} onChangeText={setText} multiline placeholder="Ran 3 miles in 25 minutes…" placeholderTextColor={colors.muted} style={styles.input} testID="exercise-input" maxLength={500} />
              <Text style={styles.count}>{text.length}/500</Text>
            </Card>
            <Button title="Estimate my burn" icon="sparkles" onPress={parse} loading={busy} disabled={text.trim().length < 3} size="lg" testID="exercise-submit" />
            {busy && <Text style={styles.status}>Working out what you did…</Text>}
            {error && (error.status === 402 && !isPremium
              ? <Card><ErrorState title="Free limit reached" message={error.msg} onRetry={() => router.push("/paywall")} retryTitle="Go Premium" secondaryTitle="Pick an activity instead" onSecondary={() => setManual(true)} /></Card>
              : <Card><ErrorState title="Couldn't read that" message={error.msg} onRetry={parse} secondaryTitle="Pick an activity instead" onSecondary={() => setManual(true)} /></Card>)}
            {budgetBox}
            <Text style={styles.examplesTitle}>Try something like</Text>
            {EXAMPLES.map(e => <Button key={e} title={e} variant="secondary" size="sm" onPress={() => setText(e)} style={{ alignSelf: "flex-start", maxWidth: "100%" }} />)}
            <Button title="Pick an activity manually" icon="list-outline" variant="ghost" onPress={() => setManual(true)} testID="exercise-manual" />
            {!hasWeight && <Text style={styles.hint}>Calorie-burn estimates need your current weight (MET × weight × time). You can add it when you log a workout.</Text>}

            {today.length > 0 && (
              <>
                <Text style={styles.examplesTitle}>{date ? dayName(date) : "Today"}</Text>
                {today.map(e => (
                  <Pressable key={e.id} onPress={() => setEditing(e)} style={styles.row} accessibilityRole="button" accessibilityLabel={`Edit ${e.activity}`} testID={`exercise-row-${e.id}`}>
                    <View style={styles.rowIcon}><Icon name="walk" size={18} color={colors.success} /></View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowTitle}>{e.activity}</Text>
                      <Text style={styles.rowSub}>{e.duration_min} min{e.intensity_display ? ` · ${e.intensity_display}` : ""}{e.source === "ai" ? " · AI-assisted" : ""}</Text>
                    </View>
                    <Text style={styles.rowCal}>{e.calories_burned == null ? "no estimate" : `≈${e.calories_burned} kcal`}</Text>
                    <Icon name="chevron-forward" size={16} color={colors.muted} />
                  </Pressable>
                ))}
              </>
            )}
          </>
        ) : (
          <>
            <Text style={styles.found}>Check the estimate</Text>
            <View style={styles.estimateBanner}><Icon name="calculator-outline" size={14} color={colors.protein} /><Text style={styles.estimateText}>Calories = MET × your weight × time (Compendium of Physical Activities). Real burn varies a lot between people — treat this as a rough estimate and correct anything that{"'"}s off.</Text></View>
            <Card style={{ gap: spacing.md }}>
              <Field label="Activity" value={draft.activity} onChangeText={v => setDraft(d => (d ? { ...d, activity: v } : d))} testID="exercise-activity" />
              <View style={{ flexDirection: "row", gap: spacing.sm }}>
                <View style={{ flex: 1 }}><Field label="Duration (min)" value={draft.duration} onChangeText={v => setDraft(d => (d ? { ...d, duration: v.replace(/[^0-9]/g, "") } : d))} keyboardType="number-pad" testID="exercise-duration" placeholder="required" /></View>
                <View style={{ flex: 1 }}><Field label="Est. calories burned" value={draft.calories} onChangeText={v => setDraft(d => (d ? { ...d, calories: v.replace(/[^0-9]/g, ""), caloriesTouched: true } : d))} keyboardType="number-pad" testID="exercise-calories" placeholder={hasWeight ? "" : "needs weight"} hint={draft.caloriesTouched ? "Your value" : hasWeight ? `MET ${draft.met}` : "optional"} /></View>
              </View>
              {!hasWeight && !draft.noEstimate && (
                <View style={styles.weightBox} testID="exercise-weight-prompt">
                  <Text style={styles.weightTitle}>Your weight is needed for a personalised estimate</Text>
                  <Text style={styles.hint}>Calories burned depend a lot on body weight. Enter it once and we save it to your profile.</Text>
                  <View style={{ flexDirection: "row", gap: spacing.sm, alignItems: "flex-end" }}>
                    <View style={{ flex: 1 }}><Field label={`Current weight (${unitLabel})`} value={weightInput} onChangeText={v => setWeightInput(v.replace(/[^0-9.]/g, ""))} keyboardType="decimal-pad" placeholder={units === "metric" ? "e.g. 72.5" : "e.g. 160"} testID="exercise-weight-input" /></View>
                    <Button title="Save" onPress={saveWeight} loading={savingWeight} testID="exercise-weight-save" />
                  </View>
                  <Button title="Log without a calorie estimate" variant="ghost" size="sm" onPress={() => setDraft(d => (d ? { ...d, noEstimate: true, calories: "" } : d))} testID="exercise-skip-weight" />
                </View>
              )}
              {draft.noEstimate && !hasWeight && <Text style={styles.hint} testID="exercise-no-estimate">Logging activity and duration only — no personalised calorie estimate without your weight.</Text>}
              {draft.levels.length > 1 && (
                <View style={{ gap: spacing.xs }}>
                  <Text style={styles.label}>Intensity</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xs }}>
                    {draft.levels.map(l => <Chip key={l.key} label={l.display} selected={draft.intensity === l.key} onPress={() => setDraft(d => (d ? { ...d, intensity: l.key, met: l.met } : d))} testID={`intensity-${l.key}`} />)}
                  </View>
                  <Text style={styles.hint}>{levelLabel(draft.intensity)} · MET {draft.met}</Text>
                </View>
              )}
              {draft.caloriesTouched && <Button title="Use the MET estimate again" variant="ghost" size="sm" onPress={() => setDraft(d => (d ? { ...d, caloriesTouched: false } : d))} testID="exercise-reestimate" />}
              {draft.assumptions.length > 0 && (
                <View style={styles.assume} testID="exercise-assumptions">
                  {draft.assumptions.map(a => <Text key={a} style={styles.assumeText}>• {a}</Text>)}
                </View>
              )}
              {budgetBox}
            </Card>
            <Button title="Log exercise" onPress={save} loading={busy} size="lg" testID="exercise-save" />
            <Button title="Start over" variant="secondary" onPress={() => setDraft(null)} testID="exercise-cancel" />
          </>
        )}
      </ScrollView>

      <Sheet visible={manual} onClose={() => setManual(false)} title="Pick an activity">
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xs }}>
          {catalog.map(a => <Chip key={a.key} label={a.name} onPress={() => startManual(a)} testID={`activity-${a.key}`} />)}
        </View>
      </Sheet>

      <EditExerciseSheet item={editing} onClose={() => setEditing(null)} onChanged={loadToday} />
    </View>
  );
}

function EditExerciseSheet({ item, onClose, onChanged }: { item: ExerciseEntry | null; onClose: () => void; onChanged: () => void }) {
  const { styles } = useThemeStyles(createStyles);
  const toast = useToast();
  const [activity, setActivity] = useState("");
  const [duration, setDuration] = useState("");
  const [calories, setCalories] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => { if (item) { setActivity(item.activity); setDuration(String(item.duration_min)); setCalories(item.calories_burned == null ? "" : String(item.calories_burned)); setConfirmDelete(false); } }, [item?.id]);
  if (!item) return null;

  async function save() {
    const d = parseInt(duration, 10), c = parseInt(calories, 10);
    if (!d || d < 1) return toast.show("Duration must be at least 1 minute", { icon: "alert-circle" });
    setBusy(true);
    try {
      const patch: any = {};
      if (activity.trim() && activity.trim() !== item!.activity) patch.activity = activity.trim();
      if (d !== item!.duration_min) patch.duration_min = Math.min(d, 600);
      if (calories.trim() !== "" && Number.isFinite(c) && c !== item!.calories_burned) patch.calories_burned = Math.min(Math.max(c, 0), 5000);
      if (Object.keys(patch).length) await api.editExercise(item!.id, patch);
      toast.show("Exercise updated"); onChanged(); onClose();
    } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  async function del() {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setBusy(true);
    try { await api.deleteExercise(item!.id); toast.show("Exercise removed"); onChanged(); onClose(); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  return (
    <Sheet visible={!!item} onClose={onClose} title="Edit exercise" testID="exercise-edit-sheet">
      <Field label="Activity" value={activity} onChangeText={setActivity} testID="exercise-edit-activity" />
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="Duration (min)" value={duration} onChangeText={v => setDuration(v.replace(/[^0-9]/g, ""))} keyboardType="number-pad" testID="exercise-edit-duration" hint={item.activity_key ? "re-estimates calories" : undefined} /></View>
        <View style={{ flex: 1 }}><Field label="Est. calories" value={calories} onChangeText={v => setCalories(v.replace(/[^0-9]/g, ""))} keyboardType="number-pad" testID="exercise-edit-calories" /></View>
      </View>
      <Text style={styles.hint}>Changing the duration recalculates the MET estimate unless you also type your own calories.</Text>
      <Button title="Save changes" onPress={save} loading={busy} testID="exercise-edit-save" />
      <Button title={confirmDelete ? "Tap to confirm" : "Delete"} icon="trash-outline" variant={confirmDelete ? "danger" : "ghost"} onPress={del} disabled={busy} testID="exercise-edit-delete" />
    </Sheet>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  input: { minHeight: 96, fontSize: fontSize.md, color: colors.onSurface, textAlignVertical: "top", lineHeight: 22 },
  count: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600", textAlign: "right", marginTop: spacing.xs },
  status: { textAlign: "center", color: colors.textSecondary, fontWeight: "700" },
  examplesTitle: { fontSize: fontSize.sm, fontWeight: "800", color: colors.textSecondary, marginTop: spacing.sm, textTransform: "uppercase", letterSpacing: 0.4 },
  found: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface },
  hint: { fontSize: fontSize.xs, color: colors.textSecondary, lineHeight: 18 },
  label: { fontSize: fontSize.xs, fontWeight: "800", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.4 },
  estimateBanner: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start", backgroundColor: colors.surfaceSecondary, padding: spacing.md, borderRadius: radius.md },
  estimateText: { flex: 1, fontSize: fontSize.xs, color: colors.textSecondary, lineHeight: 18 },
  assume: { backgroundColor: colors.surfaceTertiary, borderRadius: radius.md, padding: spacing.sm, gap: 2 },
  assumeText: { fontSize: fontSize.xs, color: colors.textSecondary, lineHeight: 18 },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md, padding: spacing.md, minHeight: 56 },
  rowIcon: { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  rowTitle: { fontSize: fontSize.sm, fontWeight: "800", color: colors.onSurface },
  rowSub: { fontSize: fontSize.xs, color: colors.textSecondary, textTransform: "capitalize" },
  rowCal: { fontSize: fontSize.sm, fontWeight: "800", color: colors.success },
  budgetBox: { flexDirection: "row", alignItems: "center", gap: spacing.md, backgroundColor: colors.surfaceTertiary, borderRadius: radius.md, padding: spacing.md },
  budgetTitle: { fontSize: fontSize.sm, fontWeight: "800", color: colors.onSurface, marginBottom: 2 },
  weightBox: { gap: spacing.sm, backgroundColor: colors.surfaceTertiary, borderRadius: radius.md, padding: spacing.md },
  weightTitle: { fontSize: fontSize.sm, fontWeight: "800", color: colors.onSurface },
});
