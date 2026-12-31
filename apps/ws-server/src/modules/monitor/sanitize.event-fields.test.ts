import { describe, expect, test } from "bun:test";
import * as automod from "@repo/schemas/eventsub/automod";
import * as channelPoints from "@repo/schemas/eventsub/channel-points";
import * as channel from "@repo/schemas/eventsub/channel";
import * as chat from "@repo/schemas/eventsub/chat";
import * as conduit from "@repo/schemas/eventsub/conduit";
import * as drops from "@repo/schemas/eventsub/drops";
import * as extensions from "@repo/schemas/eventsub/extensions";
import * as guestStar from "@repo/schemas/eventsub/guest-star";
import * as misc from "@repo/schemas/eventsub/misc";
import * as moderate from "@repo/schemas/eventsub/moderate";
import * as polls from "@repo/schemas/eventsub/polls-predictions";
import * as stream from "@repo/schemas/eventsub/stream";
import * as user from "@repo/schemas/eventsub/user";
import * as streamwizard from "@repo/schemas/streamwizard-events";
import { z } from "zod";
import { sanitizePayload } from "./sanitize";

// Every text in the events that reach the monitor is masked, hidden, or on the
// list below. A new field fails here until somebody chooses: is it a name or
// something a person wrote, then it goes in sanitize.ts.

const MODULES = [automod, channelPoints, channel, chat, conduit, drops, extensions, guestStar, misc, moderate, polls, stream, user, streamwizard];

/** Ids, times and addresses, by how the key ends. */
const HARMLESS_ENDING = /(^|[_-])(id|ids|at|url|url_[124]x)$|Id$|Uuid$|At$/;
/** Settings of the channel, and words of Twitch or ours. */
const READABLE = new Set([
  "action", "at", "background_color", "blocked_term", "callback", "category", "category_name", "charity_description", "charity_logo", "charity_name",
  "charity_website", "chat_rules_cited", "color", "content_classification_labels", "currency", "custom_power_up", "description", "emote", "feed_state",
  "info", "key", "label", "language", "modiversary", "name", "notice_type", "power_up", "prefix", "prompt", "protocol", "sceneName",
  "shared_chat_modiversary", "shared_train_participants", "sku", "sub_plan", "terms", "title", "type", "unlocked_emote", "value",
]);

const TEXT = "what somebody wrote";

type Schema = z.core.JSONSchema.BaseSchema;

/** An event of this shape, with `TEXT` in every field that can hold any text. */
function sampleOf(schema: Schema): unknown {
  if (schema.const !== undefined || schema.enum) return null;
  const options = (schema.anyOf ?? schema.oneOf)?.filter((option) => option.type !== "null");
  if (options) return options.length === 1 && options[0] ? sampleOf(options[0]) : options.map((option) => sampleOf(option));
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map((part) => sampleOf(part)));
  const types = [schema.type ?? []].flat();
  if (types.includes("object")) {
    const fields = Object.entries(schema.properties ?? {}).map(([key, field]) => [key, sampleOf(field as Schema)]);
    const more = schema.additionalProperties;
    const rest = typeof more === "object" && Object.keys(more).length > 0 ? [["any_key", sampleOf(more)]] : [];
    return Object.fromEntries([...fields, ...rest]);
  }
  if (types.includes("array")) return [sampleOf(schema.items as Schema)];
  // No type: a field that takes anything.
  return types.length === 0 || types.includes("string") ? TEXT : null;
}

function readableKeys(value: unknown, key = ""): string[] {
  if (value === TEXT) return [key];
  if (Array.isArray(value)) return value.flatMap((item) => readableKeys(item, key));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([name, child]) => readableKeys(child, name));
  return [];
}

describe("every text in an event is masked, hidden or known to be harmless", () => {
  const schemas = MODULES.flatMap((module) => Object.entries(module)).filter((entry): entry is [string, z.ZodType] => entry[1] instanceof z.ZodType);
  const sampleEvent = (schema: z.ZodType) => sampleOf(z.toJSONSchema(schema, { io: "input", unrepresentable: "any", reused: "inline" }));

  test("the samples have a text in every place, also where it may be empty", () => {
    expect(sampleEvent(channel.ChannelUnbanRequestResolveEventSchema)).toMatchObject({ user_name: TEXT, resolution_text: TEXT, status: null });
    expect(sampleEvent(chat.ChannelChatMessageEventSchema)).toMatchObject({ reply: { parent_message_body: TEXT }, badges: [{ info: TEXT }] });
  });

  test.each(schemas)("%s", (_name, schema) => {
    const readable = readableKeys(sanitizePayload(sampleEvent(schema))).filter((key) => !HARMLESS_ENDING.test(key) && !READABLE.has(key));
    expect([...new Set(readable)]).toEqual([]);
  });
});
