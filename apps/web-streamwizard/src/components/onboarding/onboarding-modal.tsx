"use client";

import { trackAction } from "@/lib/tracking/track-action";
import { useState, useEffect, useCallback, useMemo, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { useSessionStore } from "@/stores/session-store";
import { linkDiscord } from "@/actions/auth/link-discord";
import { completeOnboarding, saveOnboardingProgress } from "@/actions/user/settings";
import { SyncBroadcasterClips } from "@/actions/clips/sync";
import { getOnboardingOverlayOptions } from "@/actions/overlays/onboarding";
import { createOverlayFromTemplate } from "@/actions/overlays/templates";
import { ONBOARDING_STEP_IDS, orderStarterTemplates } from "@/lib/onboarding/setup-steps";
import { useOverlayObsCheck } from "@/hooks/onboarding/use-overlay-obs-check";
import { SyncNowStep, type SyncState } from "./steps/sync-now-step";
import { EXISTING_OVERLAY_CHOICE, PickOverlayStep } from "./steps/pick-overlay-step";
import { AddToObsStep } from "./steps/add-to-obs-step";
import { DiscordLinkStep } from "./steps/discord-link-step";
import { DiscordJoinStep } from "./steps/discord-join-step";
import { OnboardingFooter } from "./onboarding-footer";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@repo/ui";

interface OnboardingValues {
  memes_enabled: boolean;
  sync_clips_on_end: boolean;
  show_stream_stats: boolean;
}

type StarterTemplateOption = { slug: string; name: string; description: string | null; render_mode: string };
type OnboardingOverlay = { id: string; slug: string; width: number; height: number; name: string };

// The first visit ends with something running on stream (clips, an overlay,
// OBS), then brings the streamer into the Discord: link the account, join
// the server.
const STEP_IDS = ONBOARDING_STEP_IDS;
const DISCORD_LINK_STEP_INDEX = STEP_IDS.indexOf("discord-link");
const DISCORD_JOIN_STEP_INDEX = STEP_IDS.indexOf("discord-join");

// Rendered only while the modal is actually shown, so mounting IS the event.
function OnboardingStartedTracker() {
  useEffect(() => {
    trackAction("onboarding_started", {});
  }, []);
  return null;
}

interface OnboardingProps {
  clipCount: number;
  discordStatus: "verified" | "not_member" | "not_linked";
  // Server-fetched truth. The client store's onboarding_completed defaults to
  // false and only hydrates in a later effect, so on its own it would mount
  // the wizard, for a moment, for every user already past onboarding.
  initialOnboardingCompleted: boolean;
}

// Decides whether the wizard exists at all. Everything the wizard does,
// including its window-wide Enter key listener, lives in OnboardingWizard, so
// it only runs while the wizard is on screen.
export function OnboardingModal(props: OnboardingProps) {
  const { preferences } = useSessionStore();

  if (props.initialOnboardingCompleted || preferences.onboarding_completed) return null;

  return <OnboardingWizard clipCount={props.clipCount} discordStatus={props.discordStatus} />;
}

function OnboardingWizard({ clipCount, discordStatus }: Omit<OnboardingProps, "initialOnboardingCompleted">) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { preferences, setPreferences } = useSessionStore();
  // Linking Discord leaves for Discord's consent screen and comes back here
  // with a marker, so the wizard picks up at the join step.
  const [step, setStep] = useState(() => {
    const marker = searchParams.get("onboarding");
    if (marker === "discord-join-step") return DISCORD_JOIN_STEP_INDEX;
    if (marker === "discord-link-step") return DISCORD_LINK_STEP_INDEX;
    return 0;
  });
  // Captured before the effect below strips the marker, so the OAuth resume
  // doesn't count as a fresh onboarding start.
  const [resumedMidFlow] = useState(() => !!searchParams.get("onboarding"));
  useEffect(() => {
    if (resumedMidFlow) router.replace("/dashboard");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [saving, setSaving] = useState(false);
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
  const stepId = STEP_IDS[step]!;

  const handleNext = useCallback(() => {
    trackAction("onboarding_step_completed", { step_id: stepId, step_index: step, total_steps: STEP_IDS.length });
    setStep((s) => s + 1);
  }, [step, stepId]);

  // Step 1: the clips. Grabbing moves on only once the sync started, so an
  // error stays on screen with a way to retry or skip.
  const [syncState, setSyncState] = useState<SyncState>("idle");
  const [syncError, setSyncError] = useState<string | null>(null);
  const isSyncing = syncState === "syncing";
  const hasSynced = syncState === "done" || syncState === "skipped";
  const hasClips = clipCount > 0 || hasSynced;

  const handleSync = useCallback(async () => {
    setSyncState("syncing");
    setSyncError(null);
    const response = await SyncBroadcasterClips();
    // "Skipped" is the API saying a sync ran less than an hour ago: the clips
    // are already in, which is what was asked for.
    if (response.success || response.skipped) {
      setSyncState(response.success ? "done" : "skipped");
      handleNext();
      return;
    }
    setSyncError(response.message || "Something broke. Try again?");
    setSyncState("error");
  }, [handleNext]);

  // Step 2: the overlay. Templates load once, in the background of step 1.
  const [existing, setExisting] = useState<OnboardingOverlay | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [overlay, setOverlay] = useState<OnboardingOverlay | null>(null);
  // Which choice `overlay` came from, so Back then Next doesn't build a second copy.
  const [overlayChoice, setOverlayChoice] = useState<string | null>(null);
  const [rawTemplates, setRawTemplates] = useState<StarterTemplateOption[] | null>(null);

  useEffect(() => {
    void getOnboardingOverlayOptions().then(({ data, error }) => {
      if (!data) return setOptionsError(error ?? "Couldn't load the templates. Try again?");
      setRawTemplates(data.templates);
      setExisting(data.existing);
    });
  }, []);

  // Ordered by the clips answer: the clip player leads when there are clips
  // for it to play.
  const templates = useMemo(
    () => (rawTemplates ? orderStarterTemplates(rawTemplates, hasClips) : null),
    [rawTemplates, hasClips],
  );
  const defaultChoice = existing ? EXISTING_OVERLAY_CHOICE : (templates?.[0]?.slug ?? null);
  const selected = choice ?? defaultChoice;

  const handlePick = useCallback(async () => {
    if (!selected) return;
    if (overlay && overlayChoice === selected) return handleNext();
    if (selected === EXISTING_OVERLAY_CHOICE && existing) {
      setOverlay(existing);
      setOverlayChoice(selected);
      return handleNext();
    }
    const template = templates?.find((t) => t.slug === selected);
    if (!template) return;
    setCreating(true);
    setOptionsError(null);
    const { data, error } = await createOverlayFromTemplate({
      name: template.name,
      templateId: template.slug,
      render_mode: "obs",
    });
    setCreating(false);
    if (!data) return setOptionsError(error ?? "Couldn't make that overlay. Try again?");
    setOverlay({ id: data.id, slug: data.slug, width: data.width, height: data.height, name: data.name });
    setOverlayChoice(selected);
    handleNext();
  }, [selected, overlay, overlayChoice, existing, templates, handleNext]);

  // Skipping the overlay skips OBS too (there is nothing to add) and goes on
  // to Discord. The dashboard checklist picks the overlay up later.
  const handleSkipOverlay = useCallback(() => {
    trackAction("onboarding_step_completed", { step_id: stepId, step_index: step, total_steps: STEP_IDS.length });
    setStep(DISCORD_LINK_STEP_INDEX);
  }, [step, stepId]);

  // Back past the OBS step when there is no overlay to show there: after a
  // skip, or after the Discord round trip wiped it from memory.
  const handleBack = useCallback(() => {
    setStep((s) => (STEP_IDS[s - 1] === "add-to-obs" && !overlay ? s - 2 : s - 1));
  }, [overlay]);

  // Step 3: OBS. Watched only while that step is on screen.
  const obsState = useOverlayObsCheck(stepId === "add-to-obs" && overlay ? overlay.id : null);

  const handleFinish = useCallback(
    async (destination: string) => {
      setSaving(true);
      const ok = await completeOnboarding(values);
      setSaving(false);
      if (!ok) return;
      setPreferences({ ...preferences, ...values, onboarding_completed: true });
      router.push(destination);
    },
    [values, preferences, setPreferences, router],
  );

  // Steps 4 and 5: Discord. Linking reloads the page through Discord's
  // consent screen; joining opens the invite in a new tab.
  const linked = discordStatus !== "not_linked";
  const joined = discordStatus === "verified";
  const [linking, startLinking] = useTransition();
  const [inviteOpened, setInviteOpened] = useState(false);

  const handleLink = useCallback(() => {
    startLinking(async () => {
      // What the wizard knows lives in client state and would be gone.
      await saveOnboardingProgress(values);
      await linkDiscord("/dashboard?onboarding=discord-join-step");
    });
  }, [values]);

  const busy = isSyncing || creating || saving || linking;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Enter" || busy) return;
      // Enter is the step's main button, with two exceptions. On the OBS step
      // it only moves on once OBS has the overlay, so a stray Enter doesn't
      // skip the step that matters. And it never sends anyone to another site
      // (Discord's consent screen, the server invite).
      if (stepId === "sync-now") {
        if (hasSynced) handleNext();
        else void handleSync();
      } else if (stepId === "pick-overlay") {
        void handlePick();
      } else if (stepId === "add-to-obs") {
        if (obsState === "loaded") handleNext();
      } else if (stepId === "discord-link") {
        if (linked) handleNext();
      } else if (joined || inviteOpened) {
        void handleFinish("/dashboard");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stepId, busy, hasSynced, handleNext, handleSync, handlePick, obsState, linked, joined, inviteOpened, handleFinish]);

  function renderStep() {
    switch (stepId) {
      case "sync-now":
        return <SyncNowStep clipCount={clipCount} state={syncState} errorMessage={syncError} />;
      case "pick-overlay":
        return (
          <PickOverlayStep
            templates={templates}
            existingName={existing?.name ?? null}
            hasClips={hasClips}
            selected={selected}
            onSelect={setChoice}
            errorMessage={optionsError}
          />
        );
      case "add-to-obs":
        // Back from the Discord resume there is no overlay in memory; the
        // dashboard checklist has the link.
        return overlay ? <AddToObsStep overlay={overlay} obsState={obsState} /> : null;
      case "discord-link":
        return <DiscordLinkStep linked={linked} />;
      case "discord-join":
        return <DiscordJoinStep status={joined ? "verified" : "not_member"} inviteOpened={inviteOpened} />;
    }
  }

  return (
    <Dialog open>
      {!resumedMidFlow && <OnboardingStartedTracker />}
      <DialogContent className="sm:max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="sr-only">Get set up</DialogTitle>
        </DialogHeader>

        <div className="min-h-[180px] py-2 overflow-hidden">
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
            first thing on the list, and they did it to get here. A bar that
            opens at "1 of 4 done" gets finished more often than one that
            opens at "0 of 3", for the same three steps left. */}
        <div className="flex flex-col gap-1.5 py-1">
          <div className="flex gap-1.5">
            <div className="h-1 flex-1 rounded-full bg-primary" />
            {STEP_IDS.map((id, i) => (
              <div
                key={id}
                className={`h-1 flex-1 rounded-full transition-colors duration-300 ${
                  i < step || (i === step && id === "add-to-obs" && obsState === "loaded")
                    ? "bg-primary"
                    : i === step
                      ? "bg-primary/40"
                      : "bg-muted"
                }`}
              />
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {step === 0 ? "Twitch connected. " : ""}
            {step + 1 + (stepId === "add-to-obs" && obsState === "loaded" ? 1 : 0)} of {STEP_IDS.length + 1} done.
          </p>
        </div>

        <OnboardingFooter
          stepId={stepId}
          busy={busy}
          canGoBack={step > 0}
          onBack={handleBack}
          sync={{ state: syncState, hasClips: clipCount > 0, onSync: handleSync, onSkip: handleNext, onNext: handleNext }}
          pick={{ canPick: !!selected, creating, onPick: handlePick, onSkip: handleSkipOverlay }}
          obs={{ loaded: obsState === "loaded", saving, onNext: handleNext }}
          discord={{ linked, joined, inviteOpened, linking, onLink: handleLink, onInviteOpened: () => setInviteOpened(true) }}
          onFinish={handleFinish}
        />
      </DialogContent>
    </Dialog>
  );
}
