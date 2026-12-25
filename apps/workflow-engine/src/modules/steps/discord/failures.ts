import { DiscordErrorCode, DiscordForbiddenError, DiscordNotFoundError, DiscordRateLimitError, DiscordRefusedError, DiscordUnavailableError, DiscordUnknownGuildError } from "@repo/discord-api";
import type { ActionDef } from "@repo/workflows/catalog/types";
import type { z } from "zod";
import { MaybeDoneError, maybeDone } from "../twitch/errors";
import { type BoundHandler, defineHandler, StepError, type StepInput, type StepResult } from "../types";
import type { DiscordServices } from "./services";

/** How a step says that Discord didn't do it. */
type FailureWords = {
  /** What it was doing, inside a sentence: "posting the message". */
  what: string;
  /** What the bot needs in Discord for it, as Discord's settings name it: "Send Messages in that channel". */
  needs: string;
  /** What to look at when Discord refuses it, as a sentence. */
  check?: string;
  /** What Discord's own refusals mean for this step, by its code. */
  refusals?: Readonly<Record<number, string>>;
};

/**
 * Turns a failed call to Discord into what the step says. A rate limit waits.
 * No usable answer is tried again, so a call that may not be repeated has to
 * go through once.ts. What Discord refuses stays refused, so that ends the
 * step with what to change. Anything that isn't Discord's is thrown on.
 */
function discordFailure(error: unknown, { what, needs, check, refusals }: FailureWords): StepResult {
  if (error instanceof MaybeDoneError) return maybeDone("Discord");
  if (error instanceof DiscordRateLimitError) {
    return { retryAt: new Date(Date.now() + Math.max(1, error.retryAfterSeconds) * 1000), reason: "Discord asked us to wait." };
  }
  // Said this way because it may have worked all the same.
  if (error instanceof DiscordUnavailableError) throw new StepError(`Discord didn't answer, so ${what} may not have worked.`, true, { cause: error });
  if (error instanceof DiscordForbiddenError && error.code === DiscordErrorCode.MissingAccess) {
    throw new StepError("The StreamWizard bot can't get there. Check that it's still in your Discord server and can see the channel.", false, { cause: error });
  }
  if (error instanceof DiscordForbiddenError) {
    throw new StepError(`Discord didn't allow ${what}. The StreamWizard bot needs ${needs}.`, false, { cause: error });
  }
  if (error instanceof DiscordUnknownGuildError) {
    throw new StepError("The StreamWizard bot isn't in that Discord server any more. Add it again on your Discord page.", false, { cause: error });
  }
  if (error instanceof DiscordNotFoundError) throw new StepError(`Discord doesn't know it any more, so ${what} didn't work.`, false, { cause: error });
  if (error instanceof DiscordRefusedError) throw new StepError(refusals?.[error.code] ?? [`Discord refused ${what}.`, check].filter(Boolean).join(" "), false, { cause: error });
  throw error;
}

/** A handler for a step that uses our bot in the streamer's Discord server. A failed call to Discord may just be thrown. */
export function defineDiscordHandler<C extends z.ZodType>(
  def: ActionDef<C>,
  words: FailureWords,
  run: (input: StepInput<z.infer<C>> & { discord: DiscordServices }) => Promise<StepResult>,
): BoundHandler {
  return defineHandler(def, async (input) => {
    const { discord } = input.services;
    if (!discord) throw new StepError("Steps in your Discord server are off here: StreamWizard's Discord bot isn't set up.", false);
    try {
      return await run({ ...input, discord });
    } catch (error) {
      return discordFailure(error, words);
    }
  });
}
