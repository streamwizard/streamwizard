import "server-only";

import type { z } from "zod";
import { readDiscordLimitError } from "@repo/supabase/queries/discord/servers/limits";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { type AuthContext, tryAuthContext } from "@/lib/auth";
import { SERVER_STOPS } from "@/lib/discord/stops";
import { SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { checkDiscordServer } from "./access";
import type { ActiveServer } from "./page";

export type DiscordActionResult<Done extends object = Record<never, never>> = ({ success: true } & Done) | { success: false; error: string };

export const NOT_YOURS = "That server isn't on your account. Reload the page to see the ones that are.";

interface ServerAction<Input extends { guildId: string }> {
  /** What the action takes. A message in it is shown to the user. */
  schema: z.ZodType<Input>;
  /** What an error is reported under: "discord.<what>". */
  tag: string;
  /** What to say when something breaks: what didn't happen, and what to do. */
  failed: string;
}

/**
 * The body of every server action about one Discord server: signed in, valid
 * input, their server, and it may start things. Only then does `run` get the
 * server, and what it returns goes into the answer. An ActionError from `run` is
 * shown as it is, a full plan limit gets a sentence of its own, and anything
 * else is reported and answered with `failed`.
 */
export async function discordServerAction<Input extends { guildId: string }, Done extends object>(
  input: unknown,
  { schema, tag, failed }: ServerAction<Input>,
  run: (
    server: ActiveServer,
    input: Input,
    auth: AuthContext,
  ) => Promise<Done>,
): Promise<DiscordActionResult<Done>> {
  const auth = await tryAuthContext();
  if (!auth) return { success: false, error: SIGNED_OUT };
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { success: false, error: zodErrorMessage(parsed.error, failed) };

  try {
    const access = await checkDiscordServer(auth.user.id, parsed.data.guildId);
    if (access.status === "not_found") throw new ActionError(NOT_YOURS);
    if (access.status === "stopped") throw new ActionError(SERVER_STOPS[access.why].text);
    return { success: true, ...(await run(access, parsed.data, auth)) };
  } catch (error) {
    const limit = readDiscordLimitError(error);
    const shown = limit ? new ActionError(`Your plan allows ${limit.allowed} of these, and you're using all of them.`) : error;
    return { success: false, error: toActionError(shown, tag, failed, { guildId: parsed.data.guildId }) };
  }
}
