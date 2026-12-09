// Optional daily "How are you feeling?" check-in. Lives on the Log tab; saves standardized states so the Nom State Engine
// can react. Free text is interpreted server-side (keywords first, AI fallback) and never treated as a diagnosis.
import React, { useCallback, useEffect, useState } from "react";
import { LayoutAnimation, Platform, Pressable, StyleSheet, Text, TextInput, UIManager, View } from "react-native";

if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) UIManager.setLayoutAnimationEnabledExperimental(true);
import { useFocusEffect } from "expo-router";
import { api, MoodCheckin, MoodOption } from "./api";
import { useAuth } from "./auth-context";
import { Button, Card, Chip, Icon, IconName, useToast } from "./ui";
import { ThemeColors, useThemeStyles, fontSize, radius, spacing } from "./theme";

export function MoodCheckinCard({ onSaved }: { onSaved?: () => void }) {
  const { colors, styles } = useThemeStyles(createStyles);
  const { user } = useAuth();
  const toast = useToast();
  const nomName = user?.nom_name ?? "Nom";
  const [options, setOptions] = useState<MoodOption[]>([]);
  const [checkin, setCheckin] = useState<MoodCheckin | null>(null);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { const r = await api.moodToday(); setOptions(r.options); setCheckin(r.checkin); } catch { /* card stays in its last state */ }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  useEffect(() => { if (!editing) { setSelected(checkin?.states ?? []); setText(checkin?.text ?? ""); } }, [checkin, editing]);

  const toggle = (id: string) => setSelected(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]));
  const labelOf = (id: string) => options.find(o => o.id === id)?.label ?? id.replace(/_/g, " ");

  async function save() {
    if (!selected.length && !text.trim()) { toast.show("Pick a feeling or describe your day", { icon: "information-circle" }); return; }
    setBusy(true);
    try {
      const r = await api.moodCheckin(selected, text.trim() || undefined);
      setCheckin(r.checkin); setEditing(false);
      toast.show(r.unmatched_text ? `Saved your note. ${nomName} couldn't map it to a feeling yet.` : `${nomName} knows how you feel today`, { icon: "heart" });
      onSaved?.();
    } catch (e: any) { toast.show(e.message ?? "Couldn't save", { icon: "alert-circle" }); }
    finally { setBusy(false); }
  }
  async function clear() {
    setBusy(true);
    try { await api.clearMood(); setCheckin(null); setEditing(false); onSaved?.(); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); }
    finally { setBusy(false); }
  }

  // Collapsed by default: a single tappable row. Expands (animated) to the full picker; collapses again to a compact summary.
  const summary = checkin?.states.length ? checkin.states.map(labelOf).join(" · ") : checkin?.text ? `“${checkin.text}”` : "";
  const toggleOpen = () => { LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut); setEditing(e => !e); };

  return (
    <Card style={styles.card} testID="mood-card">
      <Pressable onPress={toggleOpen} style={styles.headerRow} accessibilityRole="button" accessibilityState={{ expanded: editing }} accessibilityLabel={editing ? "Collapse feelings check-in" : "Expand feelings check-in"} testID="mood-toggle">
        <Icon name={checkin ? "heart" : "heart-outline"} size={18} color={colors.brandPrimary} />
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{checkin ? "Today you feel" : "How are you feeling today?"}</Text>
          {!editing && !!summary && <Text style={styles.summary} numberOfLines={2} testID="mood-saved-states">{summary}</Text>}
          {!editing && !checkin && <Text style={styles.hint}>Optional · {nomName} will show it</Text>}
        </View>
        <Icon name={editing ? "chevron-up" : "chevron-down"} size={20} color={colors.muted} />
      </Pressable>

      {editing && (
        <View style={styles.body} testID="mood-expanded">
          <Text style={styles.hint}>Pick any that fit or describe it in your own words. {nomName} reacts alongside your food. Not medical advice.</Text>
          <View style={styles.chips} testID="mood-options">
            {options.map(o => <Chip key={o.id} label={o.label} icon={o.icon as IconName} selected={selected.includes(o.id)} onPress={() => toggle(o.id)} testID={`mood-opt-${o.id}`} />)}
          </View>
          <TextInput value={text} onChangeText={setText} placeholder="Or describe it in your own words…" placeholderTextColor={colors.muted} style={styles.input} multiline maxLength={400} testID="mood-text" accessibilityLabel="Describe how you feel" />
          <View style={styles.actions}>
            {checkin && <Button title="Clear today" variant="secondary" size="sm" onPress={clear} disabled={busy} testID="mood-clear" />}
            <Button title={checkin ? "Update" : "Save check-in"} size="sm" onPress={save} loading={busy} testID="mood-save" style={{ flex: 1 }} />
          </View>
        </View>
      )}
    </Card>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  card: { gap: 0, paddingVertical: spacing.sm },
  headerRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: 44 },
  title: { fontSize: fontSize.md, fontWeight: "800", color: colors.onSurface },
  summary: { fontSize: fontSize.sm, color: colors.brandPrimary, fontWeight: "700", marginTop: 2 },
  body: { gap: spacing.sm, marginTop: spacing.xs },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  input: { minHeight: 48, backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, color: colors.onSurface, fontSize: fontSize.sm },
  hint: { fontSize: fontSize.xs, color: colors.textSecondary, lineHeight: 18 },
  actions: { flexDirection: "row", gap: spacing.sm, alignItems: "center" },
});
