/**
 * What a new streamer does first, shared by the onboarding wizard and the
 * "Get set up" checklist on the dashboard. The goal of the first visit is one
 * overlay running in OBS, then a seat in the Discord.
 */

/** The onboarding wizard's steps, in order. Signing in with Twitch comes before them. */
export const ONBOARDING_STEP_IDS = ["sync-now", "pick-overlay", "add-to-obs", "discord"] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number];

export interface StarterTemplate {
  slug: string;
  name: string;
  description: string | null;
}

/** The clip player: filled with the streamer's own clips, so only offered when there are some. */
export const CLIPS_TEMPLATE_SLUG = "clips-showcase";

// Starters that show something the moment OBS loads them, with no setup and no paid plan.
const ALWAYS_STARTERS = ["starting-soon", "just-chatting"];

/**
 * The templates offered during onboarding. With clips, the clip player leads.
 * Without them it comes last, shown but locked (see isStarterLocked), so the
 * streamer knows it exists. Templates that load empty (blank, an alert box
 * with no alert yet) or need a paid product are never offered here; the full
 * catalog is one click away on the Overlays page.
 */
export function pickStarterTemplates<T extends StarterTemplate & { render_mode: string }>(
  templates: T[],
  clipCount: number,
): T[] {
  const slugs = clipCount > 0 ? [CLIPS_TEMPLATE_SLUG, ...ALWAYS_STARTERS] : [...ALWAYS_STARTERS, CLIPS_TEMPLATE_SLUG];
  const bySlug = new Map(templates.filter((t) => t.render_mode === "obs").map((t) => [t.slug, t]));
  return slugs.flatMap((slug) => bySlug.get(slug) ?? []);
}

/** A starter that can't be picked yet: the clip player before there are clips to play. */
export function isStarterLocked(slug: string, clipCount: number): boolean {
  return slug === CLIPS_TEMPLATE_SLUG && clipCount === 0;
}

interface OnboardingOutcome {
  clipsSynced: boolean;
  hasOverlay: boolean;
  overlayInObs: boolean;
  discordJoined: boolean;
}

/** The wizard steps that are really done. A skipped step stays open on the progress bar. */
export function completedOnboardingSteps(outcome: OnboardingOutcome): Set<OnboardingStepId> {
  const done = new Set<OnboardingStepId>();
  if (outcome.clipsSynced) done.add("sync-now");
  if (outcome.hasOverlay) done.add("pick-overlay");
  if (outcome.overlayInObs) done.add("add-to-obs");
  if (outcome.discordJoined) done.add("discord");
  return done;
}

export type SetupStepId = "sync-clips" | "create-overlay" | "add-to-obs" | "join-discord" | "go-live";

export interface SetupStep {
  id: SetupStepId;
  label: string;
  description: string;
  done: boolean;
  /** Where to go to do it. None for going live: that happens on Twitch. */
  href?: string;
  /** Opens in a new tab: the link leaves StreamWizard. */
  external?: boolean;
  cta?: string;
}

export interface SetupProgress {
  /** A clip sync has run at least once, whatever it found. */
  clipsSynced: boolean;
  overlayCount: number;
  overlayInObs: boolean;
  /** Joining only shows once the account is linked: membership is read through the linked Discord id. */
  discordLinked: boolean;
  discordJoined: boolean;
  hasStreamed: boolean;
}

export function buildSetupSteps(progress: SetupProgress, discordInvite: string): SetupStep[] {
  return [
    {
      id: "sync-clips",
      label: "Pull in your clips",
      description: "Every Twitch clip of yours, in one place you can sort and search.",
      done: progress.clipsSynced,
      href: "/dashboard/clips",
      cta: "Get my clips",
    },
    {
      id: "create-overlay",
      label: "Make an overlay",
      description: "Start from a template. It works the moment it's in OBS.",
      done: progress.overlayCount > 0,
      href: "/dashboard/overlays",
      cta: "Make one",
    },
    {
      id: "add-to-obs",
      label: "Add it to OBS",
      description: "Copy its link from the Overlays page into a Browser source. This ticks off once OBS loads it.",
      done: progress.overlayInObs,
      href: "/dashboard/overlays",
      cta: "Get the link",
    },
    progress.discordLinked
      ? {
          id: "join-discord",
          label: "Join the Discord",
          description: "Get help from people who stream, see what's coming and tell us what to build next.",
          done: progress.discordJoined,
          href: discordInvite,
          external: true,
          cta: "Join",
        }
      : {
          id: "join-discord",
          label: "Join the Discord",
          description: "Link your Discord to join, get the Verified Member role and have your go-live posted there.",
          done: false,
          href: "/dashboard/settings/integrations",
          cta: "Link Discord",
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
