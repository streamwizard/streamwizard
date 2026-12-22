import { expect, test } from "bun:test";
import { twitchRedemption } from "@repo/workflows/catalog/twitch";
import { announcementHandler } from "./announcement";
import { ctx, servicesWith } from "./test-kit";

test("an announcement whose text turns out empty is skipped, also in a test run", async () => {
  const sent: unknown[] = [];
  const services = servicesWith({ chat: { sendAnnouncement: async (...args: unknown[]) => void sent.push(args) } });
  const config = { message: "{{ event.input }}", color: "primary" as const };
  const withInput = (input: string) => ({ event: { ...twitchRedemption.sample.data, input }, steps: {} });

  expect(await announcementHandler.run({ config, scope: withInput(""), ctx, services })).toEqual({ skip: "The message was empty." });
  expect(await announcementHandler.run({ config, scope: withInput(""), ctx: { ...ctx, test: true }, services })).toEqual({ skip: "The message was empty." });
  expect(sent).toEqual([]);

  expect(await announcementHandler.run({ config, scope: withInput("Hi all"), ctx, services })).toMatchObject({ ok: true });
  expect(sent).toEqual([["Hi all", "primary"]]);
});
