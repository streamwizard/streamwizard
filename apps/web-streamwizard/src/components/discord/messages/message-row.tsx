"use client";

import Link from "next/link";
import { useState } from "react";
import { Clock, Copy, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { IconButton } from "@repo/ui";
import { duplicateDiscordMessage } from "@/actions/discord/messages";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { describeTimes, type MessageSummary } from "@/lib/discord/messages/view";
import { discordServerPath } from "@/lib/discord/pages";
import { ChannelName } from "@/components/discord/parts/names";
import { DeleteMessage } from "./delete-message";
import { StatusBadge } from "./status-badge";
import { TAKE_DOWN, TakeDownMessage } from "./take-down-message";

interface MessageRowProps {
  guildId: string;
  message: MessageSummary;
  /** The plan allows no more messages. */
  atLimit: boolean;
}

/** One message: where it is, whether Discord has the newest one, and when it goes out by itself. */
export function MessageRow({ guildId, message, atLimit }: MessageRowProps) {
  const { id, name, status, channelId, times } = message;
  const [takingDown, setTakingDown] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pending, startTransition] = useActionTransition();
  const timed = describeTimes(times);

  function copy() {
    startTransition(async () => {
      const answer = await requestOrFail(
        () => duplicateDiscordMessage({ guildId, id }),
        (error) => ({ success: false as const, error }),
        "StreamWizard didn't answer. Reload the page to see if the copy is there before you try again.",
      );
      if (answer.success) toast.success("Copied. The copy isn't in Discord yet.");
      else toast.error(answer.error, { duration: 10_000 });
    });
  }

  return (
    <li className="space-y-2 p-4">
      <div className="flex items-start gap-3">
        <Link
          href={discordServerPath(guildId, `messages/${id}`)}
          className="focus-visible:ring-ring/50 min-w-0 flex-1 space-y-1 rounded outline-none focus-visible:ring-[3px]"
        >
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 truncate text-sm font-medium">{name}</span>
            <StatusBadge status={status} />
          </span>
          <span className="text-muted-foreground block truncate text-sm">
            {channelId === null ? "No channel yet" : status === "draft" ? <>Goes to <ChannelName id={channelId} /></> : <>In <ChannelName id={channelId} /></>}
          </span>
          {timed && (
            <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
              <Clock aria-hidden className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0">{timed}</span>
            </span>
          )}
        </Link>
        <div className="-my-1.5 flex shrink-0">
          <IconButton variant="ghost" label={`Copy ${name}`} disabled={pending || atLimit} onClick={copy}>
            <Copy className="h-4 w-4" />
          </IconButton>
          {status !== "draft" && (
            <IconButton variant="ghost" label={`${TAKE_DOWN}: ${name}`} disabled={pending} onClick={() => setTakingDown(true)}>
              <Undo2 className="h-4 w-4" />
            </IconButton>
          )}
          <IconButton variant="ghost" label={`Delete ${name}`} disabled={pending} onClick={() => setDeleting(true)}>
            <Trash2 className="h-4 w-4" />
          </IconButton>
        </div>
      </div>
      <ProblemList problems={[...new Set(times.flatMap(({ problems }) => problems))]} />
      <TakeDownMessage guildId={guildId} message={message} open={takingDown} onOpenChange={setTakingDown} />
      <DeleteMessage guildId={guildId} message={message} open={deleting} onOpenChange={setDeleting} />
    </li>
  );
}
