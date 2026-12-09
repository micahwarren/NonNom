// Run: node --test frontend/scripts/test-nom-motion.ts
// Guards the Nom motion language + rig limb anchors: every engine animation has bounded, finite motion; arm poses are
// defined for every state; limbs stay attached to every body shape × body state; outfits declare sleeves consistently.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ARM_ANGLE, MOTION, SECONDARY, armPose, canBlink, nextBlink, nextGlance } from "../src/nom-motion.ts";
import { nomRig } from "../src/nom-rig.ts";

const root = new URL("..", import.meta.url).pathname;
const ANIMATIONS = ["idle", "slow_idle", "bounce", "celebrate", "shiver", "jitter", "stiff"] as const;
const EXPRESSIONS = ["neutral", "happy", "joyful", "sad", "tired", "sick", "stressed", "sore", "hungry", "stuffed", "thirsty", "energetic"] as const;
const BODIES = ["normal", "full", "bloated", "slim"] as const;
const SHAPES = ["shape_round", "shape_squircle", "shape_bean", "shape_dumpling", "shape_cloud", "shape_drop"];

test("every engine animation has a finite, bounded motion spec (no frantic or linear-feeling values)", () => {
  for (const a of ANIMATIONS) {
    const m = MOTION[a];
    assert.ok(m, a);
    for (const v of Object.values(m)) assert.ok(Number.isFinite(v), `${a} ${v}`);
    assert.ok(m.bounce >= 0 && m.bounce <= 10, `${a} bounce`);
    assert.ok(m.period >= 150 && m.period <= 6000, `${a} period`);
    assert.ok(m.squash >= 0 && m.squash <= 0.1, `${a} squash`);
    assert.ok(m.tilt >= 0 && m.tilt <= 6 && m.sway >= 0 && m.sway <= 2 && m.drop >= 0 && m.drop <= 4, `${a} secondary`);
  }
  assert.ok(MOTION.celebrate.bounce > MOTION.bounce.bounce && MOTION.bounce.bounce > MOTION.idle.bounce, "energy ladder");
  assert.ok(MOTION.idle.squash > 0, "idle breathes");
  assert.ok(SECONDARY.hatLag > 0 && SECONDARY.hatLag < 0.5);
});

test("arm pose is defined for every expression × animation × body and maps the key moments", () => {
  for (const animation of ANIMATIONS) for (const facialExpression of EXPRESSIONS) for (const bodyState of BODIES) {
    const pose = armPose({ animation, facialExpression, bodyState });
    assert.ok(ARM_ANGLE[pose], `${animation}/${facialExpression}/${bodyState} → ${pose}`);
  }
  assert.equal(armPose({ animation: "celebrate", facialExpression: "joyful", bodyState: "normal" }), "up");
  assert.equal(armPose({ animation: "slow_idle", facialExpression: "stuffed", bodyState: "full" }), "belly");
  assert.equal(armPose({ animation: "shiver", facialExpression: "sick", bodyState: "normal" }), "hug");
  assert.equal(armPose({ animation: "slow_idle", facialExpression: "tired", bodyState: "normal" }), "droop");
  assert.equal(armPose({ animation: "idle", facialExpression: "neutral", bodyState: "normal" }), "rest");
  assert.equal(armPose({ animation: "bounce", facialExpression: "happy", bodyState: "normal" }), "cheer");
});

test("blink/glance timing is natural and deterministic for a given random draw", () => {
  assert.deepEqual(nextBlink(0), { delay: 2800, double: true });
  assert.deepEqual(nextBlink(0.99).double, false);
  for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
    const b = nextBlink(r), g = nextGlance(r);
    assert.ok(b.delay >= 2800 && b.delay <= 5200);
    assert.ok(g.delay >= 3500 && g.delay <= 6500 && Math.abs(g.dx) >= 1.2 && Math.abs(g.dx) <= 2.6 && g.hold >= 700 && g.hold <= 1300);
  }
  for (const e of ["stuffed", "joyful", "energetic", "tired", "sick", "sore"] as const) assert.equal(canBlink(e), false, e);
  for (const e of ["neutral", "happy", "sad", "stressed", "hungry", "thirsty"] as const) assert.equal(canBlink(e), true, e);
});

