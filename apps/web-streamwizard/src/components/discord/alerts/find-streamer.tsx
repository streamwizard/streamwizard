"use client";

import { useEffect, useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button, Input, Label } from "@repo/ui";
import { findTwitchChannels, type TwitchChannelMatch } from "@/actions/workflows/twitch-lookup";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { AlertChannel } from "@/lib/discord/alerts/alert";
import { ChannelLine } from "./channel-line";

/** How long the typing must pause before Twitch is asked. */
const WAIT_MS = 400;

type Found = Pick<Awaited<ReturnType<typeof findTwitchChannels>>, "matches" | "error">;

const toChannel = ({ id, login, name, image }: TwitchChannelMatch): AlertChannel => ({ broadcasterId: id, login, name, avatarUrl: image || null });

interface FindStreamerProps {
  taken: string[];
  onPick(channel: AlertChannel): void;
  onClose(): void;
}

/** Finds a channel by its name on Twitch. */
export function FindStreamer({ taken, onPick, onClose }: FindStreamerProps) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [answer, setAnswer] = useState<{ name: string; found: Found } | null>(null);
  const name = typed.trim();
  const found = answer?.name === name ? answer.found : null;

  useEffect(() => {
    if (!name) return;
    let live = true;
    const timer = setTimeout(async () => {
      const next = await requestOrFail<Found, Found>(
        () => findTwitchChannels(name),
        (error) => ({ matches: [], error }),
        "StreamWizard didn't answer. Check your connection and type the name again.",
      );
      if (live) setAnswer({ name, found: next });
    }, WAIT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [name]);

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor={id}>Name on Twitch</Label>
        <Input
          id={id}
          autoFocus
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={100}
          className="h-11 md:h-9"
          placeholder="Type a channel name"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </div>
      <div role="status" className="text-sm">
        {name && !found && (
          <p className="text-muted-foreground flex items-center gap-2">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> Asking Twitch…
          </p>
        )}
        {found?.error && <p className="text-destructive">{found.error}</p>}
        {found && !found.error && found.matches.length === 0 && (
          <p className="text-muted-foreground">No channel on Twitch by that name. Check how it&apos;s spelled.</p>
        )}
      </div>
      {found && found.matches.length > 0 && (
        <ul className="space-y-1">
          {found.matches.map((match) => {
            const isTaken = taken.includes(match.id);
            return (
              <li key={match.id}>
                <button
                  type="button"
                  disabled={isTaken}
                  onClick={() => onPick(toChannel(match))}
                  className="hover:bg-accent focus-visible:ring-ring/50 flex min-h-11 w-full items-center justify-between gap-3 rounded-md p-2 outline-none focus-visible:ring-[3px] disabled:opacity-60 disabled:hover:bg-transparent"
                >
                  <ChannelLine channel={toChannel(match)} />
                  {isTaken && <span className="text-muted-foreground shrink-0 text-xs">Already here</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <Button type="button" variant="ghost" size="sm" className="text-muted-foreground h-11 md:h-8" onClick={onClose}>
        Cancel
      </Button>
    </div>
  );
}
