// Run: node --test frontend/scripts/test-achievement-celebration.ts
// Regression for the "log an exercise → app freezes" bug: the achievement celebration (a root-level RN <Modal>) must never
// be scheduled while a native modal screen is open. iOS silently drops a presentation from a root that is already
// presenting, and the resulting shadow modal blocks all touches once that screen closes (facebook/react-native#50399).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODAL_ROUTES, SETTLE_MS, celebrationDelay } from "../src/achievement-events.ts";

const root = new URL("..", import.meta.url).pathname;

test("unlocks earned on any native-modal screen are held (null), not shown after a cap", () => {
  for (const route of MODAL_ROUTES) assert.equal(celebrationDelay(route), null, route);
  assert.equal(celebrationDelay("exercise"), null, "Log Exercise stays open after logging — the original freeze path");
});

test("unlocks on non-modal routes wait for the native dismiss animation to settle", () => {
  for (const route of ["(tabs)", "saved", "achievements", "customize", "friends", undefined]) {
    assert.equal(celebrationDelay(route), SETTLE_MS, String(route));
  }
  assert.ok(SETTLE_MS >= 400, "must outlast the ~350ms UIKit modal dismiss");
});

test("MODAL_ROUTES matches every presentation: 'modal' screen declared in app/_layout.tsx", () => {
  const layout = readFileSync(`${root}/app/_layout.tsx`, "utf8");
  const declared = [...layout.matchAll(/<Stack\.Screen name="([^"]+)" options=\{\{ presentation: "modal" \}\}/g)].map(m => m[1]);
  assert.ok(declared.length > 0, "layout declares modal screens");
  assert.deepEqual(new Set(declared), MODAL_ROUTES);
});

test("the celebration component no longer presents on top of a modal screen", () => {
  const src = readFileSync(`${root}/src/achievement-celebration.tsx`, "utf8");
  assert.ok(!/HOLD_CAP/.test(src), "HOLD_CAP path (present after N ms while still on a modal screen) must not come back");
  assert.ok(/delay === null\) return null/.test(src), "renders nothing while on a modal route");
  assert.ok(/if \(!pending\.length \|\| delay === null\) return;/.test(src), "no timer is armed while on a modal route");
});
