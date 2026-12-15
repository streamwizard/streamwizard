/**
 * The "Get set up" checklist on an empty dashboard: what turns a new account
 * into one that's used on stream, ending with an overlay running in OBS.
 */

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
      description: "Something for your stream: clips, alerts, a starting soon screen. You can change every bit of it.",
      done: progress.overlayCount > 0,
      href: "/dashboard/overlays",
      cta: "Make one",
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
