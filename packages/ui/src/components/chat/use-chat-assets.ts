"use client";

import { useEffect, useState } from "react";
import { fetchOk, loadWithRetry } from "../../lib/load-with-retry";
import { EMPTY_CHAT_ASSETS, type ChatAssets, type ThirdPartyProvider } from "./types";

/**
 * Prefetches the maps chat rendering needs, once.
 *
 * Chat renders immediately with whatever has landed — first-party Twitch emotes
 * need no map at all, and the bot pre-enriches badge URLs onto the events — so a
 * slow or failed prefetch degrades to plain text rather than an empty pane.
 * `version` bumps when every map has been asked for once, so memoized rows
 * re-render one time instead of on every incoming message, and once more for
 * each map that only loaded on a later try.
 *
 * Where the maps come from is the host's call: the dashboard reads its
 * session-authed route, an overlay reads its subscriber-token route. Both serve
 * the same `{ badges }`, `{ cheermotes }` and `{ emotes }` bodies.
 */

export const CHAT_ASSET_PROVIDERS: readonly ThirdPartyProvider[] = ["7tv", "bttv", "ffz"];

export type ChatAssetResource = "badges" | "cheermotes" | "emotes";

/** Resolves one asset body. Rejects when the request fails, so the load is tried again. */
export type ChatAssetFetcher = (
  resource: ChatAssetResource,
  query?: Record<string, string>,
) => Promise<unknown>;

export interface UseChatAssetsOptions {
  /** Which third-party emote sets to load. Defaults to all three. */
  providers?: readonly ThirdPartyProvider[];
}

/** A fetcher for a same-origin route of the shape `${base}/${resource}?…`. */
export function createChatAssetFetcher(
  base: string,
  init?: RequestInit,
): ChatAssetFetcher {
  return async (resource, query) => {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : "";
    return (await fetchOk(`${base}/${resource}${qs}`, init)).json();
  };
}

/** Loads every map, each retried on its own until it lands. Returns the cancel function. */
export function loadChatAssets(
  fetcher: ChatAssetFetcher,
  providers: readonly ThirdPartyProvider[],
  onAssets: (assets: ChatAssets) => void,
): () => void {
  let badges: ChatAssets["badges"] = {};
  let cheermotes: ChatAssets["cheermotes"] = {};
  const emotes = new Map<ThirdPartyProvider, ChatAssets["thirdPartyEmotes"]>();

  const loads = new Map<string, () => Promise<void>>([
    [
      "chat badges",
      async () => {
        badges = ((await fetcher("badges")) as Partial<ChatAssets> | null)?.badges ?? {};
      },
    ],
    [
      "chat cheermotes",
      async () => {
        cheermotes = ((await fetcher("cheermotes")) as Partial<ChatAssets> | null)?.cheermotes ?? {};
      },
    ],
  ]);
  for (const provider of providers) {
    loads.set(`chat emotes ${provider}`, async () => {
      const body = (await fetcher("emotes", { provider })) as { emotes?: ChatAssets["thirdPartyEmotes"] } | null;
      emotes.set(provider, body?.emotes ?? {});
    });
  }

  // Maps whose first try is still running. Nothing is published until all are done.
  const pending = new Set(loads.keys());
  const publish = () => {
    if (pending.size > 0) return;
    // Later providers win on a code collision, matching how chat clients
    // generally resolve overlapping 7TV/BTTV/FFZ codes.
    const thirdPartyEmotes: ChatAssets["thirdPartyEmotes"] = Object.assign({}, ...providers.map((p) => emotes.get(p)));
    onAssets({ badges, cheermotes, thirdPartyEmotes });
  };

  const cancels = [...loads].map(([label, load]) =>
    loadWithRetry(load, {
      label,
      onLoaded: () => {
        pending.delete(label);
        publish();
      },
      onFailed: () => {
        if (pending.delete(label)) publish();
      },
    }),
  );
  return () => {
    for (const cancel of cancels) cancel();
  };
}

export function useChatAssets(
  fetcher: ChatAssetFetcher | null,
  { providers = CHAT_ASSET_PROVIDERS }: UseChatAssetsOptions = {},
) {
  const [assets, setAssets] = useState<ChatAssets>(EMPTY_CHAT_ASSETS);
  const [version, setVersion] = useState(0);
  // Joined so a fresh array with the same members doesn't refetch.
  const providerKey = providers.join(",");

  useEffect(() => {
    if (!fetcher) return;
    const wanted = providerKey ? (providerKey.split(",") as ThirdPartyProvider[]) : [];
    return loadChatAssets(fetcher, wanted, (loaded) => {
      setAssets(loaded);
      setVersion((v) => v + 1);
    });
  }, [fetcher, providerKey]);

  return { assets, version };
}
