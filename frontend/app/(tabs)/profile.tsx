import React, { useState } from "react";
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { api } from "@/src/api";
import { useAuth } from "@/src/auth-context";
import { ensureReminderPermission, openNotificationSettings, PermissionResult, remindersSupported, syncReminders } from "@/src/reminders";
import { BuddyAvatar } from "@/src/buddy";
import { Button, Card, Field, Icon, PremiumBadge, Row, SectionTitle, Sheet, useToast } from "@/src/ui";
import { fmtWater, fmtWeight, fmtNum } from "@/src/units";

const GOAL_LABEL: Record<string, string> = { lose: "Lose weight", maintain: "Maintain weight", gain: "Gain weight", improve: "Improve nutrition" };
const LEGAL = { terms: process.env.EXPO_PUBLIC_TERMS_URL, privacy: process.env.EXPO_PUBLIC_PRIVACY_URL, support: process.env.EXPO_PUBLIC_SUPPORT_EMAIL };
const NOTIF: { key: string; label: string; sub: string }[] = [
  { key: "breakfast", label: "Breakfast reminder", sub: "Morning nudge to log" }, { key: "lunch", label: "Lunch reminder", sub: "Midday nudge" },
  { key: "dinner", label: "Dinner reminder", sub: "Evening nudge" }, { key: "hydration", label: "Hydration", sub: "Gentle water reminders" },
  { key: "streak", label: "Streak", sub: "Keep your streak alive" },
  { key: "achievements", label: "Achievements", sub: "When you unlock something" },
];
const PRIV: { key: string; label: string }[] = [
  { key: "show_streak", label: "Show streak to friends" }, { key: "show_achievements", label: "Show achievements" }, { key: "show_cosmetics", label: "Show Nom cosmetics" },
  { key: "show_hydration_achievements", label: "Show hydration achievements" }, { key: "show_nutrition_achievements", label: "Show nutrition goal achievements" },
];

