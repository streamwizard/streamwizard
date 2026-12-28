import type { EditResult } from "@repo/commands/edit";
import { commandAdd, commandEdit, commandRemove } from "@repo/workflows/catalog/command";
import { pathEdgeKind } from "@repo/workflows/definition/schema";
import type { TemplateScope } from "@repo/workflows/variables/resolve";
import { stepText } from "../twitch/text";
import { defineHandler } from "../types";

const TEXT_MAX = 500;
const typed = (template: string, scope: TemplateScope) => stepText(template, scope, false, TEXT_MAX, TEXT_MAX);
/** "There's no !rules" isn't a failed step: it has its own way out. */
const goOn = ({ outcome, name, message }: EditResult) => ({ ok: true as const, message, outputs: { name }, way: pathEdgeKind(outcome) });

export const commandAddHandler = defineHandler(commandAdd, async ({ config, scope, ctx, services }) =>
  goOn(await services.editCommands.add(ctx.userId, typed(config.name, scope), typed(config.answer, scope))),
);

export const commandEditHandler = defineHandler(commandEdit, async ({ config, scope, ctx, services }) =>
  goOn(await services.editCommands.edit(ctx.userId, typed(config.name, scope), typed(config.answer, scope))),
);

export const commandRemoveHandler = defineHandler(commandRemove, async ({ config, scope, ctx, services }) =>
  goOn(await services.editCommands.remove(ctx.userId, typed(config.name, scope))),
);
