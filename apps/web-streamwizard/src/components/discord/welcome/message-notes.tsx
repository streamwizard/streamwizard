"use client";

import { useMemo } from "react";
import { AtSign, ShieldCheck } from "lucide-react";
import { Button } from "@repo/ui";
import type { BuiltMessage } from "@repo/discord-message";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { longNameIssues, nameGoesAbove, pingsNewMember, withPing } from "@/lib/discord/welcome/message";

export interface MessageNotesProps {
  message: BuiltMessage;
  serverName: string;
  onChange(message: BuiltMessage): void;
}

/** Whether they get a ping, with a button that puts it in. */
export function PingNote({ message, onChange }: Omit<MessageNotesProps, "serverName">) {
  const pinged = pingsNewMember(message);
  const hasCard = message.elements.some(({ type }) => type === "embed");
  return (
    <div className="flex flex-wrap items-start gap-x-2.5 gap-y-1">
      <AtSign aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1" data-record="true">
        {pinged && "They get a ping, because their name is in the text."}
        {nameGoesAbove(message) && " Discord doesn't notify anybody for a name inside a card, so the bot also puts it above."}
        {!pinged &&
          "They don't get a ping. That only happens when their name is in the text, not in a title or on a banner."}
      </p>
      {!pinged && hasCard && (
        <Button type="button" variant="outline" size="sm" className="h-10 md:h-8" onClick={() => onChange(withPing(message))}>
          Ping them
        </Button>
      )}
    </div>
  );
}

/** What the builder can't show: whether the new member gets a ping, and what a long name does to the message. */
export function MessageNotes({ message, serverName, onChange }: MessageNotesProps) {
  const issues = useMemo(() => longNameIssues(message, serverName), [message, serverName]);

  return (
    <div className="text-muted-foreground space-y-2 text-sm">
      <ProblemList problems={[...new Set(issues.map((issue) => issue.message))]} />
      <PingNote message={message} onChange={onChange} />
      <div className="flex items-start gap-2.5">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 flex-1" data-record="true">
          If Discord asks new members to accept rules first, they get this once they did.
        </p>
      </div>
    </div>
  );
}
