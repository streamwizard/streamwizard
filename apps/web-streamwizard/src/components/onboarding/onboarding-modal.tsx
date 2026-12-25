"use client";

import { getReplaySessionId } from "@repo/posthog";
import { trackAction } from "@/lib/tracking/track-action";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { useSessionStore } from "@/stores/session-store";
import { useSession } from "@/providers/session-provider";
import { linkDiscord } from "@/actions/auth/link-discord";
import { completeOnboarding, saveOnboardingProgress } from "@/actions/user/settings";
import { SyncBroadcasterClips } from "@/actions/clips/sync";
import { completedOnboardingSteps, ONBOARDING_STEP_IDS } from "@/lib/onboarding/setup-steps";
import { clearOnboardingResume, readOnboardingResume, writeOnboardingResume } from "@/lib/onboarding/resume";
import { useActionTransition } from "@/hooks/use-action-transition";
import { useOverlayObsCheck } from "@/hooks/onboarding/use-overlay-obs-check";
import { useOnboardingOverlay } from "@/hooks/onboarding/use-onboarding-overlay";
import { SyncNowStep, type SyncState } from "./steps/sync-now-step";
import { PickOverlayStep } from "./steps/pick-overlay-step";
import { AddToObsStep } from "./steps/add-to-obs-step";
import { DiscordStep } from "./steps/discord-step";
import { OnboardingFooter } from "./onboarding-footer";
import type { DiscordStatus } from "@/server/discord/discord-status";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@repo/ui";

interface OnboardingValues {
  memes_enabled: boolean;
  sync_clips_on_end: boolean;
  show_stream_stats: boolean;
}

// The first visit ends with something running on stream (clips, an overlay,
// OBS), then brings the streamer into the Discord: join the server and link
// the account, both on one step.
const STEP_IDS = ONBOARDING_STEP_IDS;
const DISCORD_STEP_INDEX = STEP_IDS.indexOf("discord");
const OAUTH_RESUME_MARKER = "discord-step";

// Rendered only while the modal is actually shown, so mounting IS the event.
function OnboardingStartedTracker() {
  useEffect(() => {
    trackAction("onboarding_started", {});
  }, []);
  return null;
}

interface OnboardingProps {
  clipCount: number;
  discordStatus: DiscordStatus;
  // Server-fetched truth. The client store's onboarding_completed defaults to
  // false and only hydrates in a later effect, so on its own it would mount
  // the wizard, for a moment, for every user already past onboarding.
  initialOnboardingCompleted: boolean;
}

// Decides whether the wizard exists at all. Everything the wizard does lives
// in OnboardingWizard, so it only runs while the wizard is on screen.
export function OnboardingModal(props: OnboardingProps) {
  const { preferences } = useSessionStore();
  const pathname = usePathname();

  if (props.initialOnboardingCompleted || preferences.onboarding_completed) return null;
  // Never over the account page: a deletion that stopped halfway is finished
  // there, and the wizard can't close without a Twitch link.
  if (pathname === "/dashboard/settings/account") return null;

  return <OnboardingWizard clipCount={props.clipCount} discordStatus={props.discordStatus} />;
}

