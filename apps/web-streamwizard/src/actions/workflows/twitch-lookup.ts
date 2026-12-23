"use server";

import { TwitchApi } from "@repo/twitch-api";
import { TtlCache } from "@repo/ttl-cache";
import { z } from "zod";
import { toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { countLookup } from "@/lib/twitch/lookup-limits";

/**
 * Twitch look-ups for the workflow builder: is this a real channel, which
 * category is meant. App token only (public data), cached a few minutes so
 * typing doesn't hammer Helix. What isn't cached counts as a lookup of the user.
 */

export type TwitchChannelMatch = { id: string; login: string; name: string; image: string };
export type TwitchCategoryMatch = { id: string; name: string; image: string };

const CACHE_MS = 5 * 60_000;
const channelCache = new TtlCache<TwitchChannelMatch[]>({ ttlMs: CACHE_MS, maxEntries: 2000 });
const categoryCache = new TtlCache<TwitchCategoryMatch[]>({ ttlMs: CACHE_MS, maxEntries: 2000 });

const querySchema = z.string().trim().min(1).max(100);
const userIdSchema = z.string().regex(/^\d{1,20}$/);

function toChannel(user: { id: string; login: string; display_name: string; profile_image_url?: string; thumbnail_url?: string }): TwitchChannelMatch {
  return { id: user.id, login: user.login, name: user.display_name, image: user.profile_image_url ?? user.thumbnail_url ?? "" };
}

/**
 * Channels for a typed name: the exact account first (when it exists), then
 * Twitch's search matches. `exact` says whether the name itself is an account.
 */
export async function findTwitchChannels(query: unknown): Promise<{ exact: boolean; matches: TwitchChannelMatch[]; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { exact: false, matches: [], error: "Your session ran out. Refresh the page." };
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) return { exact: false, matches: [], error: null };
  const login = parsed.data.replace(/^@/, "").toLowerCase();
  try {
    const matches = (await channelCache.fetch(login, async () => {
      const isLogin = /^[a-z0-9_]{1,25}$/.test(login);
      countLookup(ctx.user.id, isLogin ? 2 : 1);
      const api = new TwitchApi();
      const [exact, search] = await Promise.all([
        isLogin ? api.search.lookupUserByLogin(login) : Promise.resolve(undefined),
        api.search.searchChannels(login, 5),
      ]);
      const found = search.map((c) => toChannel({ id: c.id, login: c.broadcaster_login, display_name: c.display_name, thumbnail_url: c.thumbnail_url }));
      return exact ? [toChannel(exact), ...found.filter((c) => c.id !== exact.id)] : found;
    })) ?? [];
    return { exact: matches[0]?.login === login, matches: matches.slice(0, 5), error: null };
  } catch (error) {
    return { exact: false, matches: [], error: toActionError(error, "workflows.find_channels", "Couldn't reach Twitch. Try again in a minute.") };
  }
}

/** The account behind a Twitch user id, or null when there is none. */
export async function getTwitchChannel(userId: unknown): Promise<TwitchChannelMatch | null> {
  const ctx = await tryAuthContext();
  if (!ctx) return null;
  const parsed = userIdSchema.safeParse(userId);
  if (!parsed.success) return null;
  try {
    const [match] = (await channelCache.fetch(`id:${parsed.data}`, async () => {
      countLookup(ctx.user.id);
      const user = await new TwitchApi().search.lookupUser(parsed.data);
      return user ? [toChannel(user)] : [];
    })) ?? [];
    return match ?? null;
  } catch {
    return null;
  }
}

/** Twitch categories for a typed name, the exact one first. `exact` says whether the name is one. */
export async function findTwitchCategories(query: unknown): Promise<{ exact: boolean; matches: TwitchCategoryMatch[]; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { exact: false, matches: [], error: "Your session ran out. Refresh the page." };
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) return { exact: false, matches: [], error: null };
  const name = parsed.data.toLowerCase();
  try {
    const found =
      (await categoryCache.fetch(name, async () => {
        countLookup(ctx.user.id);
        return (await new TwitchApi().search.searchCategories(parsed.data, 8)).map((c) => ({ id: c.id, name: c.name, image: c.box_art_url }));
      })) ?? [];
    const exact = found.find((c) => c.name.toLowerCase() === name);
    const matches = exact ? [exact, ...found.filter((c) => c !== exact)] : found;
    return { exact: Boolean(exact), matches: matches.slice(0, 5), error: null };
  } catch (error) {
    return { exact: false, matches: [], error: toActionError(error, "workflows.find_categories", "Couldn't reach Twitch. Try again in a minute.") };
  }
}
