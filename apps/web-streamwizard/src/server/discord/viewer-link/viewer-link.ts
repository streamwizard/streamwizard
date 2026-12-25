import "server-only";

import { headers } from "next/headers";
import { nextClientAddress } from "@repo/client-address";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getViewerLink, linkViewer, unlinkViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { createWindowLimit } from "@repo/ttl-cache/window-limit";
import { TwitchApi } from "@repo/twitch-api";
import { takeSharedLookup } from "@/lib/twitch/lookup-limits";
import { DiscordOAuthError, withDiscordToken } from "../oauth/token";
import { finishDiscordVisit, startDiscordVisit } from "../oauth/visit";
import { discordBot } from "../servers/bot";
import { resultPath, VIEWER_PAGES, type ViewerPurpose } from "./paths";
import { readStep, setStep, takeStep, type TwitchAccount } from "./step";

// Connecting a viewer's Twitch account to their Discord account, and undoing
// it. Discord says who they are and which Twitch accounts are theirs, so nobody
// signs in here and a StreamWizard account plays no part. Everything gives the
// path of the page to go to, and never throws.

/** Leaving for Discord and coming back both count. High, because phones on one mobile network share an address. */
const askedTooOften = createWindowLimit({ limit: 60, windowMs: 60_000, maxEntries: 10_000 });
const isBusy = async () => askedTooOften(nextClientAddress(await headers()));

/** As many as fit in a cookie, and far more than anybody has. */
const ACCOUNTS_MAX = 15;

function failed(purpose: ViewerPurpose, error: unknown): string {
  reportError(error, `discord.viewer-${purpose}`);
  if (!(error instanceof DiscordOAuthError)) return resultPath(purpose, "failed");
  return resultPath(purpose, error.kind === "refused" ? "refused" : "discord_down");
}

/** The address to send this browser to: Discord's own screen, where they say yes or no. */
export async function startViewerVisit(purpose: ViewerPurpose): Promise<string> {
  try {
    if (await isBusy()) return resultPath(purpose, "busy");
    return await startDiscordVisit(purpose, { userId: null });
  } catch (error) {
    return failed(purpose, error);
  }
}

/** These accounts by the name they have now, which can be another than Discord remembers. Null when Twitch doesn't answer. */
async function askTwitch(ids: string[]): Promise<TwitchAccount[] | null> {
  if (ids.length === 0) return [];
  if (!takeSharedLookup()) return null;
  try {
    const users = await new TwitchApi().search.lookupUsers(ids);
    return users.map(({ id, login, display_name }) => ({ id, login, name: display_name || login }));
  } catch (error) {
    reportError(error, "discord.viewer-link.twitch");
    return null;
  }
}

/** Saves two accounts that Discord just said belong to one person. */
async function connect(discordUserId: string, { id, login, name }: TwitchAccount): Promise<string> {
  const isNew = await linkViewer(supabaseAdmin, { discordUserId, twitchUserId: id, twitchLogin: login, twitchDisplayName: name });
  // The bot looks up which servers they are in. When it can't be reached it finds out by itself later.
  await discordBot.viewerLinked(discordUserId);
  await setStep({ step: "connected", name, isNew });
  return VIEWER_PAGES.connected;
}

/** Whether connecting would end another connection, of this Discord account or of this Twitch account. */
async function endsAnother(discordUserId: string, twitchUserId: string): Promise<boolean> {
  const [mine, theirs] = await Promise.all([
    getViewerLink(supabaseAdmin, { discordUserId }),
    getViewerLink(supabaseAdmin, { twitchUserId }),
  ]);
  if (mine?.twitch_user_id === twitchUserId) return false;
  return mine !== null || theirs !== null;
}

/**
 * The way back from Discord after connecting. One Twitch account with nothing
 * in the way is saved at once. More than one, or one that would end another
 * connection, is a question first.
 */
export async function finishViewerLink(query: URLSearchParams): Promise<string> {
  // Not an answer from Discord at all.
  if (!query.get("state")) return resultPath("link", "expired");
  try {
    const answer = await finishDiscordVisit("link", query, { userId: null });
    if (!answer.ok) return resultPath("link", answer.reason);
    if (await isBusy()) return resultPath("link", "busy");

    const { discordUserId, twitchIds } = await withDiscordToken(answer.grant, async ({ me, connections }) => {
      const [{ id }, connected] = await Promise.all([me(), connections()]);
      // A connection counts only while Discord vouches for it.
      const theirs = connected.filter(({ type, verified, revoked }) => type === "twitch" && verified && !revoked);
      return { discordUserId: id, twitchIds: [...new Set(theirs.map((account) => account.id))].slice(0, ACCOUNTS_MAX) };
    });

    const accounts = await askTwitch(twitchIds);
    if (!accounts) return resultPath("link", "twitch_down");
    const [first, ...more] = accounts;
    if (!first) return resultPath("link", "no_twitch");
    if (more.length === 0 && !(await endsAnother(discordUserId, first.id))) return await connect(discordUserId, first);

    await setStep({ step: "choose", discordUserId, accounts });
    return VIEWER_PAGES.choose;
  } catch (error) {
    return failed("link", error);
  }
}

