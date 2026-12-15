"use client";

import { RefreshCcw } from "lucide-react";
import { Button, DialogFooter, LoadingSpinner } from "@repo/ui";
import type { OnboardingStepId } from "@/lib/onboarding/setup-steps";
import type { SyncState } from "./steps/sync-now-step";

type OnboardingFooterProps = {
  stepId: OnboardingStepId;
  busy: boolean;
  canGoBack: boolean;
  onBack: () => void;
  sync: { state: SyncState; hasClips: boolean; onSync: () => void; onSkip: () => void; onNext: () => void };
  pick: { canPick: boolean; creating: boolean; onPick: () => void; onSkip: () => void };
  obs: { loaded: boolean; saving: boolean; onNext: () => void };
  discord: { done: boolean };
  onFinish: (destination: string) => void;
};

// Same shape on every step: Back on the left, then a way out and the one
// thing this step is for.
export function OnboardingFooter({ stepId, busy, canGoBack, onBack, sync, pick, obs, discord, onFinish }: OnboardingFooterProps) {
  return (
    <DialogFooter className="flex justify-between sm:justify-between">
      {canGoBack ? (
        <Button variant="ghost" onClick={onBack} disabled={busy}>
          Back
        </Button>
      ) : (
        <span />
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row">
        {stepId === "sync-now" && <SyncButtons busy={busy} {...sync} />}

        {stepId === "pick-overlay" && (
          <>
            <Button variant="ghost" onClick={pick.onSkip} disabled={busy}>
              Skip for now
            </Button>
            <Button onClick={pick.onPick} disabled={busy || !pick.canPick}>
              {pick.creating ? (
                <>
                  <span className="mr-2 h-4 w-4 shrink-0">
                    <LoadingSpinner />
                  </span>
                  Building it...
                </>
              ) : (
                "Use this one"
              )}
            </Button>
          </>
        )}

        {stepId === "add-to-obs" &&
          (obs.loaded ? (
            <Button onClick={obs.onNext}>Next</Button>
          ) : (
            <Button variant="ghost" onClick={obs.onNext} disabled={busy}>
              Skip for now
            </Button>
          ))}

        {stepId === "discord" &&
          (discord.done ? (
            <Button onClick={() => onFinish("/dashboard")} disabled={busy}>
              {obs.saving ? "Saving..." : "Take me to my dashboard"}
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => onFinish("/dashboard")} disabled={busy}>
              {obs.saving ? "Saving..." : "Skip"}
            </Button>
          ))}
      </div>
    </DialogFooter>
  );
}

// Two answers instead of a Next button: grab the clips, or skip. Grabbing
// moves on by itself once the sync started; Next only shows after Back.
function SyncButtons({
  busy,
  state,
  hasClips,
  onSync,
  onSkip,
  onNext,
}: OnboardingFooterProps["sync"] & { busy: boolean }) {
  if (state === "done" || state === "skipped") return <Button onClick={onNext}>Next</Button>;
  return (
    <>
      <Button variant="ghost" onClick={onSkip} disabled={busy}>
        Skip
      </Button>
      <Button onClick={onSync} disabled={busy}>
        {state === "syncing" ? (
          <>
            <span className="mr-2 h-4 w-4 shrink-0">
              <LoadingSpinner />
            </span>
            Pulling in your clips...
          </>
        ) : (
          <>
            <RefreshCcw className="mr-2 h-4 w-4" />
            {state === "error" ? "Try again" : hasClips ? "Sync latest clips" : "Grab my clips"}
          </>
        )}
      </Button>
    </>
  );
}
