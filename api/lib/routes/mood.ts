// Daily feeling check-ins (optional) + legal documents/acceptance (ported from routes_mood.py).
import { HttpError, addDays, json, localToday, newId, nowUtc, pyIso, sql } from "../core";
import { del, get, invalid, post, qInt, v } from "../router";
import { reactToLog } from "../buddyReactions";
import { LEGAL_DOCS, PRIVACY_VERSION, TERMS_VERSION, acceptanceStatus } from "../legalDocs";
import { MOOD_OPTIONS, interpretText, normalizeStates } from "../mood";
import { aiAllowance } from "../aiUsage";

// Mood check-ins are free; the small AI fallback that reads free text is capped per person per day.
const MOOD_AI_PER_DAY = 10;

function checkinOut(d: Record<string, any> | undefined) {
  if (!d) return null;
  return {
    id: d.id, date: d.date, states: d.states || [], text: d.text || null,
    interpreted: d.interpreted || [], method: d.method ?? null,
    created_at: pyIso(d.created_at), updated_at: pyIso(d.updated_at),
  };
}

get("/mood/options", () => ({ options: MOOD_OPTIONS }));

get("/mood/today", async ({ user, tz }) => {
  const u = await user();
  const [doc] = await sql()`select * from mood_checkins where user_id = ${u.id} and date = ${localToday(tz)}`;
  return { checkin: checkinOut(doc), options: MOOD_OPTIONS };
});

post("/mood/checkin", async ({ user, body, tz }) => {
  const u = await user();
  const b = await body();
  const rawStates = v.list(b, "states", { max: 10, default: [] });
  if (rawStates.some(s => typeof s !== "string")) invalid("states", "Input should be a valid string");
  const rawText = v.optStr(b, "text", { max: 400 });
  return reactToLog("mood", u, tz, async () => {
    // Quick-select states are combined with states interpreted from free text.
    let states = normalizeStates(rawStates);
    const text = (rawText ?? "").trim() || null;
    let interpreted: string[] = [];
    let method = "none";
    if (text) {
      [interpreted, method] = await interpretText(text, () => aiAllowance(u.id, "mood_ai", MOOD_AI_PER_DAY));
      states = normalizeStates([...states, ...interpreted]);
    }
    if (!states.length && !text) throw new HttpError(400, "Pick at least one feeling or describe how you feel.");
    const today = localToday(tz);
    const now = nowUtc();
    const [doc] = await sql()`insert into mood_checkins (id, user_id, date, states, text, interpreted, method, created_at, updated_at)
      values (${newId(now)}, ${u.id}, ${today}, ${json(states)}, ${text}, ${json(interpreted)}, ${method}, ${now}, ${now})
      on conflict (user_id, date) do update set states = excluded.states, text = excluded.text,
        interpreted = excluded.interpreted, method = excluded.method, updated_at = excluded.updated_at
      returning *`;
    return { checkin: checkinOut(doc), unmatched_text: Boolean(text && !interpreted.length && !rawStates.length) };
  });
});

del("/mood/today", async ({ user, tz }) => {
  const u = await user();
  return reactToLog("mood", u, tz, async () => {
    await sql()`delete from mood_checkins where user_id = ${u.id} and date = ${localToday(tz)}`;
    return { deleted: true };
  });
});

get("/mood/history", async ({ user, tz, query }) => {
  const days = qInt(query, "days", 30, { min: 1, max: 365 });
  const u = await user();
  const since = addDays(localToday(tz), -(days - 1));
  const docs = await sql()`select * from mood_checkins where user_id = ${u.id} and date >= ${since} order by date desc limit ${days}`;
  const counts: Record<string, number> = {};
  for (const d of docs) for (const s of d.states || []) counts[s] = (counts[s] ?? 0) + 1;
  return { items: docs.map(d => checkinOut(d)), counts, days };
});

// --- legal -----------------------------------------------------------------------
get("/legal/versions", () => ({ terms_version: TERMS_VERSION, privacy_version: PRIVACY_VERSION }));

get("/legal/:doc", ({ params }) => {
  const doc = LEGAL_DOCS[params.doc];
  if (!Object.prototype.hasOwnProperty.call(LEGAL_DOCS, params.doc) || !doc) throw new HttpError(404, "Document not found");
  return doc;
});

post("/me/legal/accept", async ({ user }) => {
  const u = await user();
  const acc = { terms_version: TERMS_VERSION, privacy_version: PRIVACY_VERSION, accepted_at: pyIso(nowUtc()) };
  await sql()`update profiles set legal_acceptance = ${json(acc)},
    legal_acceptance_history = coalesce(legal_acceptance_history, '[]'::jsonb) || ${json([acc])} where id = ${u.id}`;
  return acceptanceStatus({ legal_acceptance: acc });
});
