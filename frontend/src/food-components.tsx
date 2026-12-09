// Shared food UI: FoodRow, EditFoodSheet (edit/move/duplicate/delete), DbFoodSheet (database product confirm), ConfirmItems (AI results before logging).
import React, { useEffect, useState } from "react";
import { Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "./theme";
import { Button, Chip, Field, Icon, MealPicker, Sheet, useToast } from "./ui";
import { AiItem, api, DbFood, FoodEntry, FoodItemIn, Meal, fileUrl } from "./api";
import { useAuthToken } from "./auth-context";
import { track } from "./analytics";

export function SourceTag({ source }: { source: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const label = source === "database" ? "Database" : source === "ai_estimate" ? "AI estimate" : "Manual";
  const color = source === "database" ? colors.success : source === "ai_estimate" ? colors.protein : colors.muted;
  return <View style={[s.tag, { borderColor: color + "66" }]}><Text style={[s.tagText, { color }]}>{label}</Text></View>;
}

export function MacroLine({ p, c, f, size = fontSize.xs }: { p: number; c: number; f: number; size?: number }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  return (
    <Text style={[s.macroLine, { fontSize: size }]}>
      <Text style={{ color: colors.protein }}>P {Math.round(p)}g</Text> · <Text style={{ color: colors.carbs }}>C {Math.round(c)}g</Text> · <Text style={{ color: colors.fat }}>F {Math.round(f)}g</Text>
    </Text>
  );
}

export function FoodRow({ item, onPress, testID }: { item: FoodEntry; onPress?: () => void; testID?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const token = useAuthToken();
  const ings = item.ingredients ?? [];
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${item.name}, ${item.calories} calories`} style={({ pressed }) => [s.row, pressed && { backgroundColor: colors.surface }]}>
      {item.image_path ? <Image source={{ uri: fileUrl(item.image_path, token) }} style={s.thumb} accessibilityIgnoresInvertColors testID="food-thumb" /> : null}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.rowName} numberOfLines={1}>{item.name}{item.brand ? <Text style={s.rowBrand}> · {item.brand}</Text> : null}</Text>
        {ings.length
          ? <Text style={s.rowServing} numberOfLines={1} testID="food-row-ingredients">{ings.length} ingredient{ings.length === 1 ? "" : "s"} · {ings.map(i => i.name).join(", ")}</Text>
          : <Text style={s.rowServing}>{item.quantity !== 1 ? `${item.quantity} × ` : ""}{item.serving_label}</Text>}
        <MacroLine p={item.protein_g} c={item.carbs_g} f={item.fat_g} />
      </View>
      <View style={{ alignItems: "flex-end", gap: 4 }}>
        <Text style={s.rowCal}>{item.calories} <Text style={s.rowKcal}>kcal</Text></Text>
        {item.data_source === "ai_estimate" && <SourceTag source="ai_estimate" />}
        {ings.length > 0 && <Icon name="chevron-forward" size={14} color={colors.muted} />}
      </View>
    </Pressable>
  );
}

// --- Edit an existing entry -------------------------------------------------------
export function EditFoodSheet({ item, onClose, onChanged, date }: { item: FoodEntry | null; onClose: () => void; onChanged: () => void; date?: string }) {
  const { styles: s, colors } = useThemeStyles(createStyles);
  const toast = useToast();
  const [qty, setQty] = useState("1");
  const [meal, setMeal] = useState<Meal>("lunch");
  const [name, setName] = useState("");
  const [serving, setServing] = useState("");
  const [cal, setCal] = useState("");
  const [protein, setProtein] = useState("");
  const [carbs, setCarbs] = useState("");
  const [fat, setFat] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (item) {
      setQty(String(item.quantity)); setMeal(item.meal); setName(item.name); setServing(item.serving_label ?? "");
      setCal(String(item.calories)); setProtein(String(item.protein_g)); setCarbs(String(item.carbs_g)); setFat(String(item.fat_g)); setConfirmDelete(false);
    }
  }, [item?.id]);
  if (!item) return null;
  const q = parseFloat(qty) || 1;
  const factor = q / (item.quantity || 1);
  const isAi = item.data_source === "ai_estimate" || (item.source === "photo" || item.source === "describe");
  // Nutrition fields are for the whole entry (all servings). Changing only servings scales them; typing a value wins.
  const num = (v: string) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 0 ? n : null; };

  async function save() {
    const cN = num(cal), pN = num(protein), cbN = num(carbs), fN = num(fat);
    if (cN === null || pN === null || cbN === null || fN === null) return toast.show("Calories and macros must be numbers ≥ 0", { icon: "alert-circle" });
    if (!name.trim()) return toast.show("Give this entry a name", { icon: "alert-circle" });
    setBusy(true);
    try {
      const patch: any = { meal };
      if (name.trim() !== item!.name) patch.name = name.trim();
      if (serving.trim() !== (item!.serving_label ?? "")) patch.serving_label = serving.trim() || undefined;
      const qtyChanged = q !== item!.quantity;
      const macrosChanged = Math.round(cN) !== Math.round(item!.calories) || pN !== item!.protein_g || cbN !== item!.carbs_g || fN !== item!.fat_g;
      if (qtyChanged) patch.quantity = q;
      if (macrosChanged) { patch.calories = cN; patch.protein_g = pN; patch.carbs_g = cbN; patch.fat_g = fN; }
      else if (qtyChanged) { /* backend scales all nutrition by the serving change */ }
      await api.editFood(item!.id, patch);
      toast.show("Entry updated");
      onChanged(); onClose();
    } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  async function del() {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setBusy(true);
    try { await api.deleteFood(item!.id); toast.show("Entry removed"); onChanged(); onClose(); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  async function dup() {
    setBusy(true);
    try { await api.duplicateFood(item!.id, meal, date); track("meal_logged", { source: "duplicate" }); toast.show("Logged again"); onChanged(); onClose(); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }

  return (
    <Sheet visible={!!item} onClose={onClose} title="Edit entry" scroll>
      {isAi && <View style={s.estimateBanner}><Icon name="sparkles" size={14} color={colors.protein} /><Text style={s.estimateText}>{item.user_corrected ? "You corrected this AI estimate. Your values are kept and never overwritten by AI." : "AI estimate — correct anything that looks off. Your edits are kept and never overwritten by AI."}</Text></View>}
      <Field label="Food" value={name} onChangeText={setName} testID="edit-name" />
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="Serving" value={serving} onChangeText={setServing} placeholder="1 serving" testID="edit-serving" /></View>
        <View style={{ flex: 1 }}><Field label="Servings" value={qty} onChangeText={setQty} keyboardType="decimal-pad" testID="edit-qty" hint={factor !== 1 ? `scales to ≈ ${Math.round(item.calories * factor)} kcal` : undefined} /></View>
      </View>
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="Calories" value={cal} onChangeText={setCal} keyboardType="decimal-pad" testID="edit-cal" /></View>
        <View style={{ flex: 1 }}><Field label="Protein (g)" value={protein} onChangeText={setProtein} keyboardType="decimal-pad" testID="edit-protein" /></View>
      </View>
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="Carbs (g)" value={carbs} onChangeText={setCarbs} keyboardType="decimal-pad" testID="edit-carbs" /></View>
        <View style={{ flex: 1 }}><Field label="Fat (g)" value={fat} onChangeText={setFat} keyboardType="decimal-pad" testID="edit-fat" /></View>
      </View>
      <Text style={s.label}>Meal</Text>
      <MealPicker value={meal} onChange={setMeal} />
      <View style={{ height: spacing.sm }} />
      <Button title="Save changes" onPress={save} loading={busy} testID="edit-save" />
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        <Button title="Log again" icon="copy-outline" variant="secondary" onPress={dup} disabled={busy} style={{ flex: 1 }} testID="edit-duplicate" />
        <Button title={confirmDelete ? "Tap to confirm" : "Delete"} icon="trash-outline" variant={confirmDelete ? "danger" : "ghost"} onPress={del} disabled={busy} style={{ flex: 1 }} testID="edit-delete" />
      </View>
    </Sheet>
  );
}

// Amount units for database foods. A portion = one of the food's household measures (default first); weights/volumes are
// converted to grams and priced off per-100g data (fl oz ≈ 29.6 mL, treated as grams — standard for water-based foods).
type WeightUnit = "g" | "oz" | "floz";
type DbUnit = WeightUnit | number; // number = index into food.portions
const UNIT_G: Record<WeightUnit, number> = { g: 1, oz: 28.35, floz: 29.57 };
const UNIT_LABEL: Record<WeightUnit, string> = { g: "g", oz: "oz", floz: "fl oz" };
/** Portion label without its leading count ("1 large egg" → "large egg") so "2 × large egg" reads naturally. */
const portionNoun = (label: string) => label.replace(/^\d+(\.\d+)?\s*/, "");

export function DbFoodSheet({ food, onClose, onLogged, source, loggedDate }: { food: DbFood | null; onClose: () => void; onLogged: () => void; source: "search" | "barcode"; loggedDate?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const toast = useToast();
  const [qty, setQty] = useState("1");
  const [unit, setUnit] = useState<DbUnit>(0);
  const [busy, setBusy] = useState(false);
  // Manual nutrition edits, stored per 100 g so they keep scaling with the amount. Only edited keys are present.
  const [edits, setEdits] = useState<Partial<Record<MacroKey, number>>>({});
  useEffect(() => { setQty("1"); setUnit(0); setEdits({}); }, [food?.provider_id]);
  const q = parseFloat(qty) || 0;
  const portions = food?.portions?.length ? food.portions : food ? [{ label: food.serving_label, grams: food.serving_g || 100 }] : [];
  const portion = typeof unit === "number" ? portions[unit] ?? portions[0] : null;
  // Grams represented by the current amount; drives the nutrition maths for every unit — calories and macros all scale
  // from this single conversion so they can never disagree.
  const grams = portion ? q * portion.grams : q * UNIT_G[unit as WeightUnit];
  if (!food) return null;
  const per100 = { ...food.per_100g, ...edits };  // user edits win over database values
  const calc = (v?: number | null) => Math.round(((v ?? 0) * grams / 100) * 10) / 10;
  function editMacro(key: MacroKey, shown: number) {
    // `shown` is the value for the current amount; convert back to per-100 g so amount changes keep scaling it.
    if (grams <= 0) return;
    setEdits(e => ({ ...e, [key]: Math.round((shown * 100 / grams) * 1000) / 1000 }));
  }
  const edited = Object.keys(edits).length > 0;
  function switchUnit(next: DbUnit) {
    // Keep the same physical amount when changing unit so the numbers don't jump (1 large egg → 50 g → 1.8 oz).
    if (next === unit) return;
    const g = grams || portions[0].grams;
    const nextQty = typeof next === "number" ? g / (portions[next].grams || 100) : g / UNIT_G[next];
    // 2-decimal precision so switching portion keeps the physical grams (and therefore nutrition) within rounding.
    setQty(String(Math.round(nextQty * 100) / 100)); setUnit(next);
  }
  const amountLabel = portion ? `${q} × ${portionNoun(portion.label)}` : `${q} ${UNIT_LABEL[unit as WeightUnit]}`;
  const loggedServingLabel = portion ? portion.label : `${q} ${UNIT_LABEL[unit as WeightUnit]}`;

  async function add(meal: Meal) {
    if (q <= 0) return toast.show("Enter an amount", { icon: "alert-circle" });
    setBusy(true);
    const item: FoodItemIn = {
      name: food!.name, brand: food!.brand, calories: calc(per100.calories), protein_g: calc(per100.protein_g), carbs_g: calc(per100.carbs_g), fat_g: calc(per100.fat_g),
      fiber_g: per100.fiber_g != null ? calc(per100.fiber_g) : null, sugar_g: per100.sugar_g != null ? calc(per100.sugar_g) : null, sodium_mg: per100.sodium_mg != null ? calc(per100.sodium_mg) : null,
      serving_label: loggedServingLabel, quantity: portion ? q : 1, meal, source, data_source: food!.data_source ?? "database", barcode: food!.barcode, provider: food!.provider, provider_id: food!.provider_id, logged_date: loggedDate,
    };
    try {
      await api.logFood(item);
      track("meal_logged", { source });
      toast.show(`Added to ${meal}`);
      onLogged(); onClose();
    } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }

  return (
    <Sheet visible={!!food} onClose={onClose}>
      <View style={{ flexDirection: "row", gap: spacing.md, alignItems: "center" }}>
        {food.image_url ? <Image source={{ uri: food.image_url }} style={s.prodImg} /> : <View style={[s.prodImg, { alignItems: "center", justifyContent: "center" }]}><Icon name="nutrition-outline" size={26} color={colors.muted} /></View>}
        <View style={{ flex: 1 }}>
          {food.brand && <Text style={s.brand}>{food.brand}</Text>}
          <Text style={s.prodName} testID="db-food-name">{food.name}</Text>
          <SourceTag source={food.data_source ?? "database"} />
        </View>
      </View>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", gap: spacing.sm, alignItems: "flex-end" }}>
          <View style={{ flex: 1 }}><Field label="Amount" value={qty} onChangeText={setQty} keyboardType="decimal-pad" testID="db-qty" /></View>
          <View style={{ flex: 2.2, gap: 6 }}>
            <Text style={s.label}>Unit</Text>
            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              {portions.slice(0, 4).map((p, i) => (
                <Chip key={p.label} label={portionNoun(p.label) || p.label} selected={unit === i} onPress={() => switchUnit(i)} testID={i === 0 ? "db-unit-serving" : `db-unit-portion-${i}`} />
              ))}
              <Chip label="g" selected={unit === "g"} onPress={() => switchUnit("g")} testID="db-unit-g" />
              <Chip label="oz" selected={unit === "oz"} onPress={() => switchUnit("oz")} testID="db-unit-oz" />
              <Chip label="fl oz" selected={unit === "floz"} onPress={() => switchUnit("floz")} testID="db-unit-floz" />
            </View>
          </View>
        </View>
        <Text style={s.extra} testID="db-amount-summary">{amountLabel} · {Math.round(grams)} g</Text>
      </View>
      <View style={s.nutriGrid}>
        <EditableNutri label="Calories" value={Math.round(calc(per100.calories))} max={5000} integer edited={"calories" in edits} onCommit={v => editMacro("calories", v)} big testID="db-edit-calories" />
        <EditableNutri label="Protein" value={calc(per100.protein_g)} max={1000} unit="g" color={colors.protein} edited={"protein_g" in edits} onCommit={v => editMacro("protein_g", v)} testID="db-edit-protein" />
        <EditableNutri label="Carbs" value={calc(per100.carbs_g)} max={1000} unit="g" color={colors.carbs} edited={"carbs_g" in edits} onCommit={v => editMacro("carbs_g", v)} testID="db-edit-carbs" />
        <EditableNutri label="Fat" value={calc(per100.fat_g)} max={1000} unit="g" color={colors.fat} edited={"fat_g" in edits} onCommit={v => editMacro("fat_g", v)} testID="db-edit-fat" />
      </View>
      {edited && <Pressable onPress={() => setEdits({})} hitSlop={8} style={{ alignSelf: "flex-end" }} accessibilityRole="button" testID="db-reset-edits"><Text style={s.resetLink}>Reset to label values</Text></Pressable>}
      {(per100.fiber_g != null || per100.sugar_g != null || per100.sodium_mg != null) && (
        <Text style={s.extra}>{[per100.fiber_g != null && `Fiber ${calc(per100.fiber_g)}g`, per100.sugar_g != null && `Sugar ${calc(per100.sugar_g)}g`, per100.sodium_mg != null && `Sodium ${Math.round(calc(per100.sodium_mg))}mg`].filter(Boolean).join(" · ")}</Text>
      )}
      <Text style={s.label}>Add to</Text>
      <View style={s.mealGrid}>
        {(["breakfast", "lunch", "dinner", "snacks"] as Meal[]).map(m => (
          <Button key={m} title={m[0].toUpperCase() + m.slice(1)} onPress={() => add(m)} variant="secondary" size="sm" disabled={busy} style={{ width: "48%" }} testID={`db-add-${m}`} />
        ))}
      </View>
    </Sheet>
  );
}

type MacroKey = "calories" | "protein_g" | "carbs_g" | "fat_g";

/** Nutrition tile that turns into an inline number field on tap. Validates: numeric, ≥ 0, ≤ max, 1 decimal (integers for kcal). */
function EditableNutri({ label, value, unit = "", color, big, max, integer, edited, onCommit, testID }: { label: string; value: number; unit?: string; color?: string; big?: boolean; max: number; integer?: boolean; edited: boolean; onCommit: (v: number) => void; testID?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  color ??= colors.onSurface;
  function commit() {
    setEditing(false);
    if (/-/.test(draft)) return;  // negatives are never valid; keep the previous value
    const cleaned = draft.replace(",", ".").replace(/[^0-9.]/g, "");
    if (!cleaned) return;
    let n = parseFloat(cleaned);
    if (!isFinite(n) || n < 0) return;
    n = Math.min(n, max);
    n = integer ? Math.round(n) : Math.round(n * 10) / 10;
    if (n !== value) onCommit(n);
  }
  if (editing) {
    return (
      <View style={[s.nutri, s.nutriEditing]}>
        <TextInput value={draft} onChangeText={t => setDraft(t.replace(/[^0-9.,-]/g, ""))} keyboardType={integer ? "number-pad" : "decimal-pad"} autoFocus selectTextOnFocus onBlur={commit} onSubmitEditing={commit} returnKeyType="done" maxLength={7}
          style={[s.nutriV, s.nutriInput, { color, fontSize: big ? fontSize.xl : fontSize.lg }]} testID={testID ? `${testID}-input` : undefined} accessibilityLabel={`Edit ${label}`} />
        <Text style={s.nutriL}>{label}</Text>
      </View>
    );
  }
  return (
    <Pressable onPress={() => { setDraft(String(value)); setEditing(true); }} style={({ pressed }) => [s.nutri, edited && s.nutriEdited, pressed && { opacity: 0.7 }]} accessibilityRole="button" accessibilityLabel={`${label} ${value}${unit}, tap to edit`} testID={testID}>
      <Text style={[s.nutriV, { color, fontSize: big ? fontSize.xl : fontSize.lg }]}>{value}{unit}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}><Text style={s.nutriL}>{label}</Text><Icon name="pencil" size={9} color={edited ? colors.brandPrimary : colors.muted} /></View>
    </Pressable>
  );
}


// --- AI items editor: shared by the pre-log confirm step and by editing an already-logged AI meal -------------------
export type ConfirmAiItem = AiItem & { qty: string };
type AiEditDraft = { name: string; serving: string; qty: string; calories: string; protein: string; carbs: string; fat: string };

const EMPTY_AI_DRAFT: AiEditDraft = { name: "", serving: "1 serving", qty: "1", calories: "", protein: "", carbs: "", fat: "" };

export const toConfirmItems = (items: AiItem[]): ConfirmAiItem[] => items.map(i => ({ ...i, data_source: "ai_estimate", qty: String(i.quantity || 1) }));
export const toAiItems = (items: ConfirmAiItem[]): AiItem[] => items.map(i => ({ name: i.name, serving_label: i.serving_label, calories: i.calories, protein_g: i.protein_g, carbs_g: i.carbs_g, fat_g: i.fat_g, quantity: parseFloat(i.qty) || 1, data_source: "ai_estimate" }));
export const aiTotals = (items: ConfirmAiItem[]) => items.reduce((a, i) => { const q = parseFloat(i.qty) || 0; return { cal: a.cal + i.calories * q, p: a.p + i.protein_g * q, c: a.c + i.carbs_g * q, f: a.f + i.fat_g * q }; }, { cal: 0, p: 0, c: 0, f: 0 });

/** Ingredient rows (tap to edit, ± servings, remove), "Tell Nom" AI correction box and "Add a missed food". Controlled. */
export function AiItemsEditor({ items, onChange, onTitle, scanId, source, disabled, testIDPrefix = "ai" }: { items: ConfirmAiItem[]; onChange: (items: ConfirmAiItem[]) => void; onTitle?: (title: string) => void; scanId?: string | null; source: string; disabled?: boolean; testIDPrefix?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [editIndex, setEditIndex] = useState<number | null>(null);
  const [draft, setDraft] = useState<AiEditDraft>(EMPTY_AI_DRAFT);
  const [newName, setNewName] = useState("");
  const [newCal, setNewCal] = useState("");
  const [newProtein, setNewProtein] = useState("");
  const [newCarbs, setNewCarbs] = useState("");
  const [newFat, setNewFat] = useState("");
  const [fix, setFix] = useState("");
  const [fixing, setFixing] = useState(false);
  const [fixNote, setFixNote] = useState<string | null>(null);

  function openEdit(idx: number) {
    const item = items[idx];
    setEditIndex(idx);
    setDraft({ name: item.name, serving: item.serving_label, qty: item.qty, calories: String(item.calories), protein: String(item.protein_g), carbs: String(item.carbs_g), fat: String(item.fat_g) });
  }

  function saveEdit() {
    if (editIndex == null) return;
    const qty = Number(draft.qty), calories = Number(draft.calories), protein = Number(draft.protein), carbs = Number(draft.carbs), fat = Number(draft.fat);
    if (!draft.name.trim() || !draft.serving.trim()) return toast.show("Add a food name and serving size.", { icon: "alert-circle" });
    if (![qty, calories, protein, carbs, fat].every(Number.isFinite) || qty <= 0 || calories < 0 || protein < 0 || carbs < 0 || fat < 0) {
      return toast.show("Use valid non-negative nutrition values and a serving amount above zero.", { icon: "alert-circle" });
    }
    onChange(items.map((item, idx) => idx === editIndex ? { ...item, name: draft.name.trim(), serving_label: draft.serving.trim(), qty: String(qty), calories, protein_g: protein, carbs_g: carbs, fat_g: fat } : item));
    setEditIndex(null);
  }

  function addMissedItem() {
    if (!newName.trim()) return;
    onChange([...items, { name: newName.trim(), serving_label: "1 serving", calories: Math.max(0, Number(newCal) || 0), protein_g: Math.max(0, Number(newProtein) || 0), carbs_g: Math.max(0, Number(newCarbs) || 0), fat_g: Math.max(0, Number(newFat) || 0), quantity: 1, data_source: "ai_estimate", qty: "1" }]);
    setNewName(""); setNewCal(""); setNewProtein(""); setNewCarbs(""); setNewFat(""); setAdding(false);
  }

  // "No, that's mac and cheese, not eggs" → Nom re-estimates just what the correction touches. Serving counts the user
  // already dialled in are kept for items that survive under the same name.
  async function applyFix() {
    const text = fix.trim();
    if (text.length < 3 || fixing) return;
    setFixing(true); setFixNote(null);
    try {
      const r = await api.refineAi(text, toAiItems(items), scanId);
      const qtyByName = new Map(items.map(i => [i.name.trim().toLowerCase(), i.qty]));
      onChange(r.items.map(i => ({ ...i, qty: qtyByName.get(i.name.trim().toLowerCase()) ?? String(i.quantity || 1) })));
      if (r.title && onTitle) onTitle(r.title);
      setFixNote(r.note); setFix("");
      track("ai_correction_applied", { source, items: r.items.length });
    } catch (e: any) { toast.show(e.message ?? "Nom couldn't apply that correction.", { icon: "alert-circle" }); }
    finally { setFixing(false); }
  }
  const bump = (idx: number, delta: number) => onChange(items.map((x, i) => i === idx ? { ...x, qty: String(Math.max(0.25, (parseFloat(x.qty) || 1) + delta)) } : x));

  return (
    <View style={{ gap: spacing.md }}>
      {items.map((it, idx) => (
        <View key={idx} style={s.aiRow} testID={`${testIDPrefix}-item-${idx}`}>
          <Pressable style={{ flex: 1, gap: 2 }} onPress={() => openEdit(idx)} accessibilityRole="button" accessibilityLabel={`Edit ${it.name}`} testID={`${testIDPrefix}-edit-${idx}`}>
            <View style={s.aiNameRow}>
              <Text style={s.rowName} numberOfLines={1}>{it.name}</Text>
              <Icon name="create-outline" size={15} color={colors.brandPrimary} />
            </View>
            <Text style={s.rowServing}>{it.qty !== "1" ? `${it.qty} × ` : ""}{it.serving_label} · {Math.round(it.calories * (parseFloat(it.qty) || 0))} kcal</Text>
            <MacroLine p={it.protein_g * (parseFloat(it.qty) || 0)} c={it.carbs_g * (parseFloat(it.qty) || 0)} f={it.fat_g * (parseFloat(it.qty) || 0)} />
          </Pressable>
          <View style={s.qtyBox}>
            <Pressable onPress={() => bump(idx, -0.25)} style={s.qtyBtn} accessibilityLabel="Decrease"><Icon name="remove" size={16} /></Pressable>
            <Text style={s.qtyText}>{it.qty}×</Text>
            <Pressable onPress={() => bump(idx, 0.25)} style={s.qtyBtn} accessibilityLabel="Increase"><Icon name="add" size={16} /></Pressable>
          </View>
          <Pressable onPress={() => onChange(items.filter((_, i) => i !== idx))} hitSlop={8} accessibilityLabel={`Remove ${it.name}`} testID={`${testIDPrefix}-remove-${idx}`}><Icon name="close-circle" size={22} color={colors.muted} /></Pressable>
        </View>
      ))}
      <View style={s.fixBox} testID={`${testIDPrefix}-fix-box`}>
        <View style={s.aiNameRow}><Icon name="chatbubble-ellipses-outline" size={15} color={colors.brandPrimary} /><Text style={s.fixTitle}>Got something wrong? Tell Nom</Text></View>
        <View style={{ flexDirection: "row", gap: spacing.sm, alignItems: "flex-end" }}>
          <TextInput value={fix} onChangeText={setFix} placeholder="e.g. That's mac and cheese, not eggs" placeholderTextColor={colors.muted} style={s.fixInput} multiline maxLength={500} editable={!fixing} onSubmitEditing={applyFix} blurOnSubmit testID={`${testIDPrefix}-fix-input`} />
          <Button title="Fix" icon="sparkles" size="sm" onPress={applyFix} loading={fixing} disabled={fix.trim().length < 3 || disabled} testID={`${testIDPrefix}-fix-submit`} />
        </View>
        {fixing && <Text style={s.fixNote}>Nom is rethinking the estimate…</Text>}
        {!fixing && fixNote && <Text style={s.fixNote} testID={`${testIDPrefix}-fix-note`}>{fixNote}</Text>}
      </View>
      {adding ? (
        <View style={s.addEditor}>
          <Field label="Food" placeholder="Food name" value={newName} onChangeText={setNewName} testID={`${testIDPrefix}-new-name`} />
          <View style={s.editGrid}>
            <View style={s.editCell}><Field label="Calories" placeholder="0" value={newCal} onChangeText={setNewCal} keyboardType="decimal-pad" testID={`${testIDPrefix}-new-cal`} /></View>
            <View style={s.editCell}><Field label="Protein (g)" placeholder="0" value={newProtein} onChangeText={setNewProtein} keyboardType="decimal-pad" testID={`${testIDPrefix}-new-protein`} /></View>
            <View style={s.editCell}><Field label="Carbs (g)" placeholder="0" value={newCarbs} onChangeText={setNewCarbs} keyboardType="decimal-pad" testID={`${testIDPrefix}-new-carbs`} /></View>
            <View style={s.editCell}><Field label="Fat (g)" placeholder="0" value={newFat} onChangeText={setNewFat} keyboardType="decimal-pad" testID={`${testIDPrefix}-new-fat`} /></View>
          </View>
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <Button title="Add item" size="sm" onPress={addMissedItem} style={{ flex: 1 }} />
            <Button title="Cancel" size="sm" variant="ghost" onPress={() => setAdding(false)} style={{ flex: 1 }} />
          </View>
        </View>
      ) : (
        <Pressable onPress={() => setAdding(true)} style={s.addMissed} testID={`${testIDPrefix}-add-missed`}><Icon name="add-circle-outline" size={18} color={colors.brandPrimary} /><Text style={s.addMissedText}>Add a missed food</Text></Pressable>
      )}

      <Sheet visible={editIndex != null} onClose={() => setEditIndex(null)} title="Edit AI estimate" testID={`${testIDPrefix}-edit-sheet`}>
        <Text style={s.editHelp}>Correct anything the AI got wrong. Nutrition values below are per serving; the quantity multiplies them when you log.</Text>
        <Field label="Food" value={draft.name} onChangeText={v => setDraft(d => ({ ...d, name: v }))} testID={`${testIDPrefix}-edit-name`} />
        <Field label="Serving size" value={draft.serving} onChangeText={v => setDraft(d => ({ ...d, serving: v }))} placeholder="e.g. 6 oz, 1 cup" testID={`${testIDPrefix}-edit-serving`} />
        <View style={s.editGrid}>
          <View style={s.editCell}><Field label="Servings" value={draft.qty} onChangeText={v => setDraft(d => ({ ...d, qty: v }))} keyboardType="decimal-pad" testID={`${testIDPrefix}-edit-qty`} /></View>
          <View style={s.editCell}><Field label="Calories" value={draft.calories} onChangeText={v => setDraft(d => ({ ...d, calories: v }))} keyboardType="decimal-pad" testID={`${testIDPrefix}-edit-calories`} /></View>
          <View style={s.editCell}><Field label="Protein (g)" value={draft.protein} onChangeText={v => setDraft(d => ({ ...d, protein: v }))} keyboardType="decimal-pad" testID={`${testIDPrefix}-edit-protein`} /></View>
          <View style={s.editCell}><Field label="Carbs (g)" value={draft.carbs} onChangeText={v => setDraft(d => ({ ...d, carbs: v }))} keyboardType="decimal-pad" testID={`${testIDPrefix}-edit-carbs`} /></View>
          <View style={s.editCell}><Field label="Fat (g)" value={draft.fat} onChangeText={v => setDraft(d => ({ ...d, fat: v }))} keyboardType="decimal-pad" testID={`${testIDPrefix}-edit-fat`} /></View>
        </View>
        <Button title="Save corrections" onPress={saveEdit} testID={`${testIDPrefix}-edit-save`} style={{ marginTop: spacing.sm }} />
        <Button title="Cancel" variant="ghost" onPress={() => setEditIndex(null)} />
      </Sheet>
    </View>
  );
}

// --- Confirm AI-detected items before logging (logs ONE meal entry with the items as ingredients) -------------------
export function ConfirmItems({ title: initialTitle, items: initial, meal: initialMeal, imagePath, scanId, onDone, onCancel, source, loggedDate }: { title?: string; items: AiItem[]; meal: Meal; imagePath?: string | null; scanId?: string; onDone: () => void; onCancel: () => void | Promise<void>; source: "photo" | "describe"; loggedDate?: string }) {
  const { colors, styles: s } = useThemeStyles(createStyles);
  const toast = useToast();
  const router = useRouter();
  const [items, setItems] = useState<ConfirmAiItem[]>(() => toConfirmItems(initial));
  const [title, setTitle] = useState(initialTitle ?? "");
  const [meal, setMeal] = useState<Meal>(initialMeal);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const totals = aiTotals(items);

  async function save() {
    if (!items.length) return;
    setBusy(true);
    const payload: FoodItemIn[] = items.map(i => { const q = parseFloat(i.qty) || 1; return { name: i.name, serving_label: i.serving_label, quantity: q, calories: Math.round(i.calories * q), protein_g: +(i.protein_g * q).toFixed(1), carbs_g: +(i.carbs_g * q).toFixed(1), fat_g: +(i.fat_g * q).toFixed(1), source, data_source: i.data_source ?? "ai_estimate" }; });
    try {
      await api.logFoodBatch(payload, meal, imagePath ?? null, scanId, loggedDate, { title: title.trim() || undefined });
      track("meal_logged", { source, items: payload.length });
      toast.show(`Logged to ${meal}`);
      onDone();
    } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }

  async function startOver(manual = false) {
    if (busy || cancelling) return;
    setCancelling(true);
    try { await onCancel(); if (manual) router.replace({ pathname: "/search", params: { meal, ...(loggedDate ? { date: loggedDate } : {}) } }); }
    catch (error: any) { toast.show(error.message ?? "Couldn’t return this scan. Please try again.", { icon: "alert-circle" }); }
    finally { setCancelling(false); }
  }

  return (
    <View style={{ gap: spacing.md }}>
      <View style={s.estimateBanner}><Icon name="sparkles" size={14} color={colors.protein} /><Text style={s.estimateText}>AI estimates. Check portions before logging.</Text></View>
      <Field label="Meal name" value={title} onChangeText={setTitle} placeholder={items.length ? items.map(i => i.name).join(", ") : "e.g. Chicken burrito bowl"} maxLength={120} testID="ai-meal-title" />
      <AiItemsEditor items={items} onChange={setItems} onTitle={setTitle} scanId={scanId} source={source} disabled={busy} />
      <View style={s.totalCard} testID="ai-total-card">
        <Text style={s.totalLabel}>Estimated total</Text>
        <Text style={s.totalCal}>{Math.round(totals.cal)} kcal</Text>
        <MacroLine p={totals.p} c={totals.c} f={totals.f} size={fontSize.sm} />
      </View>
      <Text style={s.label}>Meal</Text>
      <MealPicker value={meal} onChange={setMeal} />
      <Button title={items.length ? `Log meal · ${items.length} item${items.length > 1 ? "s" : ""}` : "Nothing to log"} onPress={save} loading={busy} disabled={!items.length || cancelling} size="lg" testID="ai-confirm-log" />
      {!items.length && <Button title="Enter manually instead" variant="secondary" onPress={() => startOver(true)} disabled={busy || cancelling} testID="ai-manual-fallback" />}
      <Button title="Start over" variant="ghost" onPress={() => startOver()} loading={cancelling} disabled={busy} testID="ai-start-over" />
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  thumb: { width: 48, height: 48, borderRadius: radius.md, backgroundColor: colors.skeleton },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: spacing.md, paddingHorizontal: spacing.lg, minHeight: 64 },
  rowName: { fontSize: fontSize.md, fontWeight: "700", color: colors.onSurface },
  rowBrand: { color: colors.textSecondary, fontWeight: "600", fontSize: fontSize.sm },
  rowServing: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600" },
  rowCal: { fontSize: fontSize.md, fontWeight: "800", color: colors.onSurface },
  rowKcal: { fontSize: fontSize.xs, color: colors.muted, fontWeight: "600" },
  macroLine: { fontWeight: "700", color: colors.textSecondary },
  tag: { alignSelf: "flex-start", borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 },
  tagText: { fontSize: fontSize.xs, fontWeight: "800" },
  label: { fontSize: fontSize.sm, fontWeight: "700", color: colors.onSurface, marginTop: spacing.xs },
  prodImg: { width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.surfaceTertiary },
  brand: { fontSize: fontSize.xs, fontWeight: "700", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.4 },
  prodName: { fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface, marginBottom: 4 },
  nutriGrid: { flexDirection: "row", gap: spacing.sm },
  nutri: { flex: 1, backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.sm, alignItems: "center", minHeight: 56, justifyContent: "center", borderWidth: 1, borderColor: "transparent" },
  nutriEdited: { borderColor: colors.brandPrimary + "66" },
  nutriEditing: { borderColor: colors.brandPrimary },
  nutriInput: { minWidth: 44, textAlign: "center", padding: 0, margin: 0 },
  resetLink: { fontSize: fontSize.xs, fontWeight: "700", color: colors.brandPrimary },
  nutriV: { fontWeight: "800" },
  nutriL: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600" },
  extra: { fontSize: fontSize.xs, color: colors.textSecondary, fontWeight: "600", textAlign: "center" },
  mealGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, justifyContent: "space-between" },
  estimateBanner: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.protein + "14", padding: spacing.sm, borderRadius: radius.md },
  estimateText: { fontSize: fontSize.xs, fontWeight: "700", color: colors.protein, flex: 1 },
  aiRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md, padding: spacing.md, borderWidth: 1, borderColor: colors.border },
  aiNameRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  qtyBox: { flexDirection: "row", alignItems: "center", gap: 2, backgroundColor: colors.surface, borderRadius: radius.pill, paddingHorizontal: 2 },
  qtyBtn: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  qtyText: { fontWeight: "800", fontSize: fontSize.sm, minWidth: 40, textAlign: "center", color: colors.onSurface },
  addMissed: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: spacing.sm, alignSelf: "flex-start" },
  addMissedText: { fontWeight: "700", color: colors.brandPrimary, fontSize: fontSize.sm },
  addEditor: { gap: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md, padding: spacing.md, borderWidth: 1, borderColor: colors.border },
  fixBox: { gap: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md, padding: spacing.md, borderWidth: 1, borderColor: colors.border },
  fixTitle: { fontWeight: "800", color: colors.onSurface, fontSize: fontSize.sm },
  fixInput: { flex: 1, minHeight: 44, maxHeight: 96, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, color: colors.onSurface, fontSize: fontSize.sm },
  fixNote: { fontSize: fontSize.xs, color: colors.textSecondary, lineHeight: 18 },
  editHelp: { fontSize: fontSize.xs, color: colors.textSecondary, lineHeight: 18, marginBottom: spacing.xs },
  editGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  editCell: { minWidth: 135, flexGrow: 1, flexBasis: "45%" },
  totalCard: { backgroundColor: colors.surfaceTertiary, borderRadius: radius.lg, padding: spacing.lg, gap: 2 },
  totalLabel: { fontSize: fontSize.xs, fontWeight: "800", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.5 },
  totalCal: { fontSize: fontSize.xxl, fontWeight: "800", color: colors.onSurface },
});
