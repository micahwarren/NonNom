// Nom motion language — one place that turns an engine animation + expression into physical motion numbers.
// Pure (no React / RN imports) so it is unit-tested in scripts/test-nom-motion.ts. Values live in the 64x60 design space
// and are multiplied by u = size/100 at render time. Principles: squash & stretch (volume preserved: scaleX moves
// against scaleY), soft easing, small secondary motion (hat lag, ground shadow), nothing linear, nothing frantic.
import type { NomAnimation, NomExpression, NomState } from "./nom-state";

export type MotionSpec = {
  /** vertical hop height (design units) */ bounce: number;
  /** full cycle length in ms */ period: number;
  /** max squash amount (0.06 = 6 % shorter + ~6 % wider at the bottom of a hop) */ squash: number;
  /** side-to-side tilt in degrees */ tilt: number;
  /** horizontal shake in design units */ sway: number;
  /** resting sink below the baseline (tired / full bodies sit lower) */ drop: number;
};

export const MOTION: Record<NomAnimation, MotionSpec> = {
  idle:      { bounce: 1.6, period: 2600, squash: 0.022, tilt: 0,   sway: 0,   drop: 0 },
  slow_idle: { bounce: 0.8, period: 3400, squash: 0.016, tilt: 1.6, sway: 0,   drop: 3 },
  bounce:    { bounce: 6,   period: 920,  squash: 0.06,  tilt: 0,   sway: 0,   drop: 0 },
  celebrate: { bounce: 8.5, period: 820,  squash: 0.08,  tilt: 5,   sway: 0,   drop: 0 },
  shiver:    { bounce: 0,   period: 190,  squash: 0.006, tilt: 1.4, sway: 0.6, drop: 2 },
  jitter:    { bounce: 0.8, period: 260,  squash: 0.01,  tilt: 0,   sway: 1.2, drop: 0 },
  stiff:     { bounce: 0,   period: 5200, squash: 0.012, tilt: 0,   sway: 0,   drop: 3 },
};

/** Arm poses. Angles are degrees for the LEFT arm, measured from "hanging straight down"; the right arm mirrors. */
export type ArmPose = "rest" | "cheer" | "up" | "belly" | "hug" | "droop";
export const ARM_ANGLE: Record<ArmPose, { angle: number; lift: number }> = {
  rest:  { angle: 14,  lift: 0 },   // relaxed, slightly away from the body
  cheer: { angle: 55,  lift: 1 },   // happy — arms out and a little up
  up:    { angle: 150, lift: 2 },   // celebration — arms straight up
  belly: { angle: -38, lift: 4 },   // full — hands resting on the tummy
  hug:   { angle: -55, lift: 1 },   // cold / sick — arms wrapped around itself
  droop: { angle: 4,   lift: -1 },  // tired — arms hang
};

export function armPose(n: Pick<NomState, "animation" | "facialExpression" | "bodyState">): ArmPose {
  if (n.animation === "celebrate") return "up";
  if (n.animation === "shiver") return "hug";
  if (n.facialExpression === "stuffed" || n.bodyState === "full" || n.bodyState === "bloated") return "belly";
  if (n.facialExpression === "tired" || n.facialExpression === "sick" || n.facialExpression === "sad" || n.facialExpression === "sore") return "droop";
  if (n.animation === "bounce" || n.facialExpression === "joyful" || n.facialExpression === "energetic") return "cheer";
  return "rest";
}

/** Eyes: which expressions have open, blinkable eyes (closed / arc / sleepy eyes never blink). */
export function canBlink(e: NomExpression) {
  return !(e === "stuffed" || e === "joyful" || e === "energetic" || e === "tired" || e === "sick" || e === "sore");
}

/** Next blink delay: natural 2.8–5.2 s, ~20 % of blinks are quick doubles. Deterministic when `r` is supplied (tests). */
export function nextBlink(r = Math.random()) {
  return { delay: 2800 + Math.floor(r * 2400), double: r < 0.2 };
}

/** Eye drift target in design units: small glances left/right every 3.5–6.5 s, back to center after `hold` ms. */
export function nextGlance(r = Math.random()) {
  const dir = r < 0.5 ? -1 : 1;
  return { delay: 3500 + Math.floor(r * 3000), dx: dir * (1.2 + (r * 7) % 1.4), hold: 700 + Math.floor(r * 600) };
}

/** Secondary motion: how much the hat lags behind a hop (fraction of body travel, inverted) and the ground shadow shrinks. */
export const SECONDARY = { hatLag: 0.14, shadowShrinkPerUnit: 0.03, shadowFadePerUnit: 0.012 };
