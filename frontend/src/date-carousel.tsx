// Centered date carousel for Daily History: the selected day is the large card in the middle, neighbours shrink and fade
// with distance (small → medium → large → [SELECTED] → large → medium → small). Snaps to exactly one date.
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import Animated, { Extrapolation, interpolate, runOnUI, scrollTo as uiScrollTo, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, type SharedValue } from "react-native-reanimated";
import { BuddyAvatar } from "@/src/buddy";
import type { BuddyState } from "@/src/api";
import { useThemeStyles, ThemeColors, fontSize, radius, spacing } from "@/src/theme";
import { addDaysISO, todayISO, dayName, fmtNum } from "@/src/units";

export type CarouselDay = { date: string; state: BuddyState; hasEntries: boolean; calories?: number; protein?: number; dayLabel?: string };

const ITEM_W = 132;   // snap interval (card is 156 wide; neighbours are scaled down so they tuck in beside it)

export function DateCarousel({ days: allDays, selected, onSelect, onOpen, equipped }: { days: CarouselDay[]; selected: string; onSelect: (date: string) => void; onOpen: (date: string) => void; equipped?: any }) {
  // Past days, today and tomorrow (food can be planned a day ahead); nothing further out.
  const lastDay = addDaysISO(todayISO(), 1);
  const days = useMemo(() => allDays.filter(d => d.date <= lastDay), [allDays, lastDay]);
  const { styles } = useThemeStyles(createStyles);
  const { width: windowW } = useWindowDimensions();
  // Measure the carousel's own width (it sits inside padded screen content) so the selected card is dead-centred.
  const [trackW, setTrackW] = React.useState(0);
  const width = trackW || windowW;
  const sidePad = Math.max(0, (width - ITEM_W) / 2);
  const listRef = useAnimatedRef<Animated.ScrollView>();
  const selectedIndex = Math.max(0, days.findIndex(d => d.date === selected));
  const x = useSharedValue(selectedIndex * ITEM_W);
  const positioned = useRef(false);
  const lastReported = useRef(selected);
  const today = todayISO();
  const yesterday = useMemo(() => { const y = new Date(); y.setDate(y.getDate() - 1); return `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, "0")}-${String(y.getDate()).padStart(2, "0")}`; }, []);

  const onScroll = useAnimatedScrollHandler({ onScroll: e => { x.value = e.contentOffset.x; } });

  const report = useCallback((idx: number) => {
    const d = days[Math.min(days.length - 1, Math.max(0, idx))];
    if (d && d.date !== lastReported.current) { lastReported.current = d.date; onSelect(d.date); }
  }, [days, onSelect]);

  // Initial position: Today (or the given selection) centred without animation, once the track has its size.
  useEffect(() => { positioned.current = false; }, [days.length]);
  const centreInitial = () => {
    if (positioned.current || !days.length) return;
    positioned.current = true;
    const offset = selectedIndex * ITEM_W;
    x.value = offset;
    go(offset, false);
  };
  // Scroll on the UI thread via Reanimated so it works identically on iOS, Android and web.
  const go = (offset: number, animated: boolean) => { runOnUI(() => { "worklet"; uiScrollTo(listRef, offset, 0, animated); })(); };
  const scrollTo = (idx: number) => go(idx * ITEM_W, true);

  return (
    <Animated.ScrollView
      ref={listRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      snapToInterval={ITEM_W}
      decelerationRate="fast"
      disableIntervalMomentum
      bounces={false}
      onScroll={onScroll}
      scrollEventThrottle={16}
      onMomentumScrollEnd={e => report(Math.round(e.nativeEvent.contentOffset.x / ITEM_W))}
      onScrollEndDrag={e => { const v = e.nativeEvent.velocity?.x ?? 0; if (Math.abs(v) < 0.05) report(Math.round(e.nativeEvent.contentOffset.x / ITEM_W)); }}
      onContentSizeChange={centreInitial}
      onLayout={(e: LayoutChangeEvent) => { const w = e.nativeEvent.layout.width; if (Math.abs(w - trackW) > 1) { setTrackW(w); positioned.current = false; } centreInitial(); }}
      contentOffset={{ x: selectedIndex * ITEM_W, y: 0 }}
      contentContainerStyle={{ paddingHorizontal: sidePad, alignItems: "center" }}
      style={styles.list}
      testID="daily-history"
    >
      {days.map((item, index) => (
        <DayCard key={item.date} item={item} index={index} x={x} isToday={item.date === today} isYesterday={item.date === yesterday} isFuture={item.date > today} onPress={() => { scrollTo(index); report(index); }} onOpen={() => onOpen(item.date)} equipped={equipped} />
      ))}
    </Animated.ScrollView>
  );
}

function DayCard({ item, index, x, isToday, isYesterday, isFuture, onPress, onOpen, equipped }: { item: CarouselDay; index: number; x: SharedValue<number>; isToday: boolean; isYesterday: boolean; isFuture: boolean; onPress: () => void; onOpen: () => void; equipped?: any }) {
  const { styles } = useThemeStyles(createStyles);
  const d = useMemo(() => new Date(item.date + "T12:00:00"), [item.date]);
  const anim = useAnimatedStyle(() => {
    const dist = Math.abs(index - x.value / ITEM_W);  // distance from the centre slot, in cards
    const scale = interpolate(dist, [0, 1, 2, 3], [1, 0.8, 0.64, 0.54], Extrapolation.CLAMP);
    const opacity = interpolate(dist, [0, 1, 2, 3], [1, 0.75, 0.5, 0.35], Extrapolation.CLAMP);
    return { transform: [{ scale }], opacity, zIndex: Math.round(100 - dist * 10) };
  });
  const title = isToday ? "Today" : isYesterday ? "Yesterday" : isFuture ? "Tomorrow" : dayName(item.date);
  return (
    <Animated.View style={[styles.slot, anim]}>
      <Pressable onPress={() => { if (Math.abs(index - x.value / ITEM_W) < 0.5) { onOpen(); } else onPress(); }} accessibilityRole="button" accessibilityLabel={`View log for ${isFuture ? "tomorrow" : item.date}`} testID={`history-${item.date}`} style={({ pressed }) => [styles.card, pressed && { opacity: 0.75 }]}>
        <Text style={styles.histDay}>{title}</Text>
        <Text style={styles.histLabel}>{d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</Text>
        <BuddyAvatar state={item.hasEntries ? item.state : "neutral"} equipped={equipped} size={64} animate={false} />
        {item.hasEntries ? <Text style={styles.histLabel}>{item.dayLabel}</Text> : null}
        <Text style={styles.histCalories}>{item.hasEntries ? `${fmtNum(item.calories ?? 0)} kcal` : "No entries"}</Text>
        <Text style={styles.histLabel}>{item.hasEntries ? `${Math.round(item.protein ?? 0)}g protein` : isFuture ? "Plan ahead" : "View day"}</Text>
      </Pressable>
    </Animated.View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  list: { flexGrow: 0 },
  slot: { width: ITEM_W, alignItems: "center", justifyContent: "center", paddingVertical: spacing.xs },
  card: { width: 156, padding: spacing.md, gap: 4, borderRadius: radius.lg, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border, alignItems: "center" },
  histCalories: { fontSize: fontSize.md, fontWeight: "800", color: colors.onSurface, marginTop: 4 },
  histDay: { fontSize: fontSize.md, fontWeight: "800", color: colors.onSurface },
  histLabel: { fontWeight: "700", color: colors.textSecondary, fontSize: fontSize.sm },
});
