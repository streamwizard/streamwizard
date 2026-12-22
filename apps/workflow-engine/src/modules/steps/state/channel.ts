import { stateChannelGet, stateChannelRemove, stateChannelUpdate, valueName } from "@repo/workflows/catalog/state";
import { amountOf, changedTo, nextValue, outputValue } from "@repo/workflows/definition/value-update";
import { defineHandler } from "../types";
import { shown, stateCall, valueOutputs, work } from "./values";

/**
 * Channel values (user_states). A "Try it" run reads for real but writes
 * nothing: it says what it would do and passes the would-be value on, so the
 * rest of the test still runs.
 */

export const channelUpdateHandler = defineHandler(stateChannelUpdate, async ({ config, scope, ctx, services }) => {
  const name = valueName(config.key);
  const { channel } = services.state;
  const settings = () => stateCall(() => channel.settings(ctx.userId, config.key));
  if (ctx.test) {
    const [current, rules] = await Promise.all([stateCall(() => channel.get(ctx.userId, config.key)), settings()]);
    const value = work(() => nextValue(config, scope, current, rules));
    return { ok: true, message: `Would change ${name} to ${shown(value)}`, outputs: { value } };
  }
  const write = async () => {
    if (config.action === "flip") return stateCall(() => channel.toggle(ctx.userId, config.key, ctx.idempotencyKey));
    if (config.action === "add" || config.action === "take") {
      const amount = work(() => amountOf(config, scope));
      return stateCall(() => channel.increment(ctx.userId, config.key, amount, ctx.idempotencyKey));
    }
    const { type } = await settings();
    const value = work(() => changedTo(config, scope, type));
    return stateCall(() => channel.set(ctx.userId, config.key, value, ctx.idempotencyKey));
  };
  const saved = await write();
  return { ok: true, message: `${name} is now ${shown(saved)}`, outputs: { value: outputValue(saved) } };
});

export const channelRemoveHandler = defineHandler(stateChannelRemove, async ({ config, ctx, services }) => {
  const name = valueName(config.key);
  if (ctx.test) return { ok: true, message: `Would remove ${name}` };
  await stateCall(() => services.state.channel.clear(ctx.userId, config.key, ctx.idempotencyKey));
  return { ok: true, message: `Removed ${name}` };
});

export const channelGetHandler = defineHandler(stateChannelGet, async ({ config, ctx, services }) => {
  const value = await stateCall(() => services.state.channel.get(ctx.userId, config.key));
  const exists = value !== null && value !== undefined;
  return { ok: true, message: `${valueName(config.key)} is ${shown(value)}`, outputs: valueOutputs(value, exists) };
});
