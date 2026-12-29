"use client";

import { useMemo } from "react";
import { ArrowRight } from "lucide-react";
import { DISCORD, STYLE_COLOR } from "./discord-styles";

export interface DiscordMessageFrameProps {
  /** Who the message is from. */
  bot: { name: string; avatarUrl?: string | null };
  /** What happens in the server that the bot answers with this message, like "Wumpus joins". Not part of the message. */
  cause?: string;
  children: React.ReactNode;
}

/** One message in Discord's dark chat: avatar, the bot's name and tag, a time, and whatever the message holds. */
export function DiscordMessageFrame({ bot, cause, children }: DiscordMessageFrameProps) {
  const time = useMemo(() => new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), []);

  const message = (
    <div
      className="relative rounded-lg py-4 pl-14 pr-10 text-[15px] sm:pl-[72px] sm:pr-12"
      style={{ backgroundColor: DISCORD.chat, color: DISCORD.text, fontFamily: DISCORD.font }}
    >
      {bot.avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- Discord avatar
        <img src={bot.avatarUrl} alt="" className="absolute left-2 top-4 size-8 rounded-full sm:left-4 sm:size-10" />
      ) : (
        <div
          className="absolute left-2 top-4 flex size-8 items-center justify-center rounded-full text-base font-semibold text-white sm:left-4 sm:size-10"
          style={{ backgroundColor: DISCORD.blurple }}
        >
          {bot.name.charAt(0).toUpperCase()}
        </div>
      )}
      <div className="mb-1 flex flex-wrap items-center gap-x-1.5 leading-[1.375]">
        <span className="font-medium" style={{ color: DISCORD.heading }}>
          {bot.name}
        </span>
        <span className="rounded-[4px] px-1 text-[10px] font-semibold uppercase leading-[15px] text-white" style={{ backgroundColor: DISCORD.blurple }}>
          Bot
        </span>
        <span className="text-xs" style={{ color: DISCORD.muted }} suppressHydrationWarning>
          Today at {time}
        </span>
      </div>
      {children}
    </div>
  );
  if (!cause) return message;

  return (
    <div className="rounded-lg pt-4" style={{ backgroundColor: DISCORD.chat, color: DISCORD.muted, fontFamily: DISCORD.font }}>
      <p className="flex items-center gap-3 px-2 text-[15px] sm:gap-4 sm:px-4">
        <span className="flex w-8 shrink-0 justify-center sm:w-10">
          <ArrowRight aria-hidden className="size-4" style={{ color: STYLE_COLOR.success }} />
        </span>
        <span className="min-w-0 break-words">{cause}</span>
      </p>
      {message}
    </div>
  );
}
