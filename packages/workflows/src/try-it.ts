import { z } from "zod";
import type { OutputDef, TriggerDef } from "./catalog/types";
import { daysAgo, eventValues, MEMBER_DAYS } from "./events/member-values";
import { type NeutralEvent, NeutralEventSchema, splitChatCommand } from "./events/types";
import { readPath } from "./lib/path";

/**
 * "Try it" with the streamer's own test values: the trigger's visible
 * outputs (raider's name, viewer count, tier...) are the fields, filled in
 * from the sample, and the edited ones replace the sample's before the run.
 * Driven by the catalog's outputs, so a new trigger gets its fields for free.
 */

export type SampleValue = {
  key: string;
  label: string;
  type: OutputDef["type"];
  value: string | number | boolean;
  options?: OutputDef["options"];
};

const MAX_TEXT = 200;

/** What the streamer may change: the trigger's visible outputs that hold a plain value in this event. */
export function sampleValues(trigger: TriggerDef, event: NeutralEvent): SampleValue[] {
  const values = eventValues(event);
  return trigger.outputs.flatMap((output) => {
    if (output.hidden) return [];
    const value = readPath(values, output.key);
    const fits = typeof value === output.type;
    if (!fits) return [];
    const options = output.options ? { options: output.options } : {};
    return [{ key: output.key, label: output.label, type: output.type, value: value as string | number | boolean, ...options }];
  });
}

/** The edited values as they arrive from the browser: checked again against the trigger in `applySampleValues`. */
export const TryItValuesSchema = z
  .record(z.string().max(60), z.union([z.string().trim().max(MAX_TEXT), z.number().finite(), z.boolean()]))
  .refine((values) => Object.keys(values).length <= 20, "Too many test values.");
export type TryItValues = z.infer<typeof TryItValuesSchema>;

function setPath(data: Record<string, unknown>, key: string, value: unknown): void {
  const segments = key.split(".");
  let current: Record<string, unknown> = data;
  for (const segment of segments.slice(0, -1)) {
    const next = Object.hasOwn(current, segment) ? current[segment] : undefined;
    if (!next || typeof next !== "object") return;
    current = next as Record<string, unknown>;
  }
  const last = segments.at(-1);
  if (last && Object.hasOwn(current, last)) current[last] = value;
}

/**
 * The event with the streamer's test values in place. Only the trigger's
 * visible outputs can change, each with its own type; a changed name changes
 * the matching username too (they only differ in case). The result must still
 * be a valid event, so a tier of "4" is refused.
 */
export function applySampleValues(
  trigger: TriggerDef,
  event: NeutralEvent,
  values: TryItValues,
  now: Date = new Date(),
): { ok: true; event: NeutralEvent } | { ok: false; message: string } {
  const editable = new Map(sampleValues(trigger, event).map((value) => [value.key, value]));
  const data = structuredClone(event.data) as Record<string, unknown>;
  for (const [key, value] of Object.entries(values)) {
    const field = editable.get(key);
    if (!field) return { ok: false, message: "One of the test values isn't part of this event." };
    if (typeof value !== field.type) return { ok: false, message: `"${field.label}" needs a ${field.type === "number" ? "number" : field.type === "boolean" ? "yes or no" : "text"}.` };
    // A number of days is kept as the date it is counted from.
    const days = Object.entries(MEMBER_DAYS).find(([name]) => key === `member.${name}`);
    if (days) setPath(data, `member.${days[1]}`, daysAgo(Number(value), now));
    else setPath(data, key, value);
    if (key.endsWith(".name") && typeof value === "string") {
      setPath(data, `${key.slice(0, -5)}.login`, value.toLowerCase().replace(/\s+/g, ""));
    }
  }
  // A chat message's text, command and the text after it stay one message.
  if (event.type === "stream.chat_message") {
    if ("text" in values) Object.assign(data, splitChatCommand(String(data.text)));
    else if ("command" in values || "args" in values) data.text = `${data.command} ${data.args}`.trim();
  }
  const parsed = NeutralEventSchema.safeParse({ ...event, data });
  if (!parsed.success) return { ok: false, message: "One of the test values doesn't fit this event, like a tier other than 1, 2 or 3." };
  return { ok: true, event: parsed.data };
}
