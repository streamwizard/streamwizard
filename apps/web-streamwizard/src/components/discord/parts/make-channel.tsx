"use client";

import { useId, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
} from "@repo/ui";
import type { DiscordServerSwitch } from "@repo/supabase/queries/discord/servers/settings";
import { makeDiscordChannel } from "@/actions/discord/channels";
import { AddBotButton } from "@/components/discord/add-bot-button";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { CHANNEL_NAME_MAX } from "@/schemas/discord/channels";

export interface NewChannelFor {
  guildId: string;
  /** What the channel is called until they change it. */
  name: string;
  /** People talk in it. Left out: only the bot and whoever runs the server write there. */
  forEverybody?: boolean;
  /** Whose page they come back to after adding a permission. */
  feature?: DiscordServerSwitch;
}

interface MakeChannelProps extends NewChannelFor {
  disabled?: boolean;
  onMade(channel: { id: string; name: string }): void;
}

/** Makes a channel that isn't there yet, without going to Discord for it. */
export function MakeChannel({ guildId, name: suggested, forEverybody = false, feature, disabled, onMade }: MakeChannelProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(suggested);
  const [readOnly, setReadOnly] = useState(!forEverybody);
  const [mayNot, setMayNot] = useState(false);
  const [pending, startTransition] = useActionTransition();

  const make = () =>
    startTransition(async () => {
      const answer = await requestOrFail(
        () => makeDiscordChannel({ guildId, name, readOnly }),
        (error) => ({ success: false as const, error }),
        "StreamWizard didn't answer. Look in Discord to see if the channel is there before you try again.",
      );
      if (!answer.success) {
        toast.error(answer.error, { duration: 10_000 });
        return;
      }
      if (answer.id === null) {
        setMayNot(true);
        return;
      }
      onMade({ id: answer.id, name: name.trim() });
      setOpen(false);
      toast.success("The channel is in your server.");
    });

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground -ml-3 h-11 md:h-8" disabled={disabled} data-record="true">
          <Plus aria-hidden />
          Make a new channel
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            // A dialog is a child of the form around it for React.
            event.stopPropagation();
            make();
          }}
        >
          <DialogHeader>
            <DialogTitle>Make a new channel</DialogTitle>
            <DialogDescription>The bot makes it in your server. You can move or rename it in Discord later.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input id={`${id}-name`} className="h-11 md:h-9" value={name} maxLength={CHANNEL_NAME_MAX} disabled={pending} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="space-y-1">
            <Label id={`${id}-who`}>Who can write there</Label>
            <RadioGroup aria-labelledby={`${id}-who`} className="gap-0" value={readOnly ? "bot" : "everybody"} onValueChange={(value) => setReadOnly(value === "bot")} disabled={pending}>
              <Label className="flex min-h-11 items-center gap-2 font-normal md:min-h-8" data-record="true">
                <RadioGroupItem value="bot" />
                Only you and the bot
              </Label>
              <Label className="flex min-h-11 items-center gap-2 font-normal md:min-h-8" data-record="true">
                <RadioGroupItem value="everybody" />
                Everybody
              </Label>
            </RadioGroup>
          </div>
          {mayNot && (
            <div role="alert" className="space-y-2">
              <p className="text-sm text-amber-800 dark:text-amber-400" data-record="true">
                The bot may not make channels in your server. Add that permission, or make the channel in Discord yourself.
              </p>
              <AddBotButton guildId={guildId} feature={feature} type="button" variant="outline" size="sm" className="h-11 md:h-8">
                Add permission
              </AddBotButton>
            </div>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className="h-11 md:h-9" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" className="h-11 md:h-9" disabled={pending || !name.trim()}>
              {pending ? "Making it…" : "Make channel"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
