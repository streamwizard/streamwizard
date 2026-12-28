"use client";

import { Button, Switch } from "@repo/ui";
import type { ReactNode } from "react";
import { FaDiscord, FaTwitch } from "react-icons/fa";
import { AudienceRoles, EveryoneSelect } from "@/components/shared/fields/audience-roles";
import type { CommandDraft } from "@/lib/commands/draft";
import { DISCORD_HOME } from "@/lib/discord/tabs";
import type { CommandsPageData } from "@/server/commands/load";
import { DiscordWho } from "./discord-who";
import { FieldError } from "./field-error";

// The colors of the platforms themselves.
const TWITCH_ICON = <FaTwitch className="size-4 text-[#9146FF]" aria-hidden />;
const DISCORD_ICON = <FaDiscord className="size-4 text-[#5865F2]" aria-hidden />;

type PlatformProps = {
  name: "Twitch" | "Discord";
  icon: ReactNode;
  on: boolean;
  /** Left out when it is the only place there is. */
  onSwitch?(on: boolean): void;
  everyone: boolean;
  onEveryone(everyone: boolean): void;
  /** "Only some people", and nobody is picked. */
  nobody: boolean;
  /** Picks which people. */
  children: ReactNode;
};

function Platform({ name, icon, on, onSwitch, everyone, onEveryone, nobody, children }: PlatformProps) {
  return (
    <li className="space-y-4 p-3">
      <div className="flex min-h-9 flex-wrap items-center gap-3">
        <h4 className="flex flex-1 items-center gap-2 text-sm font-medium">
          {icon}
          {name}
        </h4>
        {on ? (
          <EveryoneSelect label={`Who can use it on ${name}`} everyone={everyone} onChange={onEveryone} className="order-last sm:order-none sm:w-48" />
        ) : (
          <span className="text-muted-foreground text-sm">Off</span>
        )}
        {onSwitch && (
          <Switch checked={on} onCheckedChange={onSwitch} aria-label={`Works on ${name}`} className="relative after:absolute after:-inset-x-1.5 after:-inset-y-3.5" />
        )}
      </div>
      {on && !everyone && (
        <div className="space-y-4">
          {children}
          {nobody && <p className="text-muted-foreground text-sm">Nobody picked yet, so only you can use it.</p>}
        </div>
      )}
    </li>
  );
}

type WhoSectionProps = Pick<CommandsPageData, "bot" | "discord"> & {
  draft: CommandDraft;
  /** The bot is in their server, and this command can work there. */
  hasDiscord: boolean;
  twitchOnly: boolean;
  error: string | undefined;
  onUpdate(change: (now: CommandDraft) => CommandDraft): void;
};

/** Where a command works, and for whom there. */
export function WhoSection({ draft, bot, discord, hasDiscord, twitchOnly, error, onUpdate }: WhoSectionProps) {
  const { twitchWho, discordWho } = draft;

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">Who can use it</h3>
      <ul className="divide-y rounded-lg border">
        <Platform
          name="Twitch"
          icon={TWITCH_ICON}
          on={draft.onTwitch}
          onSwitch={hasDiscord || !draft.onTwitch ? (onTwitch) => onUpdate((now) => ({ ...now, onTwitch })) : undefined}
          everyone={twitchWho.roles.includes("everyone")}
          onEveryone={(everyone) => onUpdate((now) => ({ ...now, twitchWho: { ...now.twitchWho, roles: everyone ? ["everyone"] : [] } }))}
          nobody={twitchWho.roles.every((role) => role === "broadcaster")}
        >
          <AudienceRoles streamerAlways audience={twitchWho} onUpdate={(change) => onUpdate((now) => ({ ...now, twitchWho: change(now.twitchWho) }))} />
        </Platform>
        {hasDiscord && (
          <Platform
            name="Discord"
            icon={DISCORD_ICON}
            on={draft.onDiscord}
            onSwitch={(onDiscord) => onUpdate((now) => ({ ...now, onDiscord }))}
            everyone={discordWho.everyone}
            onEveryone={(everyone) => onUpdate((now) => ({ ...now, discordWho: { ...now.discordWho, everyone } }))}
            nobody={discordWho.roleIds.length + discordWho.twitchRoles.length === 0}
          >
            <DiscordWho discord={discord} value={discordWho} onUpdate={(change) => onUpdate((now) => ({ ...now, discordWho: change(now.discordWho) }))} />
          </Platform>
        )}
        {bot === "add" && !twitchOnly && (
          <li className="flex min-h-15 items-center gap-3 p-3">
            <h4 className="flex flex-1 items-center gap-2 text-sm font-medium">
              {DISCORD_ICON} Discord
            </h4>
            {/* In a new tab, so what they typed stays. */}
            <Button asChild variant="outline" size="sm" className="h-11 md:h-8">
              <a href={DISCORD_HOME} target="_blank">
                Add the bot
              </a>
            </Button>
          </li>
        )}
      </ul>
      <FieldError>{error}</FieldError>
    </section>
  );
}
