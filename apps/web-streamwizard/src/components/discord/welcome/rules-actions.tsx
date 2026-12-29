"use client";

import { useState } from "react";
import { Replace, Trash2, Undo2 } from "lucide-react";
import { Button } from "@repo/ui";
import { DeleteMessage } from "@/components/discord/messages/delete-message";
import { TAKE_DOWN, TakeDownMessage } from "@/components/discord/messages/take-down-message";
import type { MessageSummary } from "@/lib/discord/messages/view";
import { usePickRules } from "./use-pick-rules";

const BUTTON = "text-muted-foreground h-11 md:h-8";

/** The ways to get rid of the rules: out of Discord, out of this page, or gone. */
export function RulesActions({ guildId, rules, unsaved }: { guildId: string; rules: MessageSummary; unsaved: boolean }) {
  const [takingDown, setTakingDown] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { pending, pick } = usePickRules(guildId);
  return (
    <div className="-mx-3 flex flex-wrap border-t pt-2">
      {rules.status !== "draft" && (
        <Button variant="ghost" size="sm" className={BUTTON} disabled={pending} onClick={() => setTakingDown(true)}>
          <Undo2 aria-hidden />
          {TAKE_DOWN}
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        className={BUTTON}
        disabled={pending || unsaved}
        onClick={() => pick(null, "This message is under Messages now. Pick another one, or write new rules.")}
      >
        <Replace aria-hidden />
        Use another message
      </Button>
      <Button variant="ghost" size="sm" className={BUTTON} disabled={pending} onClick={() => setDeleting(true)}>
        <Trash2 aria-hidden />
        Delete
      </Button>
      <TakeDownMessage guildId={guildId} message={rules} open={takingDown} onOpenChange={setTakingDown} />
      <DeleteMessage guildId={guildId} message={rules} open={deleting} onOpenChange={setDeleting} />
    </div>
  );
}
