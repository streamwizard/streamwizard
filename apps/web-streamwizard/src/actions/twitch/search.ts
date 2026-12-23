"use server";
import { TwitchApi } from "@repo/twitch-api";
import { describeError } from "@repo/sentry/safe-error";
import type { ChannelSearchResult, TwitchCategory, TwitchUser, TwitchGame } from "@repo/twitch-api";
import { tryAuthContext } from "@/lib/auth";
import { twitchIdSchema } from "@/schemas/ids";
import { twitchLoginSchema, twitchSearchSchema } from "@/schemas/twitch";

// Search and lookups run on the app token; the signed-in check keeps them
// from being an open Helix proxy.

export async function searchTwitchChannels(value: string, first: number = 10): Promise<ChannelSearchResult[] | null> {
  const ctx = await tryAuthContext();
  if (!ctx) return null;
  const parsed = twitchSearchSchema.safeParse({ query: value, first });
  if (!parsed.success) return null;

  try {
    const api = new TwitchApi(ctx.broadcasterId);
    return await api.search.searchChannels(parsed.data.query, parsed.data.first);
  } catch (error) {
    console.warn(`[twitch-search] channel search failed: ${describeError(error)}`);
    return null;
  }
}

// Category search is public data, so it runs on the signed-in user's own
// Twitch token. Never on a caller-named broadcaster's.
export async function searchTwitchCategories(query: string, first: number = 10): Promise<TwitchCategory[] | null> {
  const ctx = await tryAuthContext();
  if (!ctx) return null;
  const parsed = twitchSearchSchema.safeParse({ query, first });
  if (!parsed.success) return null;

  try {
    const api = new TwitchApi(ctx.broadcasterId);
    return await api.search.searchCategories(parsed.data.query, parsed.data.first);
  } catch (error) {
    console.warn(`[twitch-search] category search failed: ${describeError(error)}`);
    return null;
  }
}

export async function LookupTwitchUser(user_id: string): Promise<TwitchUser | undefined> {
  const ctx = await tryAuthContext();
  if (!ctx) return undefined;
  const parsed = twitchIdSchema.safeParse(user_id);
  if (!parsed.success) return undefined;

  try {
    const api = new TwitchApi(ctx.broadcasterId);
    return await api.search.lookupUser(parsed.data);
  } catch (error) {
    console.warn(`[twitch-search] user lookup failed: ${describeError(error)}`);
    return undefined;
  }
}

export async function LookupTwitchGame(game_id: string): Promise<TwitchGame | undefined> {
  const ctx = await tryAuthContext();
  if (!ctx) return undefined;
  const parsed = twitchIdSchema.safeParse(game_id);
  if (!parsed.success) return undefined;

  try {
    const api = new TwitchApi(ctx.broadcasterId);
    return await api.search.lookupGame(parsed.data);
  } catch (error) {
    console.warn(`[twitch-search] game lookup failed: ${describeError(error)}`);
    return undefined;
  }
}

/** A viewer by their Twitch name, for allow and block lists. Null when no such account exists. */
export async function lookupTwitchViewer(login: string): Promise<{ data: { id: string; login: string } | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Your session ran out. Refresh the page and sign in again." };
  const parsed = twitchLoginSchema.safeParse(login);
  if (!parsed.success) return { data: null, error: "That isn't a Twitch name." };

  try {
    const user = await new TwitchApi(ctx.broadcasterId).search.lookupUserByLogin(parsed.data);
    if (!user) return { data: null, error: `There's no Twitch account called ${parsed.data}.` };
    return { data: { id: user.id, login: user.login }, error: null };
  } catch (error) {
    console.warn(`[twitch-search] login lookup failed: ${describeError(error)}`);
    return { data: null, error: "Couldn't reach Twitch. Try again in a minute." };
  }
}
