"use client";

import Image from "next/image";
import { useState } from "react";
import { Hash } from "lucide-react";
import { cn } from "@/lib/utils";
import { useDemoTracking } from "@/components/public/analytics/use-demo-tracking";
import { DemoButton, DemoFrame } from "@/components/public/common/demo-frame";
import { DiscordCard, DiscordFakeButton, DiscordMessage } from "@/components/public/common/discord-message";
import { fallbackClipCards } from "@/components/public/home/demo-data";

/*
 * One evening in a Discord server: go live, change your game, stop. The posts
 * have the words of the real ones (`@repo/discord-message` alerts and recap).
 * The clip in the recap and the pictures are from the home page's real clips.
 */

type Phase = "offline" | "live" | "ended";

const STREAMS = [
  { title: "Short one today. For real", game: "Just Chatting", picture: fallbackClipCards[0]!.thumbnailUrl },
  { title: "Fine. One scary game", game: "Emily Wants to Play", picture: fallbackClipCards[2]!.thumbnailUrl },
] as const;

const MEMBERS = [
  { name: "ModMothra", color: "#FF7F50", note: "Mod" },
  { name: "toastcrumb", color: "#a970ff", note: "Sub" },
  { name: "bitrate_gremlin", color: "#1E90FF", note: "Follower" },
] as const;

function Member({ name, color, note }: { name: string; color: string; note: string }) {
  return (
    <li className="flex items-center gap-2.5">
      <span aria-hidden="true" className="size-7 shrink-0 rounded-full" style={{ backgroundColor: color }} />
      <span className="min-w-0 text-sm">
        <span className="block truncate text-[#dbdee1]">{name}</span>
        <span className="block text-xs text-[#a5a9b1]">{note}</span>
      </span>
    </li>
  );
}

function StreamPost({ phase, stream }: { phase: Exclude<Phase, "offline">; stream: (typeof STREAMS)[number] }) {
  const isLive = phase === "live";
  return (
    <DiscordMessage time="20:01">
      {isLive && <p>Come say hi. I brought snacks.</p>}
      <DiscordCard>
        <p className="text-base font-bold text-white">{stream.title}</p>
        <p className="mt-1">
          <strong className="text-white">YourName</strong> {isLive ? "is live on Twitch" : "was live for 3h 12m"}
          <br />
          {stream.game}
        </p>
        {isLive && <Image src={stream.picture} alt="" width={480} height={272} unoptimized className="mt-3 aspect-video w-full rounded-md object-cover" />}
        <p className="mt-3">
          <DiscordFakeButton>{isLive ? "Watch" : "Go to channel"}</DiscordFakeButton>
        </p>
      </DiscordCard>
    </DiscordMessage>
  );
}

function RecapPost({ stream }: { stream: (typeof STREAMS)[number] }) {
  return (
    <DiscordMessage time="23:33">
      <DiscordCard>
        <p className="text-base font-bold text-white">Recap of YourName&apos;s stream</p>
        <p className="mt-1">
          {stream.title}
          <br />
          {stream.game}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1">
          {[
            ["Length", "3h 12m"],
            ["Peak viewers", "84"],
            ["New followers", "17"],
            ["New subs", "5"],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="inline font-semibold text-white">{label}: </dt>
              <dd className="inline">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 font-semibold text-white">Top clips</p>
        <p>1. Almost died, by toastcrumb, 41 views</p>
      </DiscordCard>
    </DiscordMessage>
  );
}

export function ServerDemo() {
  const track = useDemoTracking("discord_bot");
  const [phase, setPhase] = useState<Phase>("live");
  const [game, setGame] = useState(0);
  const stream = STREAMS[game]!;
  const isLive = phase === "live";

  const go = (to: Phase) => {
    track(to);
    if (to === "live") setGame(0);
    setPhase(to);
  };
  const changeGame = () => {
    track("change_game");
    setGame((now) => 1 - now);
  };

  return (
    <DemoFrame label="Demo with example numbers. Real posts take about a minute.">
      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] p-4">
        <DemoButton onClick={() => go(isLive ? "ended" : "live")}>{isLive ? "End the stream" : "Go live"}</DemoButton>
        <DemoButton disabled={!isLive} onClick={changeGame}>
          Change your game
        </DemoButton>
        <DemoButton disabled={phase === "offline"} onClick={() => go("offline")}>
          Start over
        </DemoButton>
      </div>
      <div className="grid bg-[#1e1f22] md:grid-cols-[minmax(0,1fr)_13rem]">
        <div className="min-w-0">
          <p className="flex items-center gap-2 border-b border-black/40 px-5 py-3 text-sm font-semibold text-white">
            <Hash className="size-4 text-[#a5a9b1]" aria-hidden="true" />
            stream-news
          </p>
          <div role="log" aria-label="Demo Discord channel" className="flex min-h-[31rem] flex-col justify-end gap-6 p-5">
            {phase === "offline" ? <p className="text-sm text-[#a5a9b1]">Quiet in here. Go live and see what happens.</p> : <StreamPost phase={phase} stream={stream} />}
            {phase === "ended" && <RecapPost stream={stream} />}
          </div>
        </div>
        <div className="border-t border-black/40 bg-[#2b2d31] p-5 md:border-t-0 md:border-l">
          <p className={cn("text-xs font-semibold", isLive ? "text-red-300" : "text-[#a5a9b1]")}>{isLive ? "Live now, 1" : "Streamer, 1"}</p>
          <ul className="mt-3">
            <Member name="YourName" color="#9e7aff" note={isLive ? "Has the live role" : "Live role is gone"} />
          </ul>
          <p className="mt-6 text-xs font-semibold text-[#a5a9b1]">Twitch roles, {MEMBERS.length}</p>
          <ul className="mt-3 space-y-3">
            {MEMBERS.map((member) => (
              <Member key={member.name} {...member} />
            ))}
          </ul>
        </div>
      </div>
    </DemoFrame>
  );
}