export interface ViewerChoice {
  accounts: (Pick<TwitchAccount, "id" | "name"> & {
    /** now: connected to this Discord account. elsewhere: connected to another one. */
    connected: "now" | "elsewhere" | null;
  })[];
  /** The Twitch account this Discord account is connected to now. */
  current: { id: string; name: string } | null;
}

/** What to ask on the page where somebody picks an account, or where to go instead. */
export async function loadViewerChoice(): Promise<ViewerChoice | { goTo: string }> {
  try {
    const step = await readStep("choose");
    // Somebody who goes back after connecting is still connected.
    if (!step) return { goTo: (await readStep("connected")) ? VIEWER_PAGES.connected : resultPath("link", "expired") };
    const mine = await getViewerLink(supabaseAdmin, { discordUserId: step.discordUserId });
    const accounts = await Promise.all(
      step.accounts.map(async ({ id, name }) => {
        if (mine?.twitch_user_id === id) return { id, name, connected: "now" as const };
        const other = await getViewerLink(supabaseAdmin, { twitchUserId: id });
        return { id, name, connected: other ? ("elsewhere" as const) : null };
      }),
    );
    return { accounts, current: mine && { id: mine.twitch_user_id, name: mine.twitch_display_name } };
  } catch (error) {
    return { goTo: failed("link", error) };
  }
}

/** Connects the account somebody picked. It has to be one that Discord named a moment ago. */
export async function saveViewerChoice(twitchUserId: unknown): Promise<string> {
  try {
    const asked = await readStep("choose");
    // Nothing picked, or something we didn't offer: ask again.
    if (asked && !asked.accounts.some(({ id }) => id === twitchUserId)) return VIEWER_PAGES.choose;
    const step = await takeStep("choose");
    const account = step?.accounts.find(({ id }) => id === twitchUserId);
    if (!step || !account) return resultPath("link", "expired");
    return await connect(step.discordUserId, account);
  } catch (error) {
    return failed("link", error);
  }
}

/** The way back from Discord before disconnecting: it only says who they are. Nothing changes until they confirm. */
export async function finishViewerUnlink(query: URLSearchParams): Promise<string> {
  if (!query.get("state")) return resultPath("unlink", "expired");
  try {
    const answer = await finishDiscordVisit("unlink", query, { userId: null });
    if (!answer.ok) return resultPath("unlink", answer.reason);
    if (await isBusy()) return resultPath("unlink", "busy");

    const { id: discordUserId } = await withDiscordToken(answer.grant, ({ me }) => me());
    if (!(await getViewerLink(supabaseAdmin, { discordUserId }))) return resultPath("unlink", "not_connected");
    await setStep({ step: "disconnect", discordUserId });
    return VIEWER_PAGES.confirm;
  } catch (error) {
    return failed("unlink", error);
  }
}

/** The Twitch account that disconnecting would take off, or where to go instead. */
export async function loadViewerDisconnect(): Promise<Pick<TwitchAccount, "id" | "name"> | { goTo: string }> {
  try {
    const step = await readStep("disconnect");
    if (!step) return { goTo: resultPath("unlink", "expired") };
    const link = await getViewerLink(supabaseAdmin, { discordUserId: step.discordUserId });
    return link ? { id: link.twitch_user_id, name: link.twitch_display_name } : { goTo: resultPath("unlink", "not_connected") };
  } catch (error) {
    return { goTo: failed("unlink", error) };
  }
}

/** Ends the connection to the account they were asked about. The roles it gave come off in the next minutes, in every server. */
export async function confirmViewerDisconnect(twitchUserId: unknown): Promise<string> {
  try {
    const asked = await readStep("disconnect");
    const link = asked && (await getViewerLink(supabaseAdmin, { discordUserId: asked.discordUserId }));
    // Since then another tab went on with another Discord account, or they switched: ask about the account it is now.
    if (link && link.twitch_user_id !== twitchUserId) return VIEWER_PAGES.confirm;
    const step = await takeStep("disconnect");
    if (!step) return resultPath("unlink", "expired");
    const wasConnected = await unlinkViewer(supabaseAdmin, { discordUserId: step.discordUserId });
    return resultPath("unlink", wasConnected ? "disconnected" : "not_connected");
  } catch (error) {
    return failed("unlink", error);
  }
}
