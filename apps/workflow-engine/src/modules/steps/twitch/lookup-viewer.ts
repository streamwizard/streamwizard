import { twitchLookupViewer, twitchLookupViewerByName } from "@repo/workflows/catalog/twitch-viewer";
import type { StepResult, StepServices } from "../types";
import { defineHandler } from "../types";
import { twitchFailure } from "./errors";
import { stepNamedPersonId, stepText } from "./text";

const DAY_MS = 24 * 60 * 60 * 1000;

function daysSince(iso: string | undefined, now: number): number {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / DAY_MS)) : 0;
}

/** The facts "Look up a viewer" gives, for one Twitch user id. */
export async function lookUpViewer(userId: string, broadcasterId: string, services: StepServices): Promise<StepResult> {
  const twitch = services.twitch(broadcasterId);
  let user: Awaited<ReturnType<typeof twitch.search.lookupUser>>;
  let follow: Awaited<ReturnType<typeof twitch.followers.getFollowInfo>>;
  let tier: string | null;
  try {
    [user, follow, tier] = await Promise.all([
      twitch.search.lookupUser(userId),
      twitch.followers.getFollowInfo(userId),
      twitch.subscriptions.getViewerSubscriptionTier(userId),
    ]);
  } catch (error) {
    return twitchFailure(error, "Viewer lookup");
  }
  if (!user) return { skip: "That Twitch account doesn't exist anymore." };
  const now = Date.now();
  const subTier = tier === "3000" ? "3" : tier === "2000" ? "2" : tier ? "1" : "";
  return {
    ok: true,
    message: `Looked up ${user.display_name}`,
    outputs: {
      id: user.id,
      name: user.display_name,
      accountAgeDays: daysSince(user.created_at, now),
      follows: follow !== null,
      followDays: follow ? daysSince(follow.followed_at, now) : 0,
      subTier,
      isSubscriber: subTier !== "",
    },
  };
}

export const lookupViewerHandler = defineHandler(twitchLookupViewer, async ({ config, scope, ctx, services }) => {
  const userId = stepText(config.userId, scope, false, 50);
  if (!/^\d{1,20}$/.test(userId)) return { skip: "There was nobody to look up." };
  return lookUpViewer(userId, ctx.broadcasterId, services);
});

export const lookupViewerByNameHandler = defineHandler(twitchLookupViewerByName, async ({ config, scope, ctx, services }) => {
  const knownId = stepNamedPersonId(config.name, scope);
  if (knownId) return lookUpViewer(knownId, ctx.broadcasterId, services);
  const login = stepText(config.name, scope, false, 200).trim().replace(/^@/, "").split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!/^[a-z0-9_]{1,25}$/.test(login)) return { skip: "There was no Twitch name to look up." };
  let user: Awaited<ReturnType<ReturnType<typeof services.twitch>["search"]["lookupUserByLogin"]>>;
  try {
    user = await services.twitch(ctx.broadcasterId).search.lookupUserByLogin(login);
  } catch (error) {
    return twitchFailure(error, "Viewer lookup");
  }
  if (!user) return { skip: `There's no Twitch account called ${login}.` };
  return lookUpViewer(user.id, ctx.broadcasterId, services);
});
