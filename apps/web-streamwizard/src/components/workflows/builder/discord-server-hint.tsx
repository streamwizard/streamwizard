"use client";

import Link from "next/link";
import { DISCORD_HOME } from "@/lib/discord/pages";
import { useBuilderOptions } from "./builder-options";

/** With an invite for the Discord bot but no server yet: where to add it. Nothing in every other case. */
export function DiscordServerHint() {
  const { plan, discord } = useBuilderOptions();
  if (!plan.products.includes("discord_bot") || discord.servers === null || discord.servers.length > 0) return null;
  return (
    <p className="text-muted-foreground rounded-lg border border-dashed p-3 text-sm" data-record="true">
      The Discord bot isn&apos;t in a server of yours yet.{" "}
      <Link href={DISCORD_HOME} className="text-foreground underline underline-offset-4">
        Add it to your server
      </Link>{" "}
      to use its steps.
    </p>
  );
}
