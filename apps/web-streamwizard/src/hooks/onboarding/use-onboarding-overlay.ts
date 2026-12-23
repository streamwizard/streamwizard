"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getOnboardingOverlayOptions } from "@/actions/overlays/onboarding";
import { createOverlayFromTemplate } from "@/actions/overlays/templates";
import { deleteOverlayScene } from "@/actions/overlays/scenes";
import { requestOrFail } from "@/lib/actions/guard-request";
import { isStarterLocked, pickStarterTemplates } from "@/lib/onboarding/setup-steps";
import type { OnboardingResume } from "@/lib/onboarding/resume";

/** The id of the "use the overlay you already have" choice. */
export const EXISTING_OVERLAY_CHOICE = "existing";

type OnboardingOverlay = NonNullable<OnboardingResume["overlay"]>;
type TemplateOption = { slug: string; name: string; description: string | null; render_mode: string };

interface Options {
  clipCount: number;
  initialOverlay: OnboardingOverlay | null;
  initialOverlayChoice: string | null;
  /** Called once the picked overlay exists, to move the wizard on. */
  onPicked: () => void;
}

/**
 * The wizard's overlay step: the starter templates, the overlay this user
 * already has, and building the one they pick. Picking something else after
 * Back deletes the overlay the wizard built a moment ago, so a streamer who
 * changes their mind doesn't end up with a stray copy.
 */
export function useOnboardingOverlay({ clipCount, initialOverlay, initialOverlayChoice, onPicked }: Options) {
  const [rawTemplates, setRawTemplates] = useState<TemplateOption[] | null>(null);
  const [existing, setExisting] = useState<OnboardingOverlay | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [overlay, setOverlay] = useState<OnboardingOverlay | null>(initialOverlay);
  // Which choice `overlay` came from, so Back then Next doesn't build a second copy.
  const [overlayChoice, setOverlayChoice] = useState<string | null>(initialOverlayChoice);

  useEffect(() => {
    let cancelled = false;
    void requestOrFail(
      () => getOnboardingOverlayOptions(),
      (message) => ({ data: null, error: message }),
      "Couldn't load the templates. Check your connection, then try again.",
    ).then(({ data, error }) => {
      if (cancelled) return;
      if (!data) return setLoadError(error ?? "Couldn't load the templates. Try again?");
      setRawTemplates(data.templates);
      setExisting(data.existing);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const reload = useCallback(() => {
    setLoadError(null);
    setAttempt((a) => a + 1);
  }, []);

  const templates = useMemo(
    () => (rawTemplates ? pickStarterTemplates(rawTemplates, clipCount) : null),
    [rawTemplates, clipCount],
  );
  // After Back, the choice already built stays selected, so Next doesn't build a copy.
  const firstOpen = templates?.find((t) => !isStarterLocked(t.slug, clipCount))?.slug ?? null;
  const defaultChoice = overlayChoice ?? (existing ? EXISTING_OVERLAY_CHOICE : firstOpen);
  const selected = choice ?? defaultChoice;

  const pick = useCallback(async () => {
    if (!selected || isStarterLocked(selected, clipCount)) return;
    if (overlay && overlayChoice === selected) return onPicked();

    // Built by the wizard a moment ago and now swapped for something else.
    const orphan = overlay && overlayChoice !== EXISTING_OVERLAY_CHOICE ? overlay : null;

    if (selected === EXISTING_OVERLAY_CHOICE && existing) {
      // After a reload the wizard's own overlay can come back as the existing one.
      if (orphan && orphan.id !== existing.id) void deleteOverlayScene(orphan.id);
      setOverlay(existing);
      setOverlayChoice(selected);
      return onPicked();
    }
    const template = templates?.find((t) => t.slug === selected);
    if (!template) return;
    setCreating(true);
    setCreateError(null);
    const { data, error } = await requestOrFail(
      () => createOverlayFromTemplate({ name: template.name, templateId: template.slug, render_mode: "obs" }),
      (message) => ({ data: null, error: message }),
      "We didn't get an answer. Check your connection, then try again. If that makes a second copy, delete it under Overlays.",
    );
    setCreating(false);
    if (!data) return setCreateError(error ?? "Couldn't make that overlay. Try again?");
    if (orphan) {
      void deleteOverlayScene(orphan.id);
      // After a reload the deleted overlay can also be the "existing" one; don't offer it again.
      if (existing?.id === orphan.id) setExisting(null);
    }
    setOverlay({ id: data.id, slug: data.slug, width: data.width, height: data.height, name: data.name });
    setOverlayChoice(selected);
    onPicked();
  }, [selected, clipCount, overlay, overlayChoice, existing, templates, onPicked]);

  return {
    templates,
    existingName: existing?.name ?? null,
    selected,
    select: setChoice,
    pick,
    creating,
    loadError,
    createError,
    reload,
    overlay,
    overlayChoice,
  };
}
