"use client";

import Image from "next/image";
import { AlertCircle, Clapperboard } from "lucide-react";
import { useSession } from "@/providers/session-provider";

export type SyncState = "idle" | "syncing" | "done" | "skipped" | "error";

interface SyncNowStepProps {
  clipCount: number;
  state: SyncState;
  errorMessage: string | null;
}

// The first thing a new user sees: a hello, and their clips coming in. The
// sync starts by itself when the wizard opens (it runs in the background, so
// there is nothing to wait for); this step only shows where it stands. The
// footer has Next, or Try again if it failed.
export function SyncNowStep({ clipCount, state, errorMessage }: SyncNowStepProps) {
  const user = useSession();
  const name = user.user_metadata?.full_name ?? user.user_metadata?.preferred_username ?? "streamer";
  const avatar = user.user_metadata?.avatar_url as string | undefined;
  const hasClips = clipCount > 0;

  let heading: string;
  let description: string;
  if (state === "done") {
    // The sync runs in the background; "done" means it has started.
    heading = "Your clips are on their way.";
    description = "A big clip history takes a few minutes. Carry on, they fill in while you set up the rest.";
  } else if (state === "skipped") {
    heading = "Your clips are all caught up.";
    description = "Nothing new on Twitch since the last sync. New clips come in on their own after every stream.";
  } else if (state === "error") {
    heading = "Your clips didn't come through.";
    description = "Try again, or skip it for now. New clips come in on their own after every stream.";
  } else if (state === "idle") {
    heading = "Grab your Twitch clips.";
    description = "It runs in the background, or skip it for now. New clips come in on their own after every stream.";
  } else {
    heading = "Pulling in your Twitch clips.";
    description = "This runs in the background, so you can carry on in a second.";
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-4">
        {avatar ? (
          <Image
            src={avatar}
            alt={name}
            width={52}
            height={52}
            className="shrink-0 rounded-full border border-white/10"
          />
        ) : (
          <div className="h-13 w-13 shrink-0 rounded-full bg-purple-500/20 border border-purple-500/30" />
        )}
        <div>
          <h2 className="text-xl font-semibold">Welcome, {name}.</h2>
          <p data-record="true" className="text-sm text-muted-foreground">Four quick things and you&apos;re set up.</p>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <h3 data-record="true" className="text-base font-medium">{heading}</h3>
        <p data-record="true" className="text-sm text-muted-foreground">{description}</p>
      </div>

      {hasClips && (
        <div className="relative rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
          <div className="absolute inset-x-0 top-0 h-px rounded-t-xl bg-gradient-to-r from-transparent via-purple-500/30 to-transparent" />
          <div className="flex items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-purple-500/10 border border-purple-500/20">
              <Clapperboard className="h-4 w-4 text-purple-400" />
            </span>
            <div>
              <p className="text-sm font-medium">{clipCount.toLocaleString()} clips synced</p>
              <p className="text-xs text-muted-foreground">from your Twitch account</p>
            </div>
          </div>
        </div>
      )}

      {state === "error" && (
        <div className="flex items-center gap-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {errorMessage}
        </div>
      )}
    </div>
  );
}
