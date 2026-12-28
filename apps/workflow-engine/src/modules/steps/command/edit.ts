import { commandEdit } from "@repo/workflows/catalog/command";
import { stepText } from "../twitch/text";
import { defineHandler } from "../types";

const TEXT_MAX = 500;

export const commandEditHandler = defineHandler(commandEdit, async ({ config, scope, ctx, services }) => {
  const outputs = await services.editCommands(ctx.userId, stepText(config.text, scope, false, TEXT_MAX, TEXT_MAX));
  return { ok: true, message: outputs.result, outputs };
});
