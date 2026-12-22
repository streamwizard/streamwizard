"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, RefreshCcw } from "lucide-react";
import { Button, LoadingSpinner } from "@repo/ui";
import { CLIPS_TEMPLATE_SLUG, isStarterLocked, type StarterTemplate } from "@/lib/onboarding/setup-steps";
import { EXISTING_OVERLAY_CHOICE } from "@/hooks/onboarding/use-onboarding-overlay";
import { TemplatePreview } from "./template-preview";
import type { SyncState } from "./sync-now-step";

type PickOverlayStepProps = {
  templates: StarterTemplate[] | null;
  existingName: string | null;
  clipCount: number;
  syncState: SyncState;
  syncError: string | null;
  onSyncClips: () => void;
  selected: string | null;
  onSelect: (choice: string) => void;
  loadError: string | null;
  createError: string | null;
  onRetry: () => void;
};

// Step two: the thing that ends up on stream. A template, not a blank canvas,
// so there is something to see in OBS a minute from now. The editor is there
// afterwards for whoever wants to move things around.
export function PickOverlayStep({
  templates,
  existingName,
  clipCount,
  syncState,
  syncError,
  onSyncClips,
  selected,
  onSelect,
  loadError,
  createError,
  onRetry,
}: PickOverlayStepProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h2 data-record="true" className="text-xl font-semibold">Now, something for your stream.</h2>
        <p data-record="true" className="text-sm text-muted-foreground">
          Pick an overlay. It goes into OBS in the next step, and you can change every bit of it later.
        </p>
      </div>

      {templates === null && !loadError && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span className="h-4 w-4 shrink-0">
            <LoadingSpinner />
          </span>
          Loading templates...
        </div>
      )}

      {loadError && (
        <div className="flex items-center gap-3 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span className="flex-1">{loadError}</span>
          <Button data-record="true" size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}

      {templates && (
        <div role="radiogroup" aria-label="Overlay" className="grid gap-2">
          {existingName && (
            <Choice
              id={EXISTING_OVERLAY_CHOICE}
              name={`Use ${existingName}`}
              // The streamer's own overlay title: stays masked in replays.
              nameIsOurs={false}
              description="The overlay you already made. Straight to OBS with it."
              preview="existing"
              selected={selected}
              onSelect={onSelect}
            />
          )}
          {templates.map((template) => {
            const isClips = template.slug === CLIPS_TEMPLATE_SLUG;
            const locked = isStarterLocked(template.slug, clipCount);
            return (
              <Choice
                key={template.slug}
                id={template.slug}
                name={template.name}
                nameIsOurs
                description={
                  locked
                    ? "Plays your own clips on a loop, once there are clips to play."
                    : isClips
                      ? "Plays your own clips on a loop. Ready the second it loads."
                      : (template.description ?? "")
                }
                badge={
                  locked
                    ? syncState === "done" || syncState === "skipped"
                      ? "Clips on the way"
                      : "Sync clips first"
                    : isClips
                      ? "Your clips"
                      : undefined
                }
                preview={template.slug}
                disabled={locked}
                selected={selected}
                onSelect={onSelect}
              />
            );
          })}
        </div>
      )}

      {templates?.some((t) => isStarterLocked(t.slug, clipCount)) && (
        <ClipsSyncNote state={syncState} error={syncError} onSync={onSyncClips} />
      )}

      {createError && (
        <div className="flex items-center gap-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {createError}
        </div>
      )}
    </div>
  );
}

// Under a locked clip player: a way to get the clips in without leaving the
// step. A sync that already ran won't run again within the hour, so after one
// this re-checks by itself every 5 s for a minute (the clips of a fresh sync
// land a few seconds after it starts), then leaves it to "Check again".
const AUTO_CHECK_MS = 5_000;
const AUTO_CHECKS = 12;

function ClipsSyncNote({ state, error, onSync }: { state: SyncState; error: string | null; onSync: () => void }) {
  const router = useRouter();
  const [checking, startChecking] = useTransition();
  const [checks, setChecks] = useState(0);
  const synced = state === "done" || state === "skipped";

  useEffect(() => {
    if (!synced) return;
    let runs = 0;
    const timer = setInterval(() => {
      runs += 1;
      if (runs > AUTO_CHECKS) return clearInterval(timer);
      router.refresh();
    }, AUTO_CHECK_MS);
    return () => clearInterval(timer);
  }, [synced, router]);

  let text: string;
  if (state === "syncing") text = "Pulling in your clips...";
  else if (state === "error") text = `Sync didn't work: ${error ?? "something broke"}`;
  else if (checking) text = "Checking for your clips...";
  else if (synced && checks > 0) text = "Still no clips. If your channel has clips on Twitch, give it a minute and check again.";
  else if (synced) text = "No clips in yet. A big clip history takes a few minutes, or your channel has none so far.";
  else text = "Want the clip player? Your clips need to be in StreamWizard first.";

  return (
    <div
      className={`flex flex-col gap-2 rounded-xl border px-3 py-2 text-xs sm:flex-row sm:items-center ${
        state === "error" ? "border-destructive/40 text-destructive" : "border-white/[0.08] bg-white/[0.02] text-muted-foreground"
      }`}
      aria-live="polite"
    >
      {/* An error carries rest-api's message, so only our own lines are recorded. */}
      <p data-record={state === "error" ? undefined : "true"} className="flex-1">
        {text}
      </p>
      {state !== "syncing" && (
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          disabled={checking}
          onClick={() => {
            if (!synced) return onSync();
            setChecks((n) => n + 1);
            startChecking(() => router.refresh());
          }}
        >
          <RefreshCcw className={`mr-1.5 h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} />
          {synced ? "Check again" : state === "error" ? "Try again" : "Sync my clips"}
        </Button>
      )}
    </div>
  );
}

function Choice({
  id,
  name,
  description,
  badge,
  preview,
  disabled = false,
  nameIsOurs,
  selected,
  onSelect,
}: {
  id: string;
  name: string;
  /** A template name from our catalog, safe to show in replays. */
  nameIsOurs: boolean;
  description: string;
  badge?: string;
  preview: string;
  disabled?: boolean;
  selected: string | null;
  onSelect: (choice: string) => void;
}) {
  const active = selected === id;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-disabled={disabled}
      disabled={disabled}
      onClick={() => onSelect(id)}
      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-colors ${
        disabled
          ? "cursor-not-allowed border-white/[0.06] bg-white/[0.01] opacity-50 grayscale"
          : active
            ? "border-primary bg-primary/10"
            : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
      }`}
    >
      <span
        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
          active ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"
        }`}
      >
        {active && <Check className="h-3 w-3" />}
      </span>
      <TemplatePreview slug={preview} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span data-record={nameIsOurs ? "true" : undefined} className="flex items-center gap-2 text-sm font-medium">
          {name}
          {badge && (
            <span
              data-record="true"
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                disabled ? "bg-white/10 text-muted-foreground" : "bg-purple-500/15 text-purple-300"
              }`}
            >
              {badge}
            </span>
          )}
        </span>
        <span data-record="true" className="text-xs text-muted-foreground">{description}</span>
      </span>
    </button>
  );
}
