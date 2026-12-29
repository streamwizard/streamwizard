"use client";

import { useState } from "react";
import { Button, Label } from "@repo/ui";
import { Picker } from "@repo/ui/components/discord/pickers";
import { usePickRules } from "./use-pick-rules";

interface UseOtherMessageProps {
  guildId: string;
  messages: { id: string; name: string }[];
  /** Something typed below would get lost. */
  unsaved: boolean;
}

/** For whoever already wrote their rules as a message. */
export function UseOtherMessage({ guildId, messages, unsaved }: UseOtherMessageProps) {
  const [id, setId] = useState<string | null>(null);
  const { pending, pick } = usePickRules(guildId);
  return (
    <div className="space-y-2">
      <Label htmlFor="other-rules" data-record="true">
        Already have a message with your rules?
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <Picker
            id="other-rules"
            value={id}
            onChange={setId}
            options={messages.map((message) => ({ value: message.id, label: message.name }))}
            placeholder="Pick a message"
            disabled={pending}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-11 md:h-9"
          disabled={pending || id === null || unsaved}
          aria-describedby={unsaved ? "other-rules-unsaved" : undefined}
          onClick={() => pick(id, "These are your rules now. They moved from Messages to this page.")}
        >
          {pending ? "One moment…" : "Use this one"}
        </Button>
      </div>
      {unsaved && (
        <p id="other-rules-unsaved" className="text-muted-foreground text-sm" data-record="true">
          You changed the rules below. Save or undo that first.
        </p>
      )}
    </div>
  );
}
