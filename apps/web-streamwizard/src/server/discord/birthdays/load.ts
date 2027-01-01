import "server-only";

import { parseBuiltMessage } from "@repo/discord-message";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listBuiltMessages } from "@repo/supabase/queries/discord/built-messages";
import { countBirthdays } from "@repo/supabase/queries/discord/servers/birthdays";

const asksBirthday = (draft: unknown): boolean =>
  parseBuiltMessage(draft)?.elements.some((element) => element.type === "buttons" && element.buttons.some(({ kind }) => kind === "birthday")) ?? false;

export interface BirthdayRequest {
  /** How many members filled theirs in. Who they are is not on the dashboard. */
  count: number;
  /** The message with the button, when they made one. */
  messageId: string | null;
  /** How many messages they have, for the limit of their plan. */
  messages: number;
}

export async function loadBirthdayRequest(guildId: string): Promise<BirthdayRequest> {
  const [count, messages] = await Promise.all([countBirthdays(supabaseAdmin, guildId), listBuiltMessages(supabaseAdmin, guildId)]);
  return { count, messageId: messages.find(({ draft }) => asksBirthday(draft))?.id ?? null, messages: messages.length };
}
