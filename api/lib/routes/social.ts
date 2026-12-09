// Social: friends, requests, blocks, invites/referrals, privacy-aware feed, positive reactions, side-by-side Buddies
// (ported from routes_social.py; all paths under /social).
import { randomBytes } from "node:crypto";
import { APP_PUBLIC_URL, HttpError, json, log, newId, nowUtc, oid, pyIso, sql } from "../core";
import { del, get, post, qStr, v } from "../router";
import type { User } from "../auth";
import { DEFAULT_EQUIPPED, effectiveStreak, equippedFor } from "../nutrition";
import { notifyUserId } from "../push";
import { pairKey, redeemInvite } from "../social";

const REACTIONS = ["high_five", "nice", "fire"] as const;
const PAGE = 20;

/** Public card for a user. Never exposes email, weight, calories or meals. */
function pub(u: Record<string, any>, tz: number, viewerIsFriend = true) {
  const priv = u.privacy || {};
  const show = (k: string) => (k in priv ? Boolean(priv[k]) : true);
  return {
    id: u.id, username: u.username ?? "", name: u.name ?? "",
    buddy: { equipped: show("show_cosmetics") ? equippedFor(u) : { ...DEFAULT_EQUIPPED } },
    streak_days: show("show_streak") && viewerIsFriend ? effectiveStreak(u, tz) : null,
    achievements_count: show("show_achievements") && viewerIsFriend ? (u.achievements || []).length : null,
  };
}

async function friendIds(uid: string): Promise<string[]> {
  const rows = await sql()<{ users: string[] }[]>`select users from friendships where status = 'accepted' and ${uid} = any(users)`;
  return rows.flatMap(r => r.users.filter(x => x !== uid));
}
async function blockedBetween(a: string, b: string): Promise<boolean> {
  const [r] = await sql()`select 1 from blocks where (blocker = ${a} and blocked = ${b}) or (blocker = ${b} and blocked = ${a}) limit 1`;
  return !!r;
}
async function usersMap(ids: string[]): Promise<Map<string, User>> {
  if (!ids.length) return new Map();
  const rows = await sql()<User[]>`select * from profiles where id = any(${[...new Set(ids)]})`;
  return new Map(rows.map(r => [r.id, r]));
}
const byStreak = (a: { streak_days: number | null }, b: { streak_days: number | null }) => (b.streak_days ?? 0) - (a.streak_days ?? 0);

// --- search ------------------------------------------------------------------------
get("/social/users/search", async ({ user, tz, query }) => {
  const raw = qStr(query, "q", { min: 2, max: 30, required: true })!;
  const u = await user();
  const q = raw.replace(/^@+/, "").toLowerCase().replace(/[\\%_]/g, m => "\\" + m);
  const docs = await sql()<User[]>`select * from profiles where username ilike ${q + "%"} and id <> ${u.id} limit 10`;
  const out = [];
  for (const d of docs) {
    if (await blockedBetween(u.id, d.id)) continue;
    const [rel] = await sql()`select * from friendships where pair_key = ${pairKey(u.id, d.id)}`;
    let status: string | null = null;
    if (rel) status = rel.status === "accepted" ? "friends" : rel.requester === d.id ? "incoming" : "outgoing";
    out.push({ ...pub(d, tz, false), relationship: status, request_id: rel ? rel.id : null });
  }
  return { results: out };
});

// --- friends -----------------------------------------------------------------------
get("/social/friends", async ({ user, tz }) => {
  const u = await user();
  const rels = await sql()`select * from friendships where ${u.id} = any(users) order by id limit 1000`;
  const umap = await usersMap(rels.flatMap(r => (r.users as string[]).filter(x => x !== u.id)));
  const friends: any[] = [], incoming: any[] = [], outgoing: any[] = [];
  for (const r of rels) {
    const other = (r.users as string[]).find(x => x !== u.id);
    const o = other ? umap.get(other) : undefined;
    if (!o) continue;
    const card = { ...pub(o, tz, r.status === "accepted"), request_id: r.id };
    if (r.status === "accepted") friends.push(card);
    else if (r.requester === u.id) outgoing.push(card);
    else incoming.push(card);
  }
  friends.sort(byStreak);
  return { friends, incoming, outgoing };
});

