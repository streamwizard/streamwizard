"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Switch } from "@repo/ui";
import { Popover, PopoverAnchor, PopoverContent } from "@repo/ui/components/ui/popover";
import type { DiscordServerSwitch } from "@repo/supabase/queries/discord/servers/settings";
import { setDiscordFeature } from "@/actions/discord/features";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { cn } from "@/lib/utils";

interface FeatureSwitchProps {
  guildId: string;
  feature: DiscordServerSwitch;
  label: string;
  enabled: boolean;
  /** Why it can't go on yet, told when somebody tries. Null when it can. It can always go off. */
  missing: string | null;
}

/** The word next to a switch: its color alone is easy to miss. A screen reader hears it from the switch. */
export function OnOrOff({ enabled, always = false }: { enabled: boolean; /** Also on a phone, where there is no switch beside it. */ always?: boolean }) {
  return (
    <span aria-hidden={!always} className={cn("text-muted-foreground w-6 text-right text-sm", !always && "hidden sm:inline")} data-record="true">
      {enabled ? "On" : "Off"}
    </span>
  );
}

export function FeatureSwitch({ guildId, feature, label, enabled: saved, missing }: FeatureSwitchProps) {
  const [enabled, setEnabled] = useState(saved);
  const [tellsWhy, setTellsWhy] = useState(false);
  const [pending, startTransition] = useActionTransition();

  function toggle(next: boolean) {
    if (pending) return;
    if (next && missing) {
      setTellsWhy(true);
      return;
    }
    setEnabled(next);
    startTransition(async () => {
      const answer = await requestOrFail(
        () => setDiscordFeature({ guildId, feature, enabled: next }),
        (error) => ({ success: false as const, error }),
        `StreamWizard didn't answer. Reload the page to see if ${label} is ${next ? "on" : "off"} before you try again.`,
      );
      if (!answer.success) {
        setEnabled(!next);
        toast.error(answer.error, { duration: 10_000 });
      } else if (answer.botKnows) {
        toast.success(`${label} is ${next ? "on" : "off"}.`);
      } else {
        toast.success(`${label} is ${next ? "on" : "off"}. It can take up to a minute before the bot knows.`);
      }
    });
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      <OnOrOff enabled={enabled} />
      <Popover open={tellsWhy && missing !== null} onOpenChange={setTellsWhy}>
        <PopoverAnchor asChild>
          {/* Never disabled: it says why it can't go on, and while it saves it keeps the focus of whoever uses a keyboard. */}
          <Switch checked={enabled} aria-busy={pending} className="aria-busy:opacity-50" onCheckedChange={toggle} aria-label={`${label}, on or off`} />
        </PopoverAnchor>
        <PopoverContent
          align="end"
          className="max-w-[calc(100vw-2rem)] text-sm"
          aria-label={`Why ${label} can't go on yet`}
          // The focus stays on the switch.
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <div role="alert" className="space-y-1">
            <p className="font-medium">{label} can&apos;t go on yet</p>
            <p className="text-muted-foreground">{missing}</p>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
