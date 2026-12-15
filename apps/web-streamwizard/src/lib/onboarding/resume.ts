import { z } from "zod";

/**
 * Where the onboarding wizard got to, kept in this browser so a reload, a
 * closed tab or the Discord sign-in round trip picks up at the same step with
 * the same overlay. Cleared when onboarding finishes.
 */
const resumeSchema = z.object({
  step: z.number().int().min(0),
  synced: z.boolean(),
  /** The overlay seen loading in OBS, so the tick survives leaving the step. */
  obsLoadedFor: z.string().uuid().nullable(),
  overlay: z
    .object({
      id: z.string().uuid(),
      slug: z.string().min(1),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      name: z.string(),
    })
    .nullable(),
  overlayChoice: z.string().nullable(),
});

export type OnboardingResume = z.infer<typeof resumeSchema>;

const storageKey = (userId: string) => `sw:onboarding:${userId}`;

export function readOnboardingResume(userId: string): OnboardingResume | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return null;
    const parsed = resumeSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeOnboardingResume(userId: string, value: OnboardingResume): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(value));
  } catch {
    // Storage full or blocked: the wizard still works, it just starts over on a reload.
  }
}

export function clearOnboardingResume(userId: string): void {
  try {
    window.localStorage.removeItem(storageKey(userId));
  } catch {
    // Nothing to clear.
  }
}