test("limbs stay attached on every shape × body state: arms at shoulder height, feet under the body, nothing floating", () => {
  for (const shape of SHAPES) for (const body of BODIES) {
    const r = nomRig(shape, body);
    assert.ok(r.armY > r.eyeY && r.armY < r.waistY, `${shape}/${body} arm root between eyes and waist`);
    assert.ok(r.armLen >= 14 && r.armLen <= 22 && r.armW >= 7 && r.armW <= 12, `${shape}/${body} arm proportions`);
    assert.ok(r.armY + r.armLen <= r.height + 2, `${shape}/${body} resting arm does not reach past the feet`);
    assert.ok(r.footY >= r.height - 4 && r.footY < r.height, `${shape}/${body} feet tucked under the hem`);
    const footW = r.footW * 0.72;
    assert.ok(r.footL + 1 + footW < r.width - r.footL - 1 - footW, `${shape}/${body} feet do not overlap`);
    assert.ok(r.footL + footW * 2 + 4 <= r.width, `${shape}/${body} feet inside silhouette width`);
  }
  // fuller bodies keep the same limb height ratio so outfits/sleeves line up
  assert.ok(Math.abs(nomRig("shape_round", "full").armY / nomRig("shape_round", "full").height - nomRig("shape_round", "normal").armY / 60) < 0.05);
});

test("outfit sleeves: every outfit declares a sleeve rule and the renderer has a fabric kit for all of them", () => {
  const src = readFileSync(root + "src/nom-outfit.ts" + "x", "utf8");
  const fabricIds = [...src.matchAll(/outfit_[a-z]+/g)].map(m => m[0]).filter(id => id !== "outfit_none");
  const ids = new Set(fabricIds);
  assert.ok(ids.size >= 10); // the premium wardrobe drop (Oct 2026) added outfits
  const sleeveBlock = src.slice(src.indexOf("const SLEEVE"), src.indexOf("export const OUTFIT_IDS"));
  for (const id of ids) assert.ok(sleeveBlock.includes(id), `sleeve rule for ${id}`);
  for (const id of ids) assert.ok(src.includes(`outfit === "${id}"`), `details for ${id}`);
  assert.match(src, /hem band/);
  assert.match(src, /sheen/);
});

test("renderer wiring: limbs + secondary motion are in the avatar, legacy static scale animation is gone, API unchanged", () => {
  const buddy = readFileSync(root + "src/buddy.tsx", "utf8");
  for (const needle of ["<NomFeet", "<NomArms", "hatStyle", "shadowStyle", "scaleX: sx.value", "scaleY: sy.value", 'transformOrigin: "bottom center"', "armPose(n)", "outfitSleeve(eq.outfit)"]) assert.ok(buddy.includes(needle), needle);
  assert.ok(!buddy.includes("{ scale: sc.value }"), "uniform scale replaced by squash & stretch");
  // Regression (native freeze after logging): no animation completion callbacks may restart loops — they also fire on
  // cancel/unmount and would leak infinite UI-thread animations every time a Nom banner/celebration disappears.
  assert.ok(!/withTiming\([^;]*\{ duration: \d+ \}, \(\) =>/.test(buddy), "no withTiming completion callbacks in buddy.tsx");
  assert.ok(!/withSpring\([^;]*, \(\) =>/.test(buddy), "no withSpring completion callbacks in buddy.tsx");
  assert.match(buddy, /function BuddyAvatar(?:Impl)?\(\{ state = "neutral", nom, equipped, size = 120, animate = true, showBackground = true, level = 1, testID, reactionKey \}/);
  for (const id of ["-body-", "-full-tummy", "-expression", "-full-signs"]) assert.ok(buddy.includes(id), `testID ${id} preserved`);
  const face = readFileSync(root + "src/buddy-face.tsx", "utf8");
  assert.match(face, /canBlink\(e\)/);
  assert.match(face, /const shut = \(\) => withSequence/); // fresh animation object per blink
  assert.match(face, /clearTimeout\(t1\); clearTimeout\(t2\); clearTimeout\(t3\)/); // timers are cleaned up
});