post("/social/friends/request", async ({ user, body }) => {
  const u = await user();
  const username = v.str(await body(), "username", { min: 2, max: 30 });
  const db = sql();
  const [target] = await db<User[]>`select * from profiles where username = ${username.replace(/^@+/, "").toLowerCase()}`;
  if (!target) throw new HttpError(404, "No user with that username");
  if (target.id === u.id) throw new HttpError(400, "That's you!");
  if (await blockedBetween(u.id, target.id)) throw new HttpError(403, "You can't add this user");
  const key = pairKey(u.id, target.id);
  const [existing] = await db`select * from friendships where pair_key = ${key}`;
  if (existing) {
    if (existing.status === "accepted") throw new HttpError(409, "You're already friends");
    if (existing.requester !== u.id) { // they asked first -> accept
      await db`update friendships set status = 'accepted', accepted_at = ${nowUtc()} where id = ${existing.id}`;
      await notifyUserId(target.id, "friend_activity", "New friend! 🎉", `@${u.username} accepted your friend request! 🤝`, "/friends?tab=friends");
      return { status: "friends", request_id: existing.id };
    }
    throw new HttpError(409, "Request already sent");
  }
  const [{ n }] = await db`select count(*)::int as n from friendships where requester = ${u.id} and status = 'pending'`;
  if (n >= 50) throw new HttpError(429, "Too many pending requests");
  const id = newId();
  await db`insert into friendships (id, users, pair_key, requester, status, created_at)
    values (${id}, ${[u.id, target.id]}, ${key}, ${u.id}, 'pending', ${nowUtc()})`;
  await notifyUserId(target.id, "friend_activity", "Friend request! 👋", `@${u.username} wants to be friends! 💛`, "/friends?tab=friends");
  return { status: "outgoing", request_id: id };
}, 201);

post("/social/friends/:request_id/accept", async ({ user, params }) => {
  const u = await user();
  const rid = oid(params.request_id);
  const [r] = await sql()`select * from friendships where id = ${rid} and ${u.id} = any(users) and status = 'pending'`;
  if (!r || r.requester === u.id) throw new HttpError(404, "Request not found");
  await sql()`update friendships set status = 'accepted', accepted_at = ${nowUtc()} where id = ${r.id}`;
  await notifyUserId(r.requester, "friend_activity", "New friend! 🎉", `@${u.username} accepted your friend request! 🤝`, "/friends?tab=friends");
  return { status: "friends" };
});

// Removes a friend, cancels an outgoing request, or declines an incoming one.
del("/social/friends/:request_id", async ({ user, params }) => {
  const u = await user();
  const rid = oid(params.request_id);
  const r = await sql()`delete from friendships where id = ${rid} and ${u.id} = any(users) returning id`;
  if (!r.length) throw new HttpError(404, "Not found");
  return { deleted: true };
});

post("/social/block", async ({ user, body }) => {
  const u = await user();
  const target = oid(v.str(await body(), "user_id"));
  if (target === u.id) throw new HttpError(400, "You can't block yourself");
  await sql()`insert into blocks (id, blocker, blocked, created_at) values (${newId()}, ${u.id}, ${target}, ${nowUtc()})
    on conflict (blocker, blocked) do nothing`;
  await sql()`delete from friendships where pair_key = ${pairKey(u.id, target)}`;
  return { blocked: true };
}, 201);

// Report someone (App Store guideline 1.2). Optionally blocks them too, which also ends the friendship.
const REPORT_REASONS = ["inappropriate", "harassment", "spam", "other"] as const;
post("/social/report", async ({ user, body }) => {
  const u = await user();
  const b = await body();
  const target = oid(v.str(b, "user_id"));
  const reason = v.oneOf(b, "reason", REPORT_REASONS, "other");
  const details = v.optStr(b, "details", { max: 500 }) ?? null;
  const alsoBlock = b.block === undefined ? true : v.bool(b, "block");
  if (target === u.id) throw new HttpError(400, "You can't report yourself");
  const db = sql();
  const [{ n }] = await db<{ n: number }[]>`select count(*)::int n from reports where reporter = ${u.id} and created_at > now() - interval '1 day'`;
  if (n >= 20) throw new HttpError(429, "You've sent a lot of reports today. Try again tomorrow.");
  await db`insert into reports (id, reporter, reported, reason, details, created_at) values (${newId()}, ${u.id}, ${target}, ${reason}, ${details}, ${nowUtc()})`;
  if (alsoBlock) {
    await db`insert into blocks (id, blocker, blocked, created_at) values (${newId()}, ${u.id}, ${target}, ${nowUtc()})
      on conflict (blocker, blocked) do nothing`;
    await db`delete from friendships where pair_key = ${pairKey(u.id, target)}`;
  }
  log.warn("user report", { reason, reported: target }); // shows up in Vercel logs for a quick look
  return { reported: true, blocked: alsoBlock };
}, 201);

get("/social/blocks", async ({ user, tz }) => {
  const u = await user();
  const docs = await sql()`select blocked from blocks where blocker = ${u.id} order by id limit 500`;
  const umap = await usersMap(docs.map(d => d.blocked));
  return { blocked: docs.filter(d => umap.has(d.blocked)).map(d => ({ ...pub(umap.get(d.blocked)!, tz, false) })) };
});

del("/social/block/:user_id", async ({ user, params }) => {
  const u = await user();
  await sql()`delete from blocks where blocker = ${u.id} and blocked = ${oid(params.user_id)}`;
  return { unblocked: true };
});

