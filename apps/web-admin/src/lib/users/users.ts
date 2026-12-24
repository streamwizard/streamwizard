import { cache } from "react";
import { notFound } from "next/navigation";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getAdminUser, type AdminUserDetail } from "@repo/supabase/queries/users/admin-users";
import { isGuid } from "@repo/schemas/ids";

// Server-only. The /users/[id] layout and each tab read the same user; cache()
// makes that one query per request.


export const loadAdminUser = cache(async (id: string): Promise<AdminUserDetail> => {
  if (!isGuid(id)) notFound();
  const user = await getAdminUser(supabaseAdmin, id);
  if (!user) notFound();
  return user;
});

/** Twitch username first, then the account name unless it's the email fallback. */
export function userDisplayName(user: { name: string; email: string | null; twitch: { username: string } | null }): string {
  if (user.twitch) return user.twitch.username;
  const name = user.name?.trim();
  return name && !name.includes("@") ? name : (user.email ?? name ?? "");
}

export function userAvatarUrl(user: { avatarUrl: string | null; twitch: { profileImageUrl: string | null } | null }): string | null {
  return user.twitch?.profileImageUrl ?? user.avatarUrl ?? null;
}

/** Whether an ISO time has passed. Null is never past. */
export function isPast(iso: string | null): boolean {
  return iso !== null && new Date(iso).getTime() < Date.now();
}

export function planStatusVariant(status: string): "default" | "secondary" | "outline" | "destructive" {
  if (status === "active") return "default";
  if (status === "trialing") return "secondary";
  if (status === "past_due") return "destructive";
  return "outline";
}

export const PLAN_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  trialing: "Trial",
  past_due: "Past due",
  canceled: "Canceled",
  inactive: "Inactive",
};

/** The badge of a plan in a user's list. A grant keeps its status after its end date, so one that ran out says so. */
export function planBadge({ status, counts }: { status: string; counts: boolean }): { label: string; variant: ReturnType<typeof planStatusVariant> } {
  if (!counts && status !== "canceled" && status !== "inactive") return { label: "Ended", variant: "outline" };
  return { label: PLAN_STATUS_LABELS[status] ?? status, variant: planStatusVariant(status) };
}
