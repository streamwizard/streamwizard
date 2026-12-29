import { z } from "zod";
import { DiscordRefSchema, MEMBER_ROLES_MAX } from "./events/discord-types";

/** One value a step gives later steps: something plain, or the roles of a Discord member. */
export const StepOutputValueSchema = z.union([z.string().max(1000), z.number(), z.boolean(), z.null(), z.array(DiscordRefSchema).max(MEMBER_ROLES_MAX)]);
export type StepOutputValue = z.infer<typeof StepOutputValueSchema>;
