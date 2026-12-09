import type { Achievement } from "./api";

export type UnlockedAchievement = Pick<Achievement, "id" | "name" | "description" | "icon"> & { reward?: string | null; reward_name?: string | null; unlocked_at?: string };
const listeners = new Set<(items: UnlockedAchievement[]) => void>();
export function publishAchievements(items: UnlockedAchievement[]) { listeners.forEach(l => l(items)); }
export function subscribeAchievements(l: (items: UnlockedAchievement[]) => void) { listeners.add(l); return () => { listeners.delete(l); }; }

// Root-stack screens presented as native iOS modals (see app/_layout.tsx). The celebration is a React Native <Modal>
// rendered at the root, so UIKit can only present it when nothing else is presented from the root. Presenting it while one
// of these screens is open fails silently, and the "shadow" modal then blocks every touch once the screen closes
// (facebook/react-native#50399). It also must not present while such a screen is still animating out.
export const MODAL_ROUTES = new Set(["paywall", "scan", "barcode", "describe", "search", "weight", "exercise", "feed-me"]);
export const SETTLE_MS = 450; // native dismiss animation (~350ms) + margin

/** Delay before newly unlocked achievements may be shown, or null to hold them until the route changes. */
export function celebrationDelay(route: string | undefined): number | null {
  return MODAL_ROUTES.has(route ?? "") ? null : SETTLE_MS;
}
