"use server";
import { TwitchApi } from "@repo/twitch-api";
import { describeError } from "@repo/sentry/safe-error";
import type { ChannelSearchResult, TwitchCategory, TwitchUser, TwitchGame } from "@repo/twitch-api";
import { countActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { refuseLookup } from "@/lib/twitch/lookup-limits";
import { twitchIdSchema } from "@/schemas/ids";
import { twitchLoginSchema, twitchSearchSchema } from "@/schemas/twitch";

// Search and lookups run on the app token, which every service shares. The
// signed-in check keeps them from being an open Helix proxy, and refuseLookup
// leaves the others enough of the token's budget.

/** The results, null when the search failed, or what to tell a user who searched too often. */
export type TwitchSearchAnswer<T> = T[] | { error: string } | null;

export async function searchTwitchChannels(value: string, first: number = 10): Promise<TwitchSearchAnswer<ChannelSearchResult>> {
  const ctx = await tryAuthContext();
  if (!ctx) return null;
  const parsed = twitchSearchSchema.safeParse({ query: value, first });
  if (!parsed.success) return null;
  const refusal = refuseLookup(ctx.user.id);
  if (refusal) return { error: refusal };

  try {
    const api = new TwitchApi(ctx.broadcasterId);
    return await api.search.searchChannels(parsed.data.query, parsed.data.first);
  } catch (error) {
    countActionError(error, "actions/twitch");
    console.warn(`[twitch-search] channel search failed: ${describeError(error)}`);
    return null;
  }
}

export async function searchTwitchCategories(query: string, first: number = 10): Promise<TwitchSearchAnswer<TwitchCategory>> {
  const ctx = await tryAuthContext();
  if (!ctx) return null;
  const parsed = twitchSearchSchema.safeParse({ query, first });
  if (!parsed.success) return null;
  const refusal = refuseLookup(ctx.user.id);
  if (refusal) return { error: refusal };

  try {
    const api = new TwitchApi(ctx.broadcasterId);
    return await api.search.searchCategories(parsed.data.query, parsed.data.first);
  } catch (error) {
    countActionError(error, "actions/twitch");
    console.warn(`[twitch-search] category search failed: ${describeError(error)}`);
    return null;
  }
}

export async function LookupTwitchUser(user_id: string): Promise<TwitchUser | undefined> {
  const ctx = await tryAuthContext();
  if (!ctx) return undefined;
  const parsed = twitchIdSchema.safeParse(user_id);
  if (!parsed.success || refuseLookup(ctx.user.id)) return undefined;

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
  if (!parsed.success || refuseLookup(ctx.user.id)) return undefined;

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
  const refusal = refuseLookup(ctx.user.id);
  if (refusal) return { data: null, error: refusal };

  try {
    const user = await new TwitchApi(ctx.broadcasterId).search.lookupUserByLogin(parsed.data);
    if (!user) return { data: null, error: `There's no Twitch account called ${parsed.data}.` };
    return { data: { id: user.id, login: user.login }, error: null };
  } catch (error) {
    countActionError(error, "actions/twitch");
    console.warn(`[twitch-search] login lookup failed: ${describeError(error)}`);
    return { data: null, error: "Couldn't reach Twitch. Try again in a minute." };
  }
}
