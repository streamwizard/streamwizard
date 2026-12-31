"use client";

import { cn } from "@repo/ui";
import { CircleAlert, CircleCheck, Loader2 } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { findTwitchCategories, findTwitchChannels, type TwitchCategoryMatch, type TwitchChannelMatch } from "@/actions/workflows/twitch-lookup";
import { requestOrFail } from "@/lib/actions/guard-request";

export type Match = { key: string; label: string; value: string; image: string };
type Result = { exact: Match | null; suggestions: Match[]; error: string | null };

/** How long typing must pause before asking Twitch. */
const WAIT_MS = 400;

function fromChannel(c: TwitchChannelMatch): Match {
  return { key: c.id, label: c.name, value: c.login, image: c.image };
}

function fromCategory(c: TwitchCategoryMatch): Match {
  return { key: c.id, label: c.name, value: c.name, image: c.image.replace("{width}", "26").replace("{height}", "36") };
}

async function look(kind: "channel" | "category", text: string): Promise<Result> {
  const found = kind === "channel" ? await findTwitchChannels(text) : await findTwitchCategories(text);
  const matches = kind === "channel" ? (found.matches as TwitchChannelMatch[]).map(fromChannel) : (found.matches as TwitchCategoryMatch[]).map(fromCategory);
  return { exact: found.exact ? (matches[0] ?? null) : null, suggestions: found.exact ? [] : matches, error: found.error };
}

/**
 * Checks a typed channel name or category against Twitch while the streamer
 * types: a tick when it exists, else the closest matches to pick. Text with a
 * value in it ("{{ event.args }}") is only known when the workflow runs.
 */
export function TwitchLookupHint({
  kind,
  value,
  onPick,
  onFound,
}: {
  kind: "channel" | "category";
  value: string;
  onPick(value: string): void;
  /** Told the exact match each time one is found (its `key` is the Twitch id). */
  onFound?(match: Match): void;
}) {
  const text = value.trim();
  const dynamic = text.includes("{{");
  const [result, setResult] = useState<{ text: string; result: Result } | null>(null);
  // An effect event, so a new callback each render doesn't ask Twitch again.
  const tellFound = useEffectEvent((match: Match) => onFound?.(match));

  useEffect(() => {
    if (!text || dynamic) return;
    let live = true;
    const timer = setTimeout(() => {
      void requestOrFail(
        () => look(kind, text),
        (error) => ({ exact: null, suggestions: [], error }),
        "Couldn't check Twitch right now. You can still save.",
      ).then((next) => {
        if (!live) return;
        setResult({ text, result: next });
        if (next.exact) tellFound(next.exact);
      });
    }, WAIT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kind, text, dynamic]);

  if (!text) return null;
  if (dynamic) {
    return <p className="text-muted-foreground text-xs">Checked on Twitch when the workflow runs.</p>;
  }
  if (result?.text !== text) {
    return (
      <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
        <Loader2 className="h-3 w-3 animate-spin" /> Checking Twitch…
      </p>
    );
  }
  const { exact, suggestions, error } = result.result;
  if (error) return <p className="text-destructive text-xs">{error}</p>;
  if (exact) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
        <CircleCheck className="h-3.5 w-3.5" /> Found on Twitch: {exact.label}
      </p>
    );
  }
  const noun = kind === "channel" ? "channel" : "category";
  return (
    <div className="space-y-1.5">
      <p className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
        <CircleAlert className="h-3.5 w-3.5" />
        {suggestions.length > 0 ? `No Twitch ${noun} called exactly that. Did you mean:` : `No Twitch ${noun} called ${text}.`}
      </p>
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {suggestions.map((match) => (
            <button
              key={match.key}
              type="button"
              onClick={() => onPick(match.value)}
              className={cn("bg-muted hover:bg-accent flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors")}
            >
              {match.image && <img src={match.image} alt="" className={cn("shrink-0 object-cover", kind === "channel" ? "h-4 w-4 rounded-full" : "h-4 w-3 rounded-sm")} />}
              {match.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
