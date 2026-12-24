"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@repo/ui";
import type { MessageSummary } from "@/lib/discord/messages/view";
import { discordServerPath } from "@/lib/discord/tabs";
import { DeleteMessage } from "./delete-message";
import { StatusBadge } from "./status-badge";

/** The name of the message, whether Discord has it, and the way to get rid of it. */
export function MessageHead({ guildId, message }: { guildId: string; message: MessageSummary }) {
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="min-w-0 truncate text-lg font-medium">{message.name}</h2>
        <StatusBadge status={message.status} />
      </div>
      <Button variant="ghost" size="sm" className="text-muted-foreground h-11 shrink-0 md:h-8" onClick={() => setDeleting(true)}>
        <Trash2 aria-hidden className="h-4 w-4" />
        Delete
      </Button>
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
