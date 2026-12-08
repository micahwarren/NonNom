// Per-mutation Buddy feedback, including changes too small to alter a rounded score (ported from buddy_reactions.py).
import { randomUUID } from "node:crypto";
import { localToday, pyRound } from "./core";
import type { User } from "./auth";
import { buildDaySummary, type DaySummary } from "./nutrition";

export function progressValue(summary: DaySummary): number {
  const target = summary.targets;
  const net = summary.calories_in - summary.calories_burned;
  const calories = 40 * (1 - Math.abs(net - target.calories) / Math.max(target.calories, 1));
  const protein = 30 * Math.min(summary.protein_g / Math.max(target.protein_g, 1), 1);
  const water = 20 * Math.min(summary.water_ml / Math.max(target.water_ml, 1), 1);
  const carbs = 5 * (1 - Math.abs(summary.carbs_g - target.carbs_g) / Math.max(target.carbs_g, 1));
  const fat = 5 * (1 - Math.abs(summary.fat_g - target.fat_g) / Math.max(target.fat_g, 1));
  return calories + protein + water + carbs + fat;
}

export function reactionFor(before: DaySummary, after: DaySummary, kind: string) {
  const delta = progressValue(after) - progressValue(before);
  const overBefore = before.calories_in - before.targets.calories;
  const overAfter = after.calories_in - after.targets.calories;
  let direction: string;
  let message: string;
  if (kind === "weight") [direction, message] = ["noted", "Weight check-in saved!"];
  else if (overAfter >= 100 && overAfter > overBefore) [direction, message] = ["worsened", "Feeling full and sleepy..."];
  else if (delta > 1e-9) [direction, message] = ["improved", "A little closer to your targets!"];
  else if (delta < -1e-9) [direction, message] = ["worsened", "A little further from your targets..."];
  else [direction, message] = ["noted", "Noted! Every check-in counts."];
  return { id: randomUUID().replaceAll("-", ""), date: after.date, kind, direction, change: pyRound(delta, 6), message, summary: after };
}

/** The Python @react_to_log(kind) decorator: summary before, run the handler, summary after, add `buddy_reaction`. */
export async function reactToLog<T extends Record<string, any>>(kind: string, user: User, tz: number, handler: () => Promise<T>) {
  const today = localToday(tz);
  const before = await buildDaySummary(user, today, tz);
  const result = await handler();
  const after = await buildDaySummary(user, today, tz);
  return { ...result, buddy_reaction: reactionFor(before, after, kind) };
}