export default function Profile() {
  const { colors, styles, scheme, setColorScheme } = useThemeStyles(createStyles);
  const [themeBusy, setThemeBusy] = useState(false);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { user, signOut, refresh, isPremium, setUser } = useAuth();
  const [sheet, setSheet] = useState<null | "personal" | "notifications" | "privacy" | "units" | "delete" | "nomname" | "exerciseinfo">(null);
  const nomName = user?.nom_name ?? "Nom";
  const [nomNameDraft, setNomNameDraft] = useState(user?.nom_name ?? "Nom");
  const [name, setName] = useState(user?.name ?? "");
  const [username, setUsername] = useState(user?.username ?? "");
  const [busy, setBusy] = useState(false);
  const [deleteText, setDeleteText] = useState("");
  const units = user?.profile?.units ?? "imperial";
  const t = user?.targets;
  const p = user?.profile ?? {};

  async function savePersonal() {
    setBusy(true);
    try { setUser(await api.updateMe({ name: name.trim(), username: username.trim() || undefined })); toast.show("Saved"); setSheet(null); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  async function toggleExerciseBudget() {
    const next = user?.exercise_adds_calories !== true;
    try { setUser(await api.updateMe({ exercise_adds_calories: next })); toast.show(next ? "Exercise calories now raise your daily goal" : "Exercise is tracked without changing your goal", { icon: "walk" }); }
    catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); }
  }
  async function saveNomName() {
    setBusy(true);
    try { setUser(await api.updateMe({ nom_name: nomNameDraft.trim() || "Nom" })); toast.show(`Say hi to ${nomNameDraft.trim() || "Nom"}!`, { icon: "happy" }); setSheet(null); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } finally { setBusy(false); }
  }
  const [permState, setPermState] = useState<PermissionResult | null>(null);
  async function toggle(kind: "notifications" | "privacy", key: string, v: boolean) {
    if (!user) return;
    if (kind === "notifications" && v && key !== "achievements") {
      const perm = await ensureReminderPermission();
      setPermState(perm);
      if (perm === "blocked" || perm === "denied") return; // UI shows why + Open Settings
    }
    const next = { ...user[kind], [key]: v };
    setUser({ ...user, [kind]: next });
    try {
      if (kind === "notifications") { await api.updateNotifications({ [key]: v }); await syncReminders(next as Record<string, boolean>); }
      else await api.updatePrivacy({ [key]: v });
    } catch { refresh(); }
  }
  async function setUnits(u: "imperial" | "metric") { setUser(await api.updateMe({ profile: { units: u } })); }
  async function deleteAccount() {
    if (deleteText.trim().toUpperCase() !== "DELETE") return;
    setBusy(true);
    try { await api.deleteAccount(); await signOut(); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); setBusy(false); }
  }
  const manageUrl = Platform.OS === "ios" ? "https://apps.apple.com/account/subscriptions" : "https://play.google.com/store/account/subscriptions";

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScrollView contentContainerStyle={[styles.wrap, { paddingTop: insets.top + spacing.md }]} testID="profile-scroll">
        <View style={styles.hero}>
          <BuddyAvatar state="doing_well" equipped={user?.buddy?.equipped} size={72} />
          <View style={{ flex: 1 }}>
            <Text style={styles.name}>{user?.name}</Text>
            <Text style={styles.handle}>@{user?.username}</Text>
          </View>
          {isPremium ? <PremiumBadge /> : <Button title="Go Premium" size="sm" onPress={() => router.push("/paywall")} testID="profile-go-premium" />}
        </View>

        <SectionTitle title="Subscription" />
        <Card style={{ padding: 0 }} testID="subscription-card">
          <View style={styles.subscriptionBody}>
            <View style={styles.subscriptionHeader}>
              <View style={styles.subscriptionIcon}><Icon name="sparkles" color={colors.premium} size={23} /></View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={styles.big} testID="subscription-plan">{isPremium ? "NomNom Premium" : "NomNom Free"}</Text>
                <Text style={styles.sub} testID="subscription-status">{isPremium ? "Your premium benefits are active" : "Your everyday nutrition companion"}</Text>
              </View>
            </View>
            {!isPremium && <Text style={styles.sub} testID="subscription-benefits">More AI meal tools and the full Buddy wardrobe.</Text>}
            <Button title={isPremium ? "Manage subscription" : "Explore Premium"} variant="secondary" testID="manage-subscription" onPress={() => {
              if (isPremium && Platform.OS !== "web") Linking.openURL(manageUrl).catch(() => toast.show("Couldn't open your subscriptions", { icon: "alert-circle" }));
              else router.push("/paywall");
            }} />
          </View>
          <Row icon="refresh-outline" title="Restore purchases" testID="profile-restore-purchases" onPress={() => router.push("/paywall")} />
        </Card>

        <SectionTitle title="My Goal" action="Edit Goal" testID="edit-goal" onAction={() => router.push({ pathname: "/onboarding", params: { edit: "1" } })} />
        <Card style={{ gap: 4 }} testID="profile-goal-card">
          <Text style={styles.big}>{GOAL_LABEL[p.goal ?? "maintain"]}</Text>
          {p.weight_kg && p.goal_weight_kg && p.goal !== "maintain" && <Text style={styles.sub} testID="goal-weights">{fmtWeight(p.start_weight_kg ?? p.weight_kg, units, 0)} → {fmtWeight(p.goal_weight_kg, units, 0)}{p.start_weight_kg && Math.abs(p.weight_kg - p.start_weight_kg) > 0.05 ? ` · now ${fmtWeight(p.weight_kg, units, 0)}` : ""}{p.pace_lb_per_week ? ` · ${p.pace_lb_per_week} lb/week` : ""}</Text>}
          {!p.goal && <Text style={styles.sub}>Set up your goal to personalize your targets.</Text>}
        </Card>

        <SectionTitle title="Daily Targets" action="Edit Targets" onAction={() => router.push("/edit-targets")} />
        <Card style={styles.targets} testID="targets-card">
          <Target label="Calories" v={fmtNum(t?.calories ?? 0)} />
          <Target label="Protein" v={`${t?.protein_g ?? 0}g`} c={colors.protein} />
          <Target label="Carbs" v={`${t?.carbs_g ?? 0}g`} c={colors.carbs} />
          <Target label="Fat" v={`${t?.fat_g ?? 0}g`} c={colors.fat} />
          <Target label="Water" v={fmtWater(t?.water_ml ?? 0, units)} c={colors.water} />
        </Card>

        <SectionTitle title={nomName} />
        <Card style={{ padding: 0 }}>
          <Row icon="text-outline" title="Nom Name" subtitle={`Your Nom is called ${nomName}`} onPress={() => { setNomNameDraft(nomName); setSheet("nomname"); }} testID="row-nom-name" />
          <Row icon="color-palette-outline" title={`Customize ${nomName}`} onPress={() => router.push("/customize")} testID="row-customize" />
          <Row icon="trophy-outline" title="Achievements" onPress={() => router.push("/achievements")} />
          <Row icon="people-outline" title="Friends" subtitle="Feed, high fives and side-by-side Noms" onPress={() => router.push("/friends")} testID="row-friends" />
          <Row icon="person-add-outline" title="Invite a Friend" onPress={() => router.push("/friends?tab=invite")} testID="row-invite" />
          <Row icon="bookmark-outline" title="Saved Meals" onPress={() => router.push("/saved")} testID="row-saved" />
          {__DEV__ && process.env.EXPO_PUBLIC_DEV_TOOLS === "1" && ( /* dev tools: never compiled into a release build, and still opt-in in dev */
            <Row icon="time-outline" title="Simulate next day" subtitle="Preview only — shifts your data back 24h" testID="row-dev-next-day"
              onPress={async () => { try { const r = await api.devAdvanceDay(); await refresh(); toast.show(`It's now the next day (${r.today}). Log something to level up.`, { icon: "sunny" }); } catch (e: any) { toast.show(e.message, { icon: "alert-circle" }); } }} />
          )}
        </Card>

        <SectionTitle title="Appearance" />
        <Card style={{ padding: 0 }} testID="appearance-card">
          <Row icon={scheme === "dark" ? "moon" : "moon-outline"} title="Dark mode" subtitle={`${scheme === "dark" ? "On" : "Off"} · Saved on this device`} testID="dark-mode-row" right={<Switch testID="dark-mode-toggle" accessibilityRole="switch" accessibilityState={{ checked: scheme === "dark" }} accessibilityLabel="Dark mode" value={scheme === "dark"} disabled={themeBusy} onValueChange={async value => {
            setThemeBusy(true);
            try { await setColorScheme(value ? "dark" : "light"); }
            catch { toast.show("Couldn't save your appearance preference", { icon: "alert-circle" }); }
            finally { setThemeBusy(false); }
          }} trackColor={{ false: colors.borderStrong, true: colors.brandPrimary }} />} />
        </Card>

        <SectionTitle title="Account" />
        <Card style={{ padding: 0 }}>
          <Row icon="person-outline" title="Personal information" onPress={() => setSheet("personal")} testID="row-personal" />
          <Row icon="notifications-outline" title="Notifications" onPress={() => setSheet("notifications")} testID="row-notifications" />
          <Row icon="shield-checkmark-outline" title="Privacy" onPress={() => setSheet("privacy")} testID="row-privacy" />
          <Row icon="walk-outline" title="Add exercise calories to daily goal" subtitle="Off by default" testID="row-exercise-budget" right={<View style={styles.rowRight}>
            <Pressable onPress={() => setSheet("exerciseinfo")} hitSlop={8} style={styles.infoBtn} accessibilityRole="button" accessibilityLabel="About adding exercise calories to your daily goal" testID="exercise-budget-info"><Icon name="information-circle-outline" size={22} color={colors.muted} /></Pressable>
            <Switch value={user?.exercise_adds_calories === true} onValueChange={() => toggleExerciseBudget()} trackColor={{ true: colors.brandPrimary, false: colors.border }} accessibilityLabel="Add exercise calories to daily calorie goal" testID="switch-exercise-budget" />
          </View>} />
          <Row icon="swap-horizontal-outline" title="Units" subtitle={units === "metric" ? "Metric (kg, cm, L)" : "Imperial (lb, ft, oz)"} onPress={() => setSheet("units")} testID="row-units" />
          <Row icon="help-circle-outline" title="Support" onPress={() => Linking.openURL(LEGAL.support ? `mailto:${LEGAL.support}` : "mailto:support@nomappsllc.com")} />
          <Row icon="log-out-outline" title="Log Out" onPress={signOut} testID="logout" />
          <Row icon="trash-outline" title="Delete account" danger onPress={() => setSheet("delete")} testID="row-delete" />
        </Card>

        <SectionTitle title="Legal" />
        <Card style={{ padding: 0 }} testID="legal-card">
          <Row icon="document-text-outline" title="Terms of Service" subtitle={user?.legal?.terms_version ? `Accepted v${user.legal.terms_version}` : undefined} onPress={() => (LEGAL.terms ? Linking.openURL(LEGAL.terms) : router.push("/legal?doc=terms" as any))} testID="row-terms" />
          <Row icon="lock-closed-outline" title="Privacy Policy" subtitle={user?.legal?.privacy_version ? `Accepted v${user.legal.privacy_version}` : undefined} onPress={() => (LEGAL.privacy ? Linking.openURL(LEGAL.privacy) : router.push("/legal?doc=privacy" as any))} testID="row-privacy-policy" />
        </Card>
        <Text style={styles.version}>NomNom · {user?.email}</Text>
      </ScrollView>

      <Sheet visible={sheet === "personal"} onClose={() => setSheet(null)} title="Personal information">
        <Field label="Name" value={name} onChangeText={setName} testID="personal-name" />
        <Field label="Username" value={username} onChangeText={setUsername} autoCapitalize="none" hint="Letters, numbers, underscores. Shown to friends instead of your email." testID="personal-username" />
        <Button title="Save" onPress={savePersonal} loading={busy} style={{ marginTop: spacing.sm }} testID="personal-save" />
      </Sheet>
      <Sheet visible={sheet === "nomname"} onClose={() => setSheet(null)} title="Nom Name" testID="nom-name-sheet">
        <Text style={styles.sub}>{"Give your Nom a name. It's saved to your account and shows throughout the app. Letters, numbers, spaces, apostrophes and hyphens; up to 20 characters."}</Text>
        <Field label="Name" value={nomNameDraft} onChangeText={setNomNameDraft} maxLength={20} placeholder="Nom" testID="nom-name-input" />
        <View style={{ flexDirection: "row", gap: spacing.sm }}>
          <Button title="Reset to Nom" variant="secondary" onPress={() => setNomNameDraft("Nom")} testID="nom-name-reset" />
          <Button title="Save" onPress={saveNomName} loading={busy} style={{ flex: 1 }} testID="nom-name-save" />
        </View>
      </Sheet>
      <Sheet visible={sheet === "notifications"} onClose={() => setSheet(null)} title="Notifications">
        {!remindersSupported && <Text style={styles.sub}>Reminders are delivered on your phone — they aren't available in the web preview.</Text>}
        {remindersSupported && <Text style={styles.sub}>Reminders are scheduled on this device at sensible times (breakfast 8:00, lunch 12:30, dinner 18:30, water every few hours, streak 20:30). Never guilt-based.</Text>}
        {(permState === "blocked" || permState === "denied") && (
          <View style={styles.permBox} testID="notif-perm-box">
            <Text style={styles.permText}>Notifications are turned off for NomNom. Enable them in Settings to receive Buddy's reminders.</Text>
            <Button title="Open Settings" size="sm" variant="secondary" onPress={openNotificationSettings} />
          </View>
        )}
        <Text style={styles.sub}>Choose what {nomName} can remind you about. Delivery requires the store build with push enabled.</Text>
        {NOTIF.map(n => <Row key={n.key} title={n.label} subtitle={n.sub} right={<Switch value={!!user?.notifications?.[n.key]} onValueChange={v => toggle("notifications", n.key, v)} trackColor={{ true: colors.brandPrimary }} />} />)}
      </Sheet>
      <Sheet visible={sheet === "privacy"} onClose={() => setSheet(null)} title="Privacy">
        <Text style={styles.sub}>Your weight, calories, meal history and feeling check-ins are never shared. These control what friends can see.</Text>
        {PRIV.map(n => <Row key={n.key} title={n.label} right={<Switch value={!!user?.privacy?.[n.key]} onValueChange={v => toggle("privacy", n.key, v)} trackColor={{ true: colors.brandPrimary }} />} />)}
      </Sheet>
      <Sheet visible={sheet === "exerciseinfo"} onClose={() => setSheet(null)} title="Exercise calories" testID="exercise-info-sheet">
        <Text style={styles.sub}>When enabled, estimated calories burned from logged exercise are added to your available calories for the day. When disabled, exercise is tracked without changing your calorie target.</Text>
        <Button title="Got it" variant="secondary" onPress={() => setSheet(null)} style={{ marginTop: spacing.sm }} testID="exercise-info-close" />
      </Sheet>
      <Sheet visible={sheet === "units"} onClose={() => setSheet(null)} title="Units">
        <Row title="Imperial" subtitle="lb, ft/in, fl oz" onPress={() => { setUnits("imperial"); setSheet(null); }} right={units === "imperial" ? <Icon name="checkmark" color={colors.brandPrimary} /> : undefined} />
        <Row title="Metric" subtitle="kg, cm, L" onPress={() => { setUnits("metric"); setSheet(null); }} right={units === "metric" ? <Icon name="checkmark" color={colors.brandPrimary} /> : undefined} />
      </Sheet>
      <Sheet visible={sheet === "delete"} onClose={() => setSheet(null)} title="Delete account">
        <Text style={styles.sub}>This permanently deletes your account, profile, food/water/exercise/weight logs, meal photos, feeling check-ins, saved meals, friendships, posts and {nomName}. Invite records are anonymized. This cannot be undone.</Text>
        <Card style={{ gap: spacing.xs }} testID="delete-subscription-warning">
          <Text style={[styles.sub, { fontWeight: "700" }]}>Have a NomNom Premium subscription?</Text>
          <Text style={styles.sub}>Deleting your account does <Text style={{ fontWeight: "700" }}>not</Text> cancel it — subscriptions are billed by {Platform.OS === "ios" ? "Apple" : "Google"}, not NomNom. Cancel it in your {Platform.OS === "ios" ? "Apple ID" : "Google Play"} subscriptions first if you don't want to be charged again.</Text>
          <Button title={Platform.OS === "ios" ? "Open Apple subscriptions" : "Open Google Play subscriptions"} variant="secondary" size="sm" onPress={() => Linking.openURL(manageUrl)} testID="delete-manage-subscription" />
        </Card>
        <Field label='Type "DELETE" to confirm' value={deleteText} onChangeText={setDeleteText} autoCapitalize="characters" testID="delete-confirm-input" />
        <Button title="Delete my account" variant="danger" onPress={deleteAccount} loading={busy} disabled={deleteText.trim().toUpperCase() !== "DELETE"} style={{ marginTop: spacing.sm }} testID="delete-confirm" />
      </Sheet>
    </View>
  );
}

