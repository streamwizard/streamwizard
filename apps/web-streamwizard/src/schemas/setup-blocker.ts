import { z } from "zod";
import {
  SETUP_BLOCKER_ANSWERS,
  SETUP_BLOCKER_DETAILS_MAX,
  SETUP_BLOCKER_DETAILS_PROMPT,
} from "@/lib/onboarding/setup-blocker";

/**
 * The answer to the setup checklist's "what's kept you" card. Details are only
 * kept for the answers that ask for them; an empty box counts as none.
 */
export const setupBlockerAnswerSchema = z
  .object({
    answer: z.enum(SETUP_BLOCKER_ANSWERS),
    details: z.string().trim().max(SETUP_BLOCKER_DETAILS_MAX).optional(),
  })
  .transform(({ answer, details }) => ({
    answer,
    details: SETUP_BLOCKER_DETAILS_PROMPT[answer] && details ? details : null,
  }));
