// Per-mutation Nom feedback, including changes too small to alter a rounded score (ported from buddy_reactions.py).
// Time-aware: a log is judged against the pace expected at this hour of the day, not against the full-day goal.
import { randomUUID } from "node:crypto";
import { localNow, localToday, pyRound } from "./core";
import type { User } from "./auth";
import { buildDaySummary, type DaySummary } from "./nutrition";
import { expectedDayFraction } from "./nomState";

type ReactionSummary = Pick<DaySummary, "date" | "targets" | "calories_in" | "protein_g" | "water_ml" | "entries"> & { exercise_adjustment?: number };

/** Time-aware progress value used only for the short-lived reaction after a log. */
export function progressValue(summary: ReactionSummary, hour: number): number {
  const target = summary.targets;
  const fraction = expectedDayFraction(hour);
  const waterFraction = expectedDayFraction(hour, 6, 22);
  const net = Math.max(0.0, summary.calories_in - (summary.exercise_adjustment ?? 0));
  const closeness = (actual: number, expected: number, tolerance: number) =>
    expected <= 0 ? 1.0 : Math.max(0.0, 1.0 - Math.max(0.0, Math.abs(actual - expected) - tolerance) / Math.max(expected, 1.0));
  const expectedCal = target.calories * fraction;
  const expectedProtein = target.protein_g * fraction;
  const expectedWater = target.water_ml * waterFraction;
  const calories = 40 * closeness(net, expectedCal, Math.max(target.calories * 0.06, expectedCal * 0.28));
  const protein = 30 * closeness(summary.protein_g, expectedProtein, Math.max(target.protein_g * 0.10, expectedProtein * 0.30));
  const water = 20 * closeness(summary.water_ml, expectedWater, Math.max(target.water_ml * 0.12, expectedWater * 0.35));
  // Logging itself is useful behavior; reward consistency without letting it dominate nutrition pace.
  const logging = Math.min(summary.entries ?? 0, 3) * (10 / 3);
  return calories + protein + water + logging;
}

export function reactionFor<S extends ReactionSummary>(before: S, after: S, kind: string, hour: number) {
  const delta = progressValue(after, hour) - progressValue(before, hour);
  const target = after.targets;
  const netBefore = Math.max(0.0, before.calories_in - (before.exercise_adjustment ?? 0));
  const netAfter = Math.max(0.0, after.calories_in - (after.exercise_adjustment ?? 0));
  const overBefore = netBefore - target.calories;
  const overAfter = netAfter - target.calories;
  const mildOver = Math.max(100.0, target.calories * 0.05);
  const sleepyOver = Math.max(225.0, target.calories * 0.12);
  const proteinGain = (after.protein_g ?? 0) - (before.protein_g ?? 0);
  const waterGain = (after.water_ml ?? 0) - (before.water_ml ?? 0);
  let direction: string;
  let message: string;
  if (kind === "weight") [direction, message] = ["noted", "Weight check-in saved. One data point is just one data point."];
  else if (kind === "exercise") [direction, message] = ["improved", "Workout logged — nice work showing up!"];
  else if (overAfter >= sleepyOver && overAfter > overBefore) [direction, message] = ["worsened", "Feeling full and sleepy — today's log is well above your target."];
  else if (overAfter >= mildOver && overAfter > overBefore) [direction, message] = ["noted", "A little over today's target. No need to overcorrect."];
  else if (kind === "water" && waterGain > 0) [direction, message] = ["improved", "Hydration boost! That cup moved you closer to today's pace."];
  else if (kind === "food" && (before.entries ?? 0) === 0 && (after.entries ?? 0) > 0) [direction, message] = ["improved", "First meal logged — nice start to the day!"];
  else if (kind === "food" && proteinGain >= 20) [direction, message] = ["improved", "Nice protein boost!"];
  else if (delta > 0.25) [direction, message] = ["improved", "A little closer to your pace for this time of day!"];
  else if (delta < -2.0) [direction, message] = ["noted", "Logged. You're a bit ahead of today's pace right now."];
  else [direction, message] = ["noted", "Noted! Every check-in helps keep the day accurate."];
  return { id: randomUUID().replaceAll("-", ""), date: after.date, kind, direction, change: pyRound(delta, 6), message, summary: after };
}

/** The Python @react_to_log(kind) decorator: summary before, run the handler, summary after, add `buddy_reaction`. */
export async function reactToLog<T extends Record<string, any>>(kind: string, user: User, tz: number, handler: () => Promise<T>) {
  const today = localToday(tz);
  const before = await buildDaySummary(user, today, tz);
  const result = await handler();
  const after = await buildDaySummary(user, today, tz);
  return { ...result, buddy_reaction: reactionFor(before, after, kind, localNow(tz).getUTCHours()) };
}
