"use client";

import { useMemo } from "react";
import { AtSign } from "lucide-react";
import { Button } from "@repo/ui";
import type { BuiltMessage } from "@repo/discord-message";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { longNameIssues, nameGoesAbove, pingsNewMember, withPing } from "@/lib/discord/welcome/message";

interface MessageNotesProps {
  message: BuiltMessage;
  serverName: string;
  onChange(message: BuiltMessage): void;
}

/** What the builder can't show: whether the new member gets a ping, and what a long name does to the message. */
export function MessageNotes({ message, serverName, onChange }: MessageNotesProps) {
  const issues = useMemo(() => longNameIssues(message, serverName), [message, serverName]);
  const pinged = pingsNewMember(message);
  const hasCard = message.elements.some(({ type }) => type === "embed");

  return (
    <div className="space-y-2">
      <ProblemList problems={[...new Set(issues.map((issue) => issue.message))]} />
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <AtSign aria-hidden className="h-4 w-4 shrink-0" />
        <p className="min-w-0 flex-1" data-record="true">
          {pinged && "The new member gets a ping, because their name is in the text."}
          {nameGoesAbove(message) && " Discord doesn't notify anybody for a name inside a card, so the bot also puts it above."}
          {!pinged &&
            "The new member doesn't get a ping, because their name isn't in the text. In a title it's only plain words."}
        </p>
        {!pinged && hasCard && (
          <Button type="button" variant="outline" size="sm" className="h-10 md:h-8" onClick={() => onChange(withPing(message))}>
            Ping them
          </Button>
        )}
      </div>
    </div>
  );
}
