"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Trash2, Undo2 } from "lucide-react";
import { Button } from "@repo/ui";
import type { MessageSummary } from "@/lib/discord/messages/view";
import { discordServerPath } from "@/lib/discord/pages";
import { DeleteMessage } from "./delete-message";
import { StatusBadge } from "./status-badge";
import { TAKE_DOWN, TakeDownMessage } from "./take-down-message";

const BUTTON = "text-muted-foreground h-11 md:h-8";

/** The name of the message, whether Discord has it, and the ways to get rid of it: only there, or here too. */
export function MessageHead({ guildId, message }: { guildId: string; message: MessageSummary }) {
  const router = useRouter();
  const [takingDown, setTakingDown] = useState(false);
  const [deleting, setDeleting] = useState(false);

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="min-w-0 truncate text-lg font-semibold">{message.name}</h2>
        <StatusBadge status={message.status} />
      </div>
      <div className="-mx-3 flex shrink-0 md:mx-0">
        {message.status !== "draft" && (
          <Button variant="ghost" size="sm" className={BUTTON} onClick={() => setTakingDown(true)}>
            <Undo2 aria-hidden className="h-4 w-4" />
            {TAKE_DOWN}
          </Button>
        )}
        <Button variant="ghost" size="sm" className={BUTTON} onClick={() => setDeleting(true)}>
          <Trash2 aria-hidden className="h-4 w-4" />
          Delete
        </Button>
      </div>
      <TakeDownMessage guildId={guildId} message={message} open={takingDown} onOpenChange={setTakingDown} />
      <DeleteMessage
        guildId={guildId}
        message={message}
        open={deleting}
        onOpenChange={setDeleting}
        onDeleted={() => router.replace(discordServerPath(guildId, "messages"))}
      />
    </div>
  );
}
