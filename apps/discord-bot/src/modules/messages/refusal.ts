import type { BotRefusal } from "@repo/discord-bot-client/contract";
import { BotRefusalError } from "@/http/server-route";

/** Why a message or a panel wasn't posted or taken away. `error` is for whoever pressed the button. */
export type Refused = { ok: false } & BotRefusal;

export const refuse = (code: BotRefusal["code"], error: string): Refused => ({ ok: false, code, error });

/** For a route: the answer, or the refusal thrown the way serverRoute() wants it. */
export function answerOrRefuse<T extends { ok: true }>(result: T | Refused): T {
  if (!result.ok) throw new BotRefusalError(result.code, result.error);
  return result;
}
