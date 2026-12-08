// Push notifications (placeholder signatures; implemented with Expo push in the push routes port).
import type { User } from "./auth";
export async function notify(_user: User, _pref: string, _title: string, _message: string, _actionUrl?: string | null, _key?: string | null): Promise<boolean> {
  return false;
}
export async function notifyUserId(_userId: string, _pref: string, _title: string, _message: string, _actionUrl?: string | null, _key?: string | null): Promise<boolean> {
  return false;
}