function OnboardingWizard({ clipCount, discordStatus }: Omit<OnboardingProps, "initialOnboardingCompleted">) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const user = useSession();
  const { preferences, setPreferences } = useSessionStore();

  // Where this browser left off: a reload, a closed tab or the Discord
  // sign-in round trip picks up at the same step with the same overlay.
  const [resume] = useState(() => readOnboardingResume(user.id));
  const [fromOAuth] = useState(() => searchParams.get("onboarding") === OAUTH_RESUME_MARKER);
  const [step, setStep] = useState(() => {
    if (fromOAuth) return DISCORD_STEP_INDEX;
    return Math.min(resume?.step ?? 0, STEP_IDS.length - 1);
  });
  useEffect(() => {
    if (searchParams.get("onboarding")) router.replace("/dashboard");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const stepId = STEP_IDS[step]!;

  // Saved as they stand when onboarding finishes. Nothing in the wizard
  // changes them; they keep their defaults and live in Settings.
  const values = useMemo<OnboardingValues>(
    () => ({
      memes_enabled: preferences.memes_enabled,
      sync_clips_on_end: preferences.sync_clips_on_end,
      show_stream_stats: preferences.show_stream_stats,
    }),
    [preferences.memes_enabled, preferences.sync_clips_on_end, preferences.show_stream_stats],
  );

  // Step 1: the clips. The sync starts by itself as the wizard opens; it runs
  // in the background, so the streamer can move on as soon as it started.
  const autoSync = !resume?.synced && step === 0;
  const [syncState, setSyncState] = useState<SyncState>(() =>
    resume?.synced ? "done" : autoSync ? "syncing" : "idle",
  );
  const [syncError, setSyncError] = useState<string | null>(null);
  const hasSynced = syncState === "done" || syncState === "skipped";

  const runSync = useCallback(async () => {
    try {
      const response = await SyncBroadcasterClips();
      // "Skipped" is the API saying a sync ran less than an hour ago: the clips
      // are already in, which is what was asked for.
      if (response.success || response.skipped) {
        setSyncState(response.success ? "done" : "skipped");
        // The layout's clip count decides whether the clip player is offered.
        router.refresh();
        return;
      }
      setSyncError(response.message || "Something broke. Try again?");
    } catch {
      setSyncError("Something broke. Try again?");
    }
    setSyncState("error");
  }, [router]);

  const startedSync = useRef(false);
  useEffect(() => {
    if (!autoSync || startedSync.current) return;
    startedSync.current = true;
    void runSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const retrySync = useCallback(() => {
    setSyncState("syncing");
    setSyncError(null);
    void runSync();
  }, [runSync]);

  // Step 3's tick, kept by overlay id so it survives leaving the step and a reload.
  const [obsLoadedFor, setObsLoadedFor] = useState<string | null>(resume?.obsLoadedFor ?? null);

  const goTo = useCallback(
    (next: number, completed: boolean) => {
      if (completed) {
        trackAction("onboarding_step_completed", { step_id: stepId, step_index: step, total_steps: STEP_IDS.length });
      }
      setStep(next);
    },
    [step, stepId],
  );
  const handleNext = useCallback(() => goTo(step + 1, true), [goTo, step]);

  // Step 2: the overlay.
  const overlayStep = useOnboardingOverlay({
    clipCount,
    initialOverlay: resume?.overlay ?? null,
    initialOverlayChoice: resume?.overlayChoice ?? null,
    onPicked: handleNext,
  });
  const { overlay } = overlayStep;

  // Step 3: OBS. Watched only while that step is on screen and not ticked yet.
  const obsTicked = !!overlay && obsLoadedFor === overlay.id;
  const obsCheck = useOverlayObsCheck(stepId === "add-to-obs" && overlay && !obsTicked ? overlay.id : null);
  const obsLoaded = obsTicked || (stepId === "add-to-obs" && obsCheck.state === "loaded");

  const leaveObsStep = useCallback(
    (next: number, completed: boolean) => {
      if (obsLoaded && overlay) setObsLoadedFor(overlay.id);
      goTo(next, completed);
    },
    [obsLoaded, overlay, goTo],
  );

  // Skipping the overlay skips OBS too (there is nothing to add) and goes on
  // to Discord. The dashboard checklist picks the overlay up later.
  const handleSkipOverlay = useCallback(() => goTo(DISCORD_STEP_INDEX, false), [goTo]);

  // Back past the OBS step when there is no overlay to show there.
  const handleBack = useCallback(() => {
    const target = STEP_IDS[step - 1] === "add-to-obs" && !overlay ? step - 2 : step - 1;
    if (stepId === "add-to-obs") leaveObsStep(target, false);
    else setStep(target);
  }, [step, stepId, overlay, leaveObsStep]);

  useEffect(() => {
    writeOnboardingResume(user.id, {
      step,
      synced: hasSynced,
      obsLoadedFor: obsLoaded && overlay ? overlay.id : obsLoadedFor,
      overlay,
      overlayChoice: overlayStep.overlayChoice,
    });
  }, [user.id, step, hasSynced, obsLoaded, obsLoadedFor, overlay, overlayStep.overlayChoice]);

  // Step 4: Discord. Linking reloads the page through Discord's consent
  // screen; joining opens the invite in a new tab.
  const linked = discordStatus !== "not_linked";
  const joined = discordStatus === "verified";
  const [linking, startLinking] = useActionTransition();
  const [inviteOpened, setInviteOpened] = useState(false);

  const handleLink = useCallback(() => {
    startLinking(async () => {
      await saveOnboardingProgress(values);
      await linkDiscord(`/dashboard?onboarding=${OAUTH_RESUME_MARKER}`);
    });
  }, [values]);

  const [saving, setSaving] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const handleFinish = useCallback(async () => {
    setSaving(true);
    setFinishError(null);
    const ok = await completeOnboarding(values, getReplaySessionId()).catch(() => false);
    setSaving(false);
    if (!ok) return setFinishError("Couldn't save that. Try again?");
    clearOnboardingResume(user.id);
    setPreferences({ ...preferences, ...values, onboarding_completed: true });
    router.push("/dashboard");
  }, [values, preferences, setPreferences, router, user.id]);

  const busy = syncState === "syncing" || overlayStep.creating || saving || linking;

  const done = completedOnboardingSteps({
    clipsSynced: hasSynced,
    hasOverlay: !!overlay,
    overlayInObs: obsLoaded,
    discordJoined: joined,
  });

  function renderStep() {
    switch (stepId) {
      case "sync-now":
        return <SyncNowStep clipCount={clipCount} state={syncState} errorMessage={syncError} />;
      case "pick-overlay":
        return (
          <PickOverlayStep
            templates={overlayStep.templates}
            existingName={overlayStep.existingName}
            clipCount={clipCount}
            syncState={syncState}
            syncError={syncError}
            onSyncClips={retrySync}
            selected={overlayStep.selected}
            onSelect={overlayStep.select}
            loadError={overlayStep.loadError}
            createError={overlayStep.createError}
            onRetry={overlayStep.reload}
          />
        );
      case "add-to-obs":
        return overlay ? (
          <AddToObsStep overlay={overlay} obsState={obsLoaded ? "loaded" : obsCheck.state} onRetry={obsCheck.retry} />
        ) : null;
      case "discord":
        return (
          <DiscordStep
            linked={linked}
            joined={joined}
            inviteOpened={inviteOpened}
            linking={linking}
            busy={busy}
            onLink={handleLink}
            onInviteOpened={() => setInviteOpened(true)}
          />
        );
    }
  }

  return (
    // Closing (the X or Escape) ends onboarding like Skip does; the dashboard
    // checklist has whatever is left.
    <Dialog open onOpenChange={(open) => !open && !busy && void handleFinish()}>
      {!resume && !fromOAuth && <OnboardingStartedTracker />}
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        // Each step's main button takes focus itself (autoFocus).
        onOpenAutoFocus={(e) => e.preventDefault()}
        // A stray click on the page behind (coming back from OBS or Discord)
        // must not end onboarding; only the X and Escape close it.
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="sr-only">Get set up</DialogTitle>
          <DialogDescription className="sr-only">A few short steps to set up StreamWizard for your channel.</DialogDescription>
        </DialogHeader>

        <div className="min-h-[180px] overflow-hidden py-2">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={step}
              initial={{ opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -16 }}
              transition={{ duration: 0.18, ease: "easeInOut" }}
            >
              {renderStep()}
            </motion.div>
          </AnimatePresence>
        </div>

        {/* The first part is always filled: signing in with Twitch was the
            first thing on the list, and they did it to get here. A skipped
            step stays empty, so the bar shows what is really done. */}
        <div className="flex flex-col gap-1.5 py-1">
          <div className="flex gap-1.5">
            <div className="h-1 flex-1 rounded-full bg-primary" />
            {STEP_IDS.map((id, i) => (
              <div
                key={id}
                className={`h-1 flex-1 rounded-full transition-colors duration-300 ${
                  done.has(id) ? "bg-primary" : i === step ? "bg-primary/40" : "bg-muted"
                }`}
              />
            ))}
          </div>
          <p data-record="true" className="text-xs text-muted-foreground">
            {step === 0 ? "Twitch connected. " : ""}
            {done.size + 1} of {STEP_IDS.length + 1} done.
          </p>
        </div>

        <OnboardingFooter
          stepId={stepId}
          busy={busy}
          canGoBack={step > 0}
          onBack={handleBack}
          sync={{ state: syncState, onSync: retrySync, onNext: handleNext, onSkip: () => goTo(step + 1, false) }}
          pick={{
            canPick: !!overlayStep.selected,
            creating: overlayStep.creating,
            onPick: () => void overlayStep.pick(),
            onSkip: handleSkipOverlay,
          }}
          obs={{ loaded: obsLoaded, onNext: () => leaveObsStep(step + 1, obsLoaded) }}
          discord={{ done: joined || inviteOpened }}
          finish={{ saving, error: finishError, onFinish: () => void handleFinish() }}
        />
      </DialogContent>
    </Dialog>
  );
}