function Target({ label, v, c }: { label: string; v: string; c?: string }) {
  const { colors, styles } = useThemeStyles(createStyles);
  c ??= colors.onSurface;
  return <View style={{ alignItems: "center", minWidth: 56 }}><Text style={[styles.tv, { color: c }]}>{v}</Text><Text style={styles.tl}>{label}</Text></View>;
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  rowRight: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  infoBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  subscriptionBody: { padding: spacing.lg, gap: spacing.lg, borderBottomWidth: 1, borderBottomColor: colors.divider },
  subscriptionHeader: { flexDirection: "row", gap: spacing.md, alignItems: "center" },
  subscriptionIcon: { width: 46, height: 46, borderRadius: 15, backgroundColor: colors.premium + "1A", alignItems: "center", justifyContent: "center" },
  permBox: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm, marginBottom: spacing.sm },
  permText: { fontSize: fontSize.sm, color: colors.onSurface, lineHeight: 20 },
  wrap: { paddingHorizontal: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xxxl },
  hero: { flexDirection: "row", alignItems: "center", gap: spacing.md, marginBottom: spacing.sm },
  name: { fontSize: fontSize.xl, fontWeight: "800", color: colors.onSurface },
  handle: { fontSize: fontSize.sm, color: colors.textSecondary, fontWeight: "600" },
  big: { fontSize: fontSize.lg, fontWeight: "800", color: colors.onSurface },
  sub: { fontSize: fontSize.sm, color: colors.textSecondary, lineHeight: 20 },
  targets: { flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: spacing.sm },
  tv: { fontSize: fontSize.md, fontWeight: "800" },
  tl: { fontSize: 10, color: colors.textSecondary, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.3 },
  link: { fontSize: fontSize.sm, fontWeight: "700", color: colors.brandPrimary },
  version: { textAlign: "center", fontSize: fontSize.xs, color: colors.muted, marginTop: spacing.md },
});
