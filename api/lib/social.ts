// Social helpers shared by the social routes and sign-up (invite codes).
import { newId, nowUtc, sql } from "./core";
import type { User } from "./auth";

export const pairKey = (a: string, b: string) => [a, b].sort().join(":");

/** Links referrer + invitee and auto-friends them. Returns false when the code is unknown or the user's own. */
export async function redeemInvite(newUser: User, code: string): Promise<boolean> {
  const db = sql();
  const [ref] = await db<{ id: string }[]>`select id from profiles where invite_code = ${code}`;
  if (!ref || ref.id === newUser.id) return false;
  const [blocked] = await db`select 1 from blocks where (blocker = ${ref.id} and blocked = ${newUser.id}) or (blocker = ${newUser.id} and blocked = ${ref.id})`;
  if (blocked) return false;
  const now = nowUtc();
  // One invite per person: the friendship is only made when this redemption is the one that created the referral, so
  // firing many codes at once can't friend lots of people.
  const fresh = await db`insert into referrals (id, referrer_id, invitee_id, code, created_at, reward_granted)
    values (${newId(now)}, ${ref.id}, ${newUser.id}, ${code}, ${now}, false) on conflict (invitee_id) do nothing returning id`;
  if (!fresh.length) return false;
  await db`insert into friendships (id, users, pair_key, requester, status, via, created_at, accepted_at)
    values (${newId(now)}, ${[ref.id, newUser.id]}, ${pairKey(ref.id, newUser.id)}, ${ref.id}, 'accepted', 'invite', ${now}, ${now})
    on conflict (pair_key) do update set status = 'accepted', accepted_at = excluded.accepted_at, via = 'invite'`;
  return true;
}
