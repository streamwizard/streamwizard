/**
 * What a new streamer does first, shared by the onboarding wizard and the
 * "Get set up" checklist on an empty dashboard. The goal of the first visit
 * is one overlay running in OBS, so both lead there.
 */

/** The onboarding wizard's steps, in order. Signing in with Twitch comes before them. */
export const ONBOARDING_STEP_IDS = ["sync-now", "pick-overlay", "add-to-obs", "discord-link", "discord-join"] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number];

export interface StarterTemplate {
  slug: string;
  name: string;
  description: string | null;
}

/** The clip player: the one starter that is filled with the streamer's own clips from the first second. */
export const CLIPS_TEMPLATE_SLUG = "clips-showcase";

// Never a starter: an empty canvas is not a first win.
const NOT_A_STARTER = new Set(["blank"]);
const MAX_STARTERS = 4;

/**
 * The templates offered during onboarding, best first: the clip player when
 * there are clips to play, otherwise catalog order with the clip player last,
 * since an empty one shows nothing.
 */
export function orderStarterTemplates<T extends StarterTemplate & { render_mode: string }>(
  templates: T[],
  hasClips: boolean,
): T[] {
  const starters = templates.filter((t) => t.render_mode === "obs" && !NOT_A_STARTER.has(t.slug));
  const clips = starters.filter((t) => t.slug === CLIPS_TEMPLATE_SLUG);
  const rest = starters.filter((t) => t.slug !== CLIPS_TEMPLATE_SLUG);
  return (hasClips ? [...clips, ...rest] : [...rest, ...clips]).slice(0, MAX_STARTERS);
}

export type SetupStepId = "sync-clips" | "create-overlay" | "add-to-obs" | "go-live";

export interface SetupStep {
  id: SetupStepId;
  label: string;
  description: string;
  done: boolean;
  /** Where to go to do it. None for going live: that happens on Twitch. */
  href?: string;
  cta?: string;
}

export interface SetupProgress {
  clipCount: number;
  overlayCount: number;
  overlayInObs: boolean;
  hasStreamed: boolean;
}

export function buildSetupSteps(progress: SetupProgress): SetupStep[] {
  return [
    {
      id: "sync-clips",
      label: "Pull in your clips",
      description: "Every Twitch clip of yours, in one place you can sort and search.",
      done: progress.clipCount > 0,
      href: "/dashboard/clips",
      cta: "Get my clips",
    },
    {
      id: "create-overlay",
      label: "Make an overlay",
      description: "Pick a template. The clip player fills itself with your clips.",
      done: progress.overlayCount > 0,
      href: "/dashboard/overlays",
      cta: "Pick a template",
    },
    {
      id: "add-to-obs",
      label: "Add it to OBS",
      description: "Paste its link into a Browser source. This ticks itself the moment OBS loads it.",
      // Loaded in OBS without an overlay can't happen, but a deleted overlay can
      // leave the order odd; the overlay step's own tick is what counts.
      done: progress.overlayInObs,
      href: "/dashboard/overlays",
      cta: "Get the link",
    },
    {
      id: "go-live",
      label: "Go live once",
      description: "Stream as usual. This page fills up with your viewers, clips and chat activity.",
      done: progress.hasStreamed,
    },
  ];
}

/** The first step not done yet, or null when everything is. */
export function nextSetupStep(steps: SetupStep[]): SetupStep | null {
  return steps.find((step) => !step.done) ?? null;
}
