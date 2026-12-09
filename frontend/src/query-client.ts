// One QueryClient for the whole app; the provider in app/_layout.tsx uses
// this instance. Import it for cache calls outside components, for example
// queryClient.invalidateQueries or setQueryData in websocket or push
// handlers; inside components useQueryClient() returns this same instance.
import { QueryClient } from "@tanstack/react-query";
import { api, DaySummary } from "./api";

export const queryClient = new QueryClient();

// Home warm-up: today's summary is fetched during the launch intro so Home paints real numbers on its first frame
// instead of skeletons + zero calories. Keyed per user so a sign-out/sign-in can never surface another account's day.
const homeSummaryKey = (userId: string) => ["summary-today", userId];

/** Fetch today's summary into the cache. Errors are swallowed here; Home reloads and reports them normally. */
export async function prefetchHomeSummary(userId: string) {
  try { queryClient.setQueryData(homeSummaryKey(userId), await api.summaryToday()); } catch {}
}

/** One-shot: hand the warmed summary to Home if it is still fresh (< 60 s), then drop it. */
export function takeHomeSummary(userId: string | undefined): DaySummary | null {
  if (!userId) return null;
  const key = homeSummaryKey(userId);
  const state = queryClient.getQueryState<DaySummary>(key);
  if (!state?.data || Date.now() - state.dataUpdatedAt > 60_000) return null;
  queryClient.removeQueries({ queryKey: key });
  return state.data;
}
