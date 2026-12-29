"use client";

import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Card, IconButton, Switch } from "@repo/ui";
import { deleteDiscordMessageSchedule, switchDiscordMessageSchedule } from "@/actions/discord/message-schedules";
import { OnOrOff } from "@/components/discord/feature-switch";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { describeTiming } from "@/lib/discord/messages/timing";
import { describeNext, type MessageTime } from "@/lib/discord/messages/view";
import { ChannelName } from "@/components/discord/parts/names";
import { TimeForm } from "./time-form";

interface TimeRowProps {
  guildId: string;
  messageId: string;
  time: MessageTime;
}

/** One time the message goes out: when the next one is, its switch, and why the last one didn't make it. */
export function TimeRow({ guildId, messageId, time }: TimeRowProps) {
  const { id, timing, channelId, deletePrevious, problems } = time;
  const [editing, setEditing] = useState(false);
  const [enabled, setEnabled] = useState(time.enabled);
  const [pending, startTransition] = useActionTransition();
  const label = describeTiming(timing);

  function toggle(next: boolean) {
    setEnabled(next);
    startTransition(async () => {
      const answer = await requestOrFail(
        () => switchDiscordMessageSchedule({ guildId, id, enabled: next }),
        (error) => ({ success: false as const, error }),
        `Couldn't switch it ${next ? "on" : "off"}: StreamWizard didn't answer. Check your connection and try again.`,
      );
      const error = answer.success ? answer.refused?.text : answer.error;
      if (!error) return;
      setEnabled(!next);
      toast.error(error, { duration: 10_000 });
    });
  }

  function remove() {
    startTransition(async () => {
      const answer = await requestOrFail(
        () => deleteDiscordMessageSchedule({ guildId, id }),
        (error) => ({ success: false as const, error }),
        "StreamWizard didn't answer. Reload the page to see if it's gone before you try again.",
      );
      if (answer.success) toast.success("Deleted. What it posted stays in Discord.");
      else toast.error(answer.error, { duration: 10_000 });
    });
  }

  if (editing) {
    return (
      <li>
        <TimeForm guildId={guildId} messageId={messageId} id={id} saved={{ timing, channelId, deletePrevious }} isOn={enabled} onDone={() => setEditing(false)} />
      </li>
    );
  }
  return (
    <li>
      <Card className="gap-2 p-4">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{label}</p>
            <p className="text-muted-foreground text-sm">{describeNext({ ...time, enabled })}</p>
            <p className="text-muted-foreground truncate text-sm">
              In <ChannelName id={channelId} />
            </p>
          </div>
          <IconButton variant="ghost" label={`Change "${label}"`} disabled={pending} onClick={() => setEditing(true)}>
            <Pencil className="h-4 w-4" />
          </IconButton>
          <IconButton variant="ghost" label={`Delete "${label}"`} disabled={pending} onClick={remove}>
            <Trash2 className="h-4 w-4" />
          </IconButton>
          <OnOrOff enabled={enabled} />
          <Switch checked={enabled} disabled={pending} onCheckedChange={toggle} aria-label={`${label}, on or off`} />
        </div>
        <ProblemList problems={problems} />
      </Card>
    </li>
  );
}
