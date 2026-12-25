"use client";

import { Play } from "lucide-react";
import { buildClipPost } from "@repo/discord-message/clips";
import { DISCORD, DiscordMessageFrame } from "@repo/ui/message-builder";
import { DISCORD_BOT, MessageText } from "@/components/discord/parts/components-preview";
import { exampleClip, type PreviewChannel } from "@/lib/discord/clips/examples";
import { PreviewFigure } from "./preview-figure";

/** A made-up clip as the bot posts it. Discord puts its own player under the link. */
export function ClipPreview({ text, channel }: { text: string; channel: PreviewChannel }) {
  const clip = exampleClip(channel);
  return (
    <PreviewFigure caption="What a clip looks like in Discord, with a made-up clip.">
      <DiscordMessageFrame bot={DISCORD_BOT}>
        <MessageText text={buildClipPost({ ...clip, text }).content} />
        <div className="mt-2 max-w-md space-y-2 rounded-lg border-l-4 p-3" style={{ backgroundColor: DISCORD.embed, borderColor: "#9146ff" }}>
          <p className="text-xs" style={{ color: DISCORD.muted }}>
            Twitch
          </p>
          <div className="flex aspect-video items-center justify-center rounded" style={{ backgroundColor: DISCORD.code }}>
            <span className="flex size-12 items-center justify-center rounded-full bg-black/60">
              <Play aria-hidden className="size-5 fill-current" />
              <span className="sr-only">People play the clip here</span>
            </span>
          </div>
        </div>
      </DiscordMessageFrame>
    </PreviewFigure>
  );
}
