"use client";

import { Suspense, use, useId, useState } from "react";
import { Lock, Settings } from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Label,
  Skeleton,
} from "@repo/ui";
import { Picker } from "@repo/ui/components/discord/pickers";
import { saveDiscordAnalytics, stopDiscordAnalytics } from "@/actions/discord/analytics";
import { timeZoneOptions } from "@/components/workflows/builder/settings/schedule-value";
import { useActionTransition } from "@/hooks/use-action-transition";
import { type CountableChannel, type CountableChannels, isCounted } from "@/lib/discord/analytics/channels";

type Choices = Record<string, boolean>;

interface AnalyticsSettingsProps {
  guildId: string;
  timeZone: string;
  channels: Promise<CountableChannels>;
  /** What the streamer chose before, by channel. */
  choices: Choices;
  /** Counting per member is on, and stopping deletes that part. */
  perMember: boolean;
}

/** Which channels count, whose clock it is, and the way to stop. */
export function AnalyticsSettings(props: AnalyticsSettingsProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-11 md:h-9">
          <Settings aria-hidden />
          What counts
        </Button>
      </DialogTrigger>
      <DialogContent
        // On a phone the keyboard would jump up for the time zone.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        className="max-sm:h-dvh max-sm:max-w-none max-sm:content-start max-sm:rounded-none">
        <SettingsForm {...props} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function SettingsForm({ guildId, timeZone: savedZone, channels, choices, perMember, onDone }: AnalyticsSettingsProps & { onDone(): void }) {
  const id = useId();
  const [timeZone, setTimeZone] = useState(savedZone);
  const [changed, setChanged] = useState<Choices>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useActionTransition();

  function run(job: () => Promise<{ success: true } | { success: false; error: string }>, done: string) {
    setError(null);
    startTransition(async () => {
      const answer = await job();
      if (!answer.success) return setError(answer.error);
      toast.success(done);
      onDone();
    }, "StreamWizard didn't answer. Reload the page to see what is saved before you try again.");
  }

  return (
    <form
      className="flex min-h-0 flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        run(() => saveDiscordAnalytics({ guildId, timeZone, channels: changed }), "Saved. It counts from now on.");
      }}
    >
      <DialogHeader>
        <DialogTitle data-record="true">What counts</DialogTitle>
        <DialogDescription data-record="true">This is about what we count from now on. What is counted already stays.</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor={`${id}-zone`}>Time zone of your server</Label>
        <Picker
          id={`${id}-zone`}
          options={timeZoneOptions(timeZone)}
          value={timeZone}
          onChange={(zone) => zone && setTimeZone(zone)}
          placeholder="Pick a time zone"
          emptyText="No time zone by that name."
          disabled={pending}
        />
      </div>
      <Suspense fallback={<Skeleton className="h-64" />}>
        <ChannelChoices channels={channels} choices={{ ...choices, ...changed }} disabled={pending} onChange={(channelId, counted) => setChanged((now) => ({ ...now, [channelId]: counted }))} />
      </Suspense>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      {perMember && (
        <p className="text-muted-foreground text-sm" data-record="true">
          Stop counting also deletes what we counted per member. You can&apos;t get that back. The totals of your server stay.
        </p>
      )}
      <DialogFooter className="sm:justify-between">
        <Button
          type="button"
          variant="outline"
          className="h-11 md:h-9"
          disabled={pending}
          onClick={() => run(() => stopDiscordAnalytics({ guildId }), "We stopped counting.")}
        >
          Stop counting
        </Button>
        <Button type="submit" className="h-11 md:h-9" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}

interface ChannelChoicesProps {
  channels: Promise<CountableChannels>;
  choices: Choices;
  disabled: boolean;
  onChange(channelId: string, counted: boolean): void;
}

function ChannelChoices({ channels, choices, disabled, onChange }: ChannelChoicesProps) {
  const answer = use(channels);
  if (answer.status === "unread") return <p className="text-muted-foreground text-sm">{answer.text}</p>;
  const groups = Map.groupBy(answer.channels, ({ group }) => group);
  const left = answer.channels.filter((channel) => channel.isPrivate && !isCounted(channel, choices)).length;

  return (
    <fieldset className="min-h-0 min-w-0 space-y-2">
      <legend className="text-sm font-medium" data-record="true">
        Channels
      </legend>
      <p className="text-muted-foreground text-sm">
        {left > 0 ? `${left} private ${left === 1 ? "channel doesn't" : "channels don't"} count. ` : ""}Tickets never count.
      </p>
      <div className="max-h-[40dvh] space-y-4 overflow-y-auto pr-2">
        {[...groups].map(([group, inGroup]) => (
          <div key={group}>
            <p className="text-muted-foreground text-xs">{group}</p>
            {inGroup.map((channel) => (
              <ChannelChoice key={channel.id} channel={channel} counted={isCounted(channel, choices)} disabled={disabled} onChange={onChange} />
            ))}
          </div>
        ))}
      </div>
    </fieldset>
  );
}

function ChannelChoice({ channel, counted, disabled, onChange }: { channel: CountableChannel; counted: boolean } & Pick<ChannelChoicesProps, "disabled" | "onChange">) {
  return (
    <Label className="flex min-h-11 items-center gap-3 font-normal md:min-h-8">
      <Checkbox checked={counted} disabled={disabled} onCheckedChange={(next) => onChange(channel.id, next === true)} />
      <span className="min-w-0 truncate">{channel.name}</span>
      {channel.isPrivate && (
        <span className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
          <Lock aria-hidden className="size-3.5" />
          Private
        </span>
      )}
    </Label>
  );
}
