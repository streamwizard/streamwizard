"use client";

import { Button } from "@repo/ui";
import { COMMAND_LIMITS, DISCORD_TWITCH_ROLES, type DiscordWho as Who } from "@repo/commands/schema";
import { X } from "lucide-react";
import { type ReactNode, Suspense, use } from "react";
import { AudienceDetails } from "@/components/shared/fields/audience-details";
import { OptionPicker, type PickerOption } from "@/components/shared/fields/option-picker";
import { CHIP_CLASS, RoleChips } from "@/components/shared/fields/role-chips";
import { rolesOf, toggleDiscordWho, toggleListed } from "@/lib/commands/discord-who";
import type { DiscordOptions } from "@/lib/workflows/discord-choices";

type WhoProps = { value: Who; onUpdate(change: (now: Who) => Who): void };

function RoleList({ value, onUpdate, choices }: WhoProps & { choices: DiscordOptions["choices"] }) {
  const servers = use(choices);
  const { roles, problems, unknown } = rolesOf(servers);
  const options: PickerOption[] = roles
    .filter(({ id }) => !value.roleIds.includes(id))
    .map(({ id, name, color, server }) => ({ value: id, label: name, color: color ?? undefined, group: servers.length > 1 ? server : undefined }));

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
              onClick={() => onUpdate((now) => toggleListed(now, "roleIds", roleId, false))}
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
            onChange={(roleId) => onUpdate((now) => toggleListed(now, "roleIds", roleId, true))}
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
  return (
    <>
      <RoleChips
        label="Who can use it on Discord"
        roles={["everyone", ...DISCORD_TWITCH_ROLES]}
        picked={value.everyone ? ["everyone"] : value.twitchRoles}
        onToggle={(role, on) => onUpdate((now) => toggleDiscordWho(now, role, on))}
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