// --- invites / referrals -----------------------------------------------------------
get("/social/invite", async ({ user }) => {
  const u = await user();
  let code: string = u.invite_code;
  if (!code) {
    code = randomBytes(5).toString("base64url").replace(/-/g, "X").replace(/_/g, "Y").toUpperCase().slice(0, 7);
    await sql()`update profiles set invite_code = ${code} where id = ${u.id}`;
  }
  const [{ n }] = await sql()`select count(*)::int as n from referrals where referrer_id = ${u.id}`;
  const base = APP_PUBLIC_URL();
  return { code, url: base ? `${base}/signup?ref=${code}` : null, friends_joined: n, reward: null };
});

post("/social/invite/redeem", async ({ user, body }) => {
  const u = await user();
  const code = v.str(await body(), "code", { min: 4, max: 24 });
  const [used] = await sql()`select 1 from referrals where invitee_id = ${u.id}`;
  if (used) throw new HttpError(409, "You've already used an invite code");
  if (!(await redeemInvite(u, code.trim().toUpperCase()))) throw new HttpError(404, "That invite code isn't valid");
  return { connected: true };
});

// --- feed --------------------------------------------------------------------------
function postOut(p: Record<string, any>, author: User, me: string, tz: number) {
  const counts: Record<string, number> = Object.fromEntries(REACTIONS.map(k => [k, 0]));
  let mine: string | null = null;
  for (const r of p.reactions || []) {
    counts[r.type] = (counts[r.type] ?? 0) + 1;
    if (r.user_id === me) mine = r.type;
  }
  const meta = Object.fromEntries(Object.entries(p.meta || {}).filter(([k]) => k !== "key"));
  return {
    id: p.id, kind: p.kind, text: p.text, meta, created_at: pyIso(p.created_at), author: pub(author, tz),
    reactions: counts, my_reaction: mine, is_mine: author.id === me,
  };
}

get("/social/feed", async ({ user, tz, query }) => {
  const u = await user();
  const cursor = query.get("cursor");
  const ids = [...(await friendIds(u.id)), u.id];
  const posts = cursor
    ? await sql()`select * from social_posts where user_id = any(${ids}) and id < ${oid(cursor, "cursor")} order by id desc limit ${PAGE + 1}`
    : await sql()`select * from social_posts where user_id = any(${ids}) order by id desc limit ${PAGE + 1}`;
  const hasMore = posts.length > PAGE;
  const page = posts.slice(0, PAGE);
  const umap = await usersMap(page.map(p => p.user_id));
  const items = page.filter(p => umap.has(p.user_id)).map(p => postOut(p, umap.get(p.user_id)!, u.id, tz));
  return { items, next_cursor: hasMore && page.length ? page[page.length - 1].id : null, friends_count: ids.length - 1 };
});

post("/social/posts/:post_id/react", async ({ user, params, body }) => {
  const u = await user();
  const pid = oid(params.post_id);
  const type = v.oneOf(await body(), "type", REACTIONS);
  const [p] = await sql()`select * from social_posts where id = ${pid}`;
  if (!p) throw new HttpError(404, "Post not found");
  const allowed = [...(await friendIds(u.id)), u.id];
  if (!allowed.includes(p.user_id)) throw new HttpError(403, "You can only react to friends' posts");
  const others = (p.reactions || []).filter((r: any) => r.user_id !== u.id);
  const existing = (p.reactions || []).find((r: any) => r.user_id === u.id);
  if (existing && existing.type === type) { // toggle off
    await sql()`update social_posts set reactions = ${json(others)} where id = ${p.id}`;
    return { my_reaction: null };
  }
  await sql()`update social_posts set reactions = ${json([...others, { user_id: u.id, type, at: pyIso(nowUtc()) }])} where id = ${p.id}`;
  if (p.user_id !== u.id) {
    const label = ({ high_five: "high-fived", nice: "liked", fire: "hyped" } as Record<string, string>)[type] ?? "reacted to";
    const emoji = ({ high_five: "🙌", nice: "👍", fire: "🔥" } as Record<string, string>)[type] ?? "💬";
    await notifyUserId(p.user_id, "friend_activity", `High five! ${emoji}`, `@${u.username} ${label} your post: "${String(p.text ?? "").slice(0, 60)}" ${emoji}`, "/friends", `${p.id}:${u.id}:${type}`);
  }
  return { my_reaction: type };
});

// --- side-by-side buddies ----------------------------------------------------------
get("/social/buddies", async ({ user, tz }) => {
  const u = await user();
  const ids = await friendIds(u.id);
  const umap = await usersMap(ids);
  const cards = ids.filter(i => umap.has(i)).map(i => pub(umap.get(i)!, tz));
  cards.sort(byStreak);
  return { me: pub(u, tz), friends: cards };
});
