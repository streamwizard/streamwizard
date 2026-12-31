"use client";

import { Suspense, use, useState } from "react";
import { Copy, Pencil } from "lucide-react";
import { Badge, IconButton } from "@repo/ui";
import { useServerOptions } from "@/components/discord/parts/server-options";
import type { LinkSetup } from "@/lib/discord/invites/extras";
import {
  followedText,
  hasCrowd,
  inviteTitle,
  inviteUrl,
  type InviteRow as Invite,
  shortInviteUrl,
  stayedPercent,
} from "@/lib/discord/invites/overview";
import { copyInvite } from "./copy-invite";
import { EditInviteDialog } from "./edit-invite-dialog";

/** What people are called by their Discord id. Comes in after the page. */
export type InviterNames = Promise<Map<string, string>>;

/** The channel people land in, when Discord says what it's called now. */
function ChannelName({ id }: { id: string }) {
  const answer = useServerOptions();
  if (answer.status === "unread") return null;
  return <> · {answer.channels.find(({ value }) => value === id)?.label ?? "hidden or deleted channel"}</>;
}

function MadeBy({ id, inviters }: { id: string; inviters: InviterNames }) {
  const name = use(inviters).get(id);
  return name ? <> by {name}</> : null;
}

const ORIGINS = { link: "Made in Discord", ours: "Made here", vanity: "Your server's own address" };

/** Where a link comes from, on one line. */
function Origin({ invite, inviters }: { invite: Invite; inviters: InviterNames }) {
  const { kind, code, name, channelId, inviterId } = invite;
  if (kind === "voice") return <>Every link that somebody made for their voice channel</>;
  if (kind === "forgotten") return <>A link that was deleted or ran out</>;
  return (
    <>
      {ORIGINS[kind]}
      <Suspense>{kind === "link" && inviterId && <MadeBy id={inviterId} inviters={inviters} />}</Suspense>
      <Suspense>{channelId && !invite.gone && <ChannelName id={channelId} />}</Suspense>
      {name && code && <> · {shortInviteUrl(code)}</>}
    </>
  );
}

function RoleName({ id }: { id: string }) {
  const answer = useServerOptions();
  if (answer.status === "unread") return "a role";
  const name = answer.roles.find(({ value }) => value === id)?.label;
  return name ? `@${name}` : "a role that was deleted in Discord";
}

/** What whoever joins with it gets, on one line. */
function Extras({ extras: { roleId, welcomeText }, gone }: { extras: NonNullable<Invite["extras"]>; gone: boolean }) {
  return (
    <p className="text-sm break-words">
      {roleId && (
        <>
          {gone ? "Gave" : "Gives"}{" "}
          <Suspense fallback="a role">
            <RoleName id={roleId} />
          </Suspense>
        </>
      )}
      {roleId && welcomeText && " · "}
      {welcomeText && (gone ? "Had its own welcome text" : "Has its own welcome text")}
    </p>
  );
}

/**
 * How many joined next to the best link: in full colour who is still here, then
 * who left, and striped who we couldn't follow. The numbers beside it say the same.
 */
function JoinBar({ invite: { joined, followed, stillHere }, most }: { invite: Invite; most: number }) {
  const share = (count: number) => ({ width: `${(count / joined) * 100}%` });
  return (
    <div aria-hidden className="h-2 min-w-0 sm:flex-1">
      <div className="flex h-full overflow-hidden rounded-r-sm" style={{ width: `max(${(joined / most) * 100}%, 4px)` }}>
        <div className="bg-primary" style={share(stillHere)} />
        <div className="bg-primary/25" style={share(followed - stillHere)} />
        <div
          className="bg-[repeating-linear-gradient(135deg,var(--primary)_0_2px,transparent_2px_5px)] opacity-60"
          style={share(joined - followed)}
        />
      </div>
    </div>
  );
}

interface InviteRowProps {
  guildId: string;
  invite: Invite;
  inviters: InviterNames;
  /** How many people the best link brought in. */
  most: number;
  best?: boolean;
  setup: LinkSetup;
  isOn: boolean;
}

/** One invite link: what it is, what it brought in, and its two buttons. */
export function InviteRow({ guildId, invite, inviters, most, best = false, setup, isOn }: InviteRowProps) {
  const [editing, setEditing] = useState(false);
  const { code, kind, joined, stillHere, gone, extras } = invite;
  const title = inviteTitle(invite);
  const hasRow = code !== null && kind !== "forgotten";

  return (
    <li className="space-y-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{title}</h3>
            {best && <Badge data-record="true">Brings in the most</Badge>}
            {gone && (
              <Badge variant="outline" data-record="true">
                Gone
              </Badge>
            )}
          </div>
          <p className="text-muted-foreground text-sm break-words">
            <Origin invite={invite} inviters={inviters} />
          </p>
          {extras && <Extras extras={extras} gone={gone} />}
        </div>
        {hasRow && (
          <div className="-my-1.5 flex shrink-0">
            {!gone && (
              <IconButton variant="ghost" label={`Copy ${title}`} onClick={() => copyInvite(inviteUrl(code))}>
                <Copy className="h-4 w-4" />
              </IconButton>
            )}
            <IconButton variant="ghost" label={`Set up ${title}`} onClick={() => setEditing(true)}>
              <Pencil className="h-4 w-4" />
            </IconButton>
            {editing && <EditInviteDialog guildId={guildId} code={code} invite={invite} setup={setup} isOn={isOn} onClose={() => setEditing(false)} />}
          </div>
        )}
      </div>
      {joined > 0 ? (
        <div className="space-y-1 text-sm tabular-nums">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            <JoinBar invite={invite} most={most} />
            <p className="shrink-0 sm:min-w-60 sm:text-right">
              <strong className="font-semibold">{joined.toLocaleString("en-US")}</strong> joined
              {!hasCrowd(invite) && (
                <>
                  , <strong className="font-semibold">{stillHere.toLocaleString("en-US")}</strong> still here ({stayedPercent(invite)}%)
                </>
              )}
            </p>
          </div>
          {hasCrowd(invite) && <p className="text-muted-foreground sm:text-right">{followedText(invite)}</p>}
        </div>
      ) : (
        <p className="text-muted-foreground text-sm" data-record="true">
          Nobody joined with it yet
        </p>
      )}
    </li>
  );
}
