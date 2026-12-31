import type { VariableDefinition } from "@repo/discord-message";
import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";

/** What the form of a link needs to know about the rest of the server. */
export interface LinkSetup {
  /** Links with a role or a text that still work, next to what the plan allows. */
  usage: LimitUsage;
  /** What can stand in a welcome text. */
  variables: VariableDefinition[];
  /** What everybody else reads in the join message. */
  normalText: string;
  /** Why nobody sees a welcome text now, or null. */
  textNote: string | null;
}

export const linksFull = (allowed: number): string =>
  `${allowed} of your links have a role or a welcome text, and your plan allows no more. Take them off another link first.`;
