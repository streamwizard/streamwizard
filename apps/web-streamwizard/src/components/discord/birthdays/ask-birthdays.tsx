"use client";

import Link from "next/link";
import { MessageSquarePlus } from "lucide-react";
import { Button, Card } from "@repo/ui";
import { useNewMessage } from "@/components/discord/messages/use-new-message";
import { discordServerPath } from "@/lib/discord/pages";

interface AskBirthdaysProps {
  guildId: string;
  /** How many members filled theirs in. */
  count: number;
  /** The message with the button, when they made one. */
  messageId: string | null;
  /** The plan has no room for another message. */
  isFull: boolean;
}

const howMany = (count: number): string => {
  if (count === 0) return "Nobody filled in their birthday yet.";
  return count === 1 ? "1 member filled in their birthday." : `${count.toLocaleString("en-US")} members filled in their birthday.`;
};

/** Without birthdays there is nothing to celebrate: how they come in, and how many there are. */
export function AskBirthdays({ guildId, count, messageId, isFull }: AskBirthdaysProps) {
  const { pending, create } = useNewMessage(guildId);
  return (
    <Card className="gap-3 p-4">
      <div className="space-y-1 text-sm" data-record="true">
        <h2 className="font-medium">Ask your members for their birthday</h2>
        <p>{howMany(count)}</p>
        <p className="text-muted-foreground">
          They type <code>/birthday set</code>, or press the button in a message of the bot. They fill it in themselves: a day and a month, no year. They can always take it out again with{" "}
          <code>/birthday remove</code>.
        </p>
      </div>
      {messageId ? (
        <Button asChild variant="outline" size="sm" className="h-11 self-start md:h-8">
          <Link href={discordServerPath(guildId, `messages/${messageId}`)}>Open your message with the button</Link>
        </Button>
      ) : isFull ? (
        <p className="text-muted-foreground text-sm" data-record="true">
          Want a message with a button? You&apos;re using all the messages of your plan, so delete one first.
        </p>
      ) : (
        <Button type="button" variant="outline" size="sm" className="h-11 self-start md:h-8" disabled={pending} onClick={() => create("birthdays")}>
          <MessageSquarePlus aria-hidden />
          {pending ? "Making it…" : "Make a message with the button"}
        </Button>
      )}
    </Card>
  );
}
