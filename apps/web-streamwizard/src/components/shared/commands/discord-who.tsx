"use client";

import { Button } from "@repo/ui";
import { COMMAND_LIMITS, DISCORD_TWITCH_ROLES, type DiscordTwitchRole, type DiscordWho as Who } from "@repo/commands/schema";
import { X } from "lucide-react";
import { type ReactNode, Suspense, use } from "react";
import { AudienceDetails } from "@/components/shared/fields/audience-details";
import { OptionPicker, type PickerOption } from "@/components/shared/fields/option-picker";
import { CHIP_CLASS, RoleChips } from "@/components/shared/fields/role-chips";
import type { DiscordOptions } from "@/lib/workflows/discord-choices";

type WhoProps = { value: Who; onUpdate(change: (now: Who) => Who): void };

/** Picks or drops one. Everyone and the rest never go together, like on Twitch. */
function toggled<K extends "roleIds" | "twitchRoles">(now: Who, list: K, item: Who[K][number], on: boolean): Who {
  const rest = (now[list] as (typeof item)[]).filter((other) => other !== item);
  return { ...now, everyone: false, [list]: on ? [...rest, item] : rest };
}

function RoleList({ value, onUpdate, choices }: WhoProps & { choices: DiscordOptions["choices"] }) {
  const servers = use(choices);
  const roles = servers.flatMap((server) => server.roles.map((role) => ({ ...role, server: server.name })));
  const problems = servers.flatMap(({ name, problem }) => (problem ? [`${name}: ${problem}`] : []));
  const options: PickerOption[] = roles
    .filter(({ id }) => !value.roleIds.includes(id))
    .map(({ id, name, color, server }) => ({ value: id, label: name, color: color ?? undefined, group: servers.length > 1 ? server : undefined }));
  // Only gone for sure when every server gave its list.
  const unknown = problems.length > 0 ? "A role we can't see now" : "Deleted role";

  return (
    <>
      <div className="flex flex-wrap gap-2 empty:hidden">
        {value.roleIds.map((roleId) => {
          const name = roles.find(({ id }) => id === roleId)?.name ?? unknown;
          return (
            <Button
              key={roleId}
              type="button"
              className={`${CHIP_CLASS} max-w-full`}
              aria-label={`Remove ${name}`}
              onClick={() => onUpdate((now) => toggled(now, "roleIds", roleId, false))}
            >
              <span className="truncate">{name}</span>
              <X aria-hidden />
            </Button>
          );
        })}
        {options.length > 0 && value.roleIds.length < COMMAND_LIMITS.roles && (
          <OptionPicker
            value={undefined}
            options={options}
            placeholder="Add a Discord role"
            label="Discord role"
            className={`${CHIP_CLASS} w-auto border-dashed`}
            onChange={(roleId) => onUpdate((now) => toggled(now, "roleIds", roleId, true))}
          />
        )}
      </div>
      {!value.everyone && problems.map((problem) => <Note key={problem}>{problem}</Note>)}
    </>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground text-sm">{children}</p>;

/** Everyone in Discord, or which people: what somebody is on Twitch, or roles of the server. */
export function DiscordWho({ value, discord, onUpdate }: WhoProps & { discord: DiscordOptions }) {
  const toggle = (role: "everyone" | DiscordTwitchRole, on: boolean) =>
    onUpdate((now) => (role === "everyone" ? { ...now, everyone: on, roleIds: [], twitchRoles: [] } : toggled(now, "twitchRoles", role, on)));
  return (
    <>
      <RoleChips
        label="Who can use it on Discord"
        roles={["everyone", ...DISCORD_TWITCH_ROLES]}
        picked={value.everyone ? ["everyone"] : value.twitchRoles}
        onToggle={toggle}
      />
      {!value.everyone && value.twitchRoles.length > 0 && (
        <>
          <AudienceDetails
            roles={value.twitchRoles}
            value={{ minSubTier: value.minSubTier, minFollowDays: value.minFollowDays }}
            onChange={(patch) => onUpdate((now) => ({ ...now, ...patch }))}
          />
          <Note>This is who they are on Twitch. They connect it to Discord once, the bot gives them the button.</Note>
        </>
      )}
      {discord.servers === null ? (
        !value.everyone && <Note>Couldn&apos;t load your Discord roles. Reload the page in a minute. What you picked is still set.</Note>
      ) : (
        <Suspense fallback={<Note>Asking Discord for your roles…</Note>}>
          <RoleList value={value} onUpdate={onUpdate} choices={discord.choices} />
        </Suspense>
      )}
    </>
  );
}
