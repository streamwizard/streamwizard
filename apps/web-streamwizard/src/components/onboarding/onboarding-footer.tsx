"use client";

import { AlertCircle, RefreshCcw } from "lucide-react";
import { Button, DialogFooter, LoadingSpinner } from "@repo/ui";
import type { OnboardingStepId } from "@/lib/onboarding/setup-steps";
import type { SyncState } from "./steps/sync-now-step";

type OnboardingFooterProps = {
  stepId: OnboardingStepId;
  busy: boolean;
  canGoBack: boolean;
  onBack: () => void;
  sync: { state: SyncState; onRetry: () => void; onNext: () => void };
  pick: { canPick: boolean; creating: boolean; onPick: () => void; onSkip: () => void };
  obs: { loaded: boolean; onNext: () => void };
  discord: { done: boolean };
  finish: { saving: boolean; error: string | null; onFinish: () => void };
};

// Same shape on every step: Back on the left, then a way out and the one
// thing this step is for. The main button takes focus when its step opens,
// so Enter presses it; nothing listens for Enter anywhere else.
export function OnboardingFooter({ stepId, busy, canGoBack, onBack, sync, pick, obs, discord, finish }: OnboardingFooterProps) {
  return (
    <div className="flex flex-col gap-2">
      {finish.error && (
        <p className="flex items-center gap-2 text-sm text-destructive" role="alert">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {finish.error}
        </p>
      )}
      <DialogFooter className="flex justify-between sm:justify-between">
        {canGoBack ? (
          <Button variant="ghost" onClick={onBack} disabled={busy}>
            Back
          </Button>
        ) : (
          <span />
        )}
        {/* Keyed by step, so each step's buttons mount fresh and autoFocus applies. */}
        <div key={stepId} className="flex flex-col-reverse gap-2 sm:flex-row">
          {stepId === "sync-now" && <SyncButtons busy={busy} {...sync} />}

          {stepId === "pick-overlay" && (
            <>
              <Button variant="ghost" onClick={pick.onSkip} disabled={busy}>
                Skip for now
              </Button>
              <Button onClick={pick.onPick} disabled={busy || !pick.canPick} autoFocus>
                {pick.creating ? <Busy label="Building it..." /> : "Use this one"}
              </Button>
            </>
          )}

          {stepId === "add-to-obs" &&
            (obs.loaded ? (
              <Button onClick={obs.onNext} autoFocus>
                Next
              </Button>
            ) : (
              <Button variant="ghost" onClick={obs.onNext} disabled={busy}>
                Skip for now
              </Button>
            ))}

          {stepId === "discord" &&
            (discord.done ? (
              <Button onClick={finish.onFinish} disabled={busy} autoFocus>
                {finish.saving ? <Busy label="Saving..." /> : "Take me to my dashboard"}
              </Button>
            ) : (
              <Button variant="ghost" onClick={finish.onFinish} disabled={busy}>
                {finish.saving ? <Busy label="Saving..." /> : "Skip for now"}
              </Button>
            ))}
        </div>
      </DialogFooter>
    </div>
  );
}

// The sync starts by itself, so this is a spinner while it starts, then Next.
// Only a failed sync offers a choice: try again, or skip it.
function SyncButtons({ busy, state, onRetry, onNext }: OnboardingFooterProps["sync"] & { busy: boolean }) {
  if (state === "done" || state === "skipped") {
    return (
      <Button onClick={onNext} autoFocus>
        Next
      </Button>
    );
  }
  if (state === "error") {
    return (
      <>
        <Button variant="ghost" onClick={onNext} disabled={busy}>
          Skip for now
        </Button>
        <Button onClick={onRetry} disabled={busy} autoFocus>
          <RefreshCcw className="mr-2 h-4 w-4" />
          Try again
        </Button>
      </>
    );
  }
  return (
    <Button disabled>
      <Busy label="Pulling in your clips..." />
    </Button>
  );
}

function Busy({ label }: { label: string }) {
  return (
    <>
      <span className="mr-2 h-4 w-4 shrink-0">
        <LoadingSpinner />
      </span>
      {label}
    </>
  );
}
