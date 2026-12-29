"use client";

import { Button, Switch } from "@repo/ui";
import type { ReactNode } from "react";
import { FieldError } from "@/components/shared/commands/field-error";
import { PlatformLabel } from "@/components/shared/commands/platform-label";
import { UnseenNote } from "@/components/shared/commands/unseen-note";
import { AudienceDetails } from "@/components/shared/fields/audience-details";
import { whoInDiscord, whoOnTwitch } from "@/lib/commands/describe";
import type { CommandDraft } from "@/lib/commands/draft";
import { unseenIn } from "@/lib/commands/permissions";
import { DISCORD_HOME } from "@/lib/discord/pages";
import { useBuilderOptions } from "../builder-options";
import { DiscordWhoMenu, TwitchWhoMenu } from "./who-menu";

type RowProps = {
  name: "Twitch" | "Discord";
  on: boolean;
  /** Left out when it is the only place there is. */
  onSwitch?(on: boolean): void;
  children: ReactNode;
};

function Row({ name, on, onSwitch, children }: RowProps) {
  return (
    <div className="flex min-h-11 items-center gap-3 md:min-h-9">
      <span className="flex w-20 shrink-0 items-center gap-2 text-sm">
        <PlatformLabel name={name} />
      </span>
      <div className="min-w-0 flex-1">{on ? children : <p className="text-muted-foreground text-right text-sm">Off</p>}</div>
      {onSwitch && <Switch checked={on} onCheckedChange={onSwitch} aria-label={`Works on ${name}`} className="relative after:absolute after:-inset-x-1.5 after:-inset-y-3.5" />}
    </div>
  );
}

/** Below a dropdown, as wide as that. */
const UNDER = "space-y-2 pl-[5.75rem] empty:hidden";

type CommandWhoProps = {
  /** How it is saved now: the page asks for the Twitch permission of that one already. */
  saved: CommandDraft;
  draft: CommandDraft;
  error: string | undefined;
  onUpdate(change: (now: CommandDraft) => CommandDraft): void;
};

/** Where a command works and for whom there: a line per platform. */
export function CommandWho({ saved, draft, error, onUpdate }: CommandWhoProps) {
  const { startedBy, discord } = useBuilderOptions();
  const { bot, granted } = startedBy;
  const hasDiscord = bot === "ready";
  const { onTwitch, onDiscord, twitchWho, discordWho } = draft;
  const allowed = { granted, hasDiscord };
  const asked = unseenIn(saved, allowed);
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">Who can use it</h3>
      <Row name="Twitch" on={onTwitch} onSwitch={hasDiscord || !onTwitch ? (on) => onUpdate((now) => ({ ...now, onTwitch: on })) : undefined}>
        <TwitchWhoMenu
          now={whoOnTwitch(draft)}
          roles={twitchWho.roles}
          onUpdate={(change) => onUpdate((now) => ({ ...now, twitchWho: { ...now.twitchWho, roles: change(now.twitchWho.roles) } }))}
        />
      </Row>
      {onTwitch && (
        <div className={UNDER}>
          <AudienceDetails roles={twitchWho.roles} value={twitchWho} onChange={(patch) => onUpdate((now) => ({ ...now, twitchWho: { ...now.twitchWho, ...patch } }))} />
        </div>
      )}
      {hasDiscord && (
        <>
          <Row name="Discord" on={onDiscord} onSwitch={(on) => onUpdate((now) => ({ ...now, onDiscord: on }))}>
            <DiscordWhoMenu now={whoInDiscord(draft)} value={discordWho} discord={discord} onUpdate={(change) => onUpdate((now) => ({ ...now, discordWho: change(now.discordWho) }))} />
          </Row>
          {onDiscord && !discordWho.everyone && discordWho.twitchRoles.length > 0 && (
            <div className={UNDER}>
              <AudienceDetails
                roles={discordWho.twitchRoles}
                value={{ minSubTier: discordWho.minSubTier, minFollowDays: discordWho.minFollowDays }}
                onChange={(patch) => onUpdate((now) => ({ ...now, discordWho: { ...now.discordWho, ...patch } }))}
              />
              <p className="text-muted-foreground text-xs">In Discord they connect Twitch once, so the bot knows who they are.</p>
            </div>
          )}
        </>
      )}
      {bot === "add" && (
        <Row name="Discord" on>
          {/* In a new tab, so what they typed stays. */}
          <Button asChild variant="outline" className="h-11 w-full md:h-9">
            <a href={DISCORD_HOME} target="_blank">
              Add the bot
            </a>
          </Button>
        </Row>
      )}
      <UnseenNote roles={unseenIn(draft, allowed).filter((role) => !asked.includes(role))} />
      <FieldError>{error}</FieldError>
    </section>
  );
}
