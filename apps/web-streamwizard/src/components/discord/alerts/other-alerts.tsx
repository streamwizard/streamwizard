"use client";

import { useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger } from "@repo/ui";
import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";
import { isFull, UsageHeading } from "@/components/discord/parts/usage-heading";
import type { AlertChannel, SavedAlert } from "@/lib/discord/alerts/alert";
import { NewAlertForm, SavedAlertForm } from "./alert-forms";
import { AlertSwitch } from "./alert-switch";
import { ChannelLine } from "./channel-line";
import { FindStreamer } from "./find-streamer";

interface OtherAlertsProps {
  guildId: string;
  alerts: SavedAlert[];
  usage: LimitUsage;
  /** Twitch ids that have an alert here, or have their own place on this page. */
  taken: string[];
  /** No alert at all yet, so the first one switches alerts on. */
  switchesOn: boolean;
  alertsOn: boolean;
  /** There is one alert left in total. */
  isLast: boolean;
}

/** Alerts for channels of other people: friends, or the rest of a team. */
export function OtherAlerts({ guildId, alerts, usage, taken, switchesOn, alertsOn, isLast }: OtherAlertsProps) {
  return (
    <section className="space-y-3">
      <UsageHeading small usage={usage} full={`You're using all ${usage.allowed}. Remove one to make room for another.`}>
        Other streamers
      </UsageHeading>
      <p className="text-muted-foreground text-sm" data-record="true">
        Tell your server when a friend or teammate goes live. Each one has its own channel, text and ping.
      </p>
      {alerts.length > 0 && (
        <div className="divide-y border-y">
          {alerts.map((alert) => (
            <OtherAlert key={alert.id} guildId={guildId} alert={alert} isLast={isLast} alertsOn={alertsOn} />
          ))}
        </div>
      )}
      {!isFull(usage) && <AddStreamer guildId={guildId} taken={taken} switchesOn={switchesOn} alertsOn={alertsOn} />}
    </section>
  );
}

function OtherAlert({ guildId, alert, isLast, alertsOn }: Pick<OtherAlertsProps, "guildId" | "isLast" | "alertsOn"> & { alert: SavedAlert }) {
  return (
    // Open by itself when something is wrong with it.
    <Collapsible defaultOpen={alert.problems.length > 0} asChild>
      <div className="py-3">
        <div className="flex items-center gap-3">
          <CollapsibleTrigger className="group focus-visible:ring-ring/50 flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded outline-none focus-visible:ring-[3px]">
            <ChevronDown aria-hidden className="text-muted-foreground h-4 w-4 shrink-0 transition-transform group-data-[state=closed]:-rotate-90 motion-reduce:transition-none" />
            <ChannelLine channel={alert.channel} />
          </CollapsibleTrigger>
          <AlertSwitch key={String(alert.enabled)} guildId={guildId} alert={alert} alertsOn={alertsOn} />
        </div>
        {/* Stays mounted, so closing it doesn't throw away what is typed. */}
        <CollapsibleContent forceMount className="mt-4 data-[state=closed]:hidden">
          <SavedAlertForm guildId={guildId} alert={alert} isLast={isLast} />
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

function AddStreamer({ guildId, taken, switchesOn, alertsOn }: Pick<OtherAlertsProps, "guildId" | "taken" | "switchesOn" | "alertsOn">) {
  const [step, setStep] = useState<"closed" | "search" | AlertChannel>("closed");
  const close = () => setStep("closed");

  if (step === "closed") {
    return (
      <Button variant="outline" className="h-11 md:h-9" onClick={() => setStep("search")}>
        <Plus aria-hidden className="h-4 w-4" /> Add a streamer
      </Button>
    );
  }
  return (
    <div className="space-y-5 border-t pt-4">
      {step === "search" ? (
        <FindStreamer taken={taken} onPick={setStep} onClose={close} />
      ) : (
        <>
          <ChannelLine channel={step} />
          <NewAlertForm key={step.broadcasterId} guildId={guildId} channel={step} switchesOn={switchesOn} alertsOn={alertsOn} onClose={close} />
        </>
      )}
    </div>
  );
}
