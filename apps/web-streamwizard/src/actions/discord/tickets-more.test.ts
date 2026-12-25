import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { DEFAULT_TICKET_MESSAGES } from "@repo/discord-message";
import * as tickets from "@repo/supabase/queries/tickets/tickets";
import { NO_DAYS } from "@/lib/discord/tickets/hours";
import { TEXT_MAX } from "@/lib/discord/tickets/texts";
import { GUILD, streamerWithServer } from "../../../test/discord-server-action";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const streamer = streamerWithServer();
const getSettings = spyOn(tickets, "getTicketSettings");
const saveTickets = spyOn(tickets, "upsertTicketSettings");
const setMessages = spyOn(tickets, "setTicketMessages");
afterAll(() => {
  getSettings.mockRestore();
  setMessages.mockRestore();
  saveTickets.mockRestore();
  streamer.restore();
  mock.module("next/cache", () => realCache);
});

const { saveDiscordTicketClosing } = await import("./tickets-closing");
const { saveDiscordTicketHours } = await import("./tickets-hours");

let row: { messages?: Record<string, string>; [column: string]: unknown };
beforeEach(() => {
  streamer.reset();
  row = {};
  getSettings.mockReset().mockImplementation(async () => row as never);
  saveTickets.mockReset().mockImplementation(async (_, __, patch) => Object.assign(row, patch) as never);
  // As set_discord_ticket_messages does it: only the keys it gets, and null takes one out.
  setMessages.mockReset().mockImplementation(async (_, __, texts) => {
    row.messages = Object.fromEntries(Object.entries({ ...row.messages, ...texts }).flatMap(([key, text]) => (text === null ? [] : [[key, text]])));
  });
});

describe("saveDiscordTicketClosing", () => {
  const { workingHoursNotice: _, ...texts } = DEFAULT_TICKET_MESSAGES;
  const closing = { guildId: GUILD, closeMode: "request" as const, questionHours: 72 as const, remindAfterHours: 48 as const, closeAfterHours: 24 as const, closeWhenMemberLeaves: true, sendCopy: false, texts };

  test("saves every setting under its own name, and tells the bot", async () => {
    expect(await saveDiscordTicketClosing(closing)).toEqual({ success: true, botKnows: true });
    expect(row).toEqual({ close_mode: "request", close_request_hours: 72, stale_after_hours: 48, auto_close_after_hours: 24, close_on_member_leave: true, dm_on_close: false, messages: {} });
    expect(streamer.refresh).toHaveBeenCalledTimes(1);
  });

  test("without a reminder nothing closes by itself", async () => {
    await saveDiscordTicketClosing({ ...closing, remindAfterHours: null });
    expect(row).toMatchObject({ stale_after_hours: null, auto_close_after_hours: null });
  });

  test("a text of their own is kept next to the one about the hours, an emptied one goes back to the bot's", async () => {
    row = { messages: { workingHoursNotice: "Asleep", closeDm: "Old" } };
    await saveDiscordTicketClosing({ ...closing, texts: { ...texts, closeDm: "  ", closingSoon: "Hey [member.mention], [close.hours] hours left." } });
    expect(row.messages).toEqual({ workingHoursNotice: "Asleep", closingSoon: "Hey [member.mention], [close.hours] hours left." });
  });

  test("a placeholder the bot can't fill in there is refused by name", async () => {
    for (const [key, text] of [["closeDm", "[close.hours]"], ["closeRequest", "[ticket.product]"], ["autoClosed", "[server.nmae]"]] as const) {
      const answer = await saveDiscordTicketClosing({ ...closing, texts: { ...texts, [key]: text } });
      expect(answer).toMatchObject({ success: false, error: expect.stringContaining(text) });
    }
    expect(await saveDiscordTicketClosing({ ...closing, texts: { ...texts, closeDm: "a".repeat(1501) } })).toMatchObject({ success: false });
    expect(saveTickets).not.toHaveBeenCalled();
  });

  test("the closing message fits in one Discord message with its reason and its question at their longest", async () => {
    const longest = Object.fromEntries(Object.keys(texts).map((key) => [key, "x".repeat(TEXT_MAX[key as keyof typeof TEXT_MAX])])) as typeof texts;
    expect(await saveDiscordTicketClosing({ ...closing, texts: longest })).toMatchObject({ success: true });
    const { closeDm, autoClosed, feedbackPrompt } = longest;
    expect([closeDm, autoClosed, feedbackPrompt].join("\n\n").length).toBeLessThanOrEqual(2000);
    expect(await saveDiscordTicketClosing({ ...closing, texts: { ...texts, autoClosed: `${autoClosed}x` } })).toMatchObject({ success: false });
  });

  test("refuses choices the page doesn't offer", async () => {
    for (const change of [{ remindAfterHours: 13 }, { questionHours: null }, { closeMode: "nobody" }, { enabled: true }, { texts: { ...texts, workingHoursNotice: "x" } }]) {
      expect(await saveDiscordTicketClosing({ ...closing, ...change } as never)).toMatchObject({ success: false });
    }
    expect(saveTickets).not.toHaveBeenCalled();
  });
});

test("neither form names a text of the other, so two saves at the same moment both stay", async () => {
  const { workingHoursNotice, ...texts } = DEFAULT_TICKET_MESSAGES;
  await saveDiscordTicketClosing({ guildId: GUILD, closeMode: "request", questionHours: 72, remindAfterHours: null, closeAfterHours: null, closeWhenMemberLeaves: true, sendCopy: false, texts });
  await saveDiscordTicketHours({ guildId: GUILD, enabled: false, timeZone: "Europe/Amsterdam", days: NO_DAYS, notice: workingHoursNotice });
  expect(setMessages.mock.calls.map((call) => Object.keys(call[2]).sort())).toEqual([Object.keys(texts).sort(), ["workingHoursNotice"]]);
  for (const call of saveTickets.mock.calls) expect(call[2]).not.toHaveProperty("messages");
});

describe("saveDiscordTicketHours", () => {
  const time = (start: string, end: string) => ({ start, end });
  const hours = { guildId: GUILD, enabled: true, timeZone: "Europe/Amsterdam", days: { ...NO_DAYS, fri: [time("20:00", "02:00")] }, notice: "Back [hours.next_opening]" };

  test("saves them the way the bot reads them", async () => {
    row = { messages: { closeDm: "Bye" } };
    expect(await saveDiscordTicketHours(hours)).toEqual({ success: true, botKnows: true });
    expect(row).toEqual({
      working_hours: { timezone: "Europe/Amsterdam", days: { ...NO_DAYS, fri: [time("20:00", "24:00")], sat: [time("00:00", "02:00")] } },
      messages: { closeDm: "Bye", workingHoursNotice: "Back [hours.next_opening]" },
    });
  });

  test("off leaves no hours behind, so nobody reads that the team is away", async () => {
    await saveDiscordTicketHours({ ...hours, enabled: false });
    expect(row.working_hours).toEqual({ timezone: "Europe/Amsterdam", days: NO_DAYS });
  });

  test("hours that are never open, or that nobody can read, are refused", async () => {
    const refusals = [
      { days: NO_DAYS },
      { days: { ...NO_DAYS, mon: [time("", "22:00")] } },
      { days: { ...NO_DAYS, mon: [time("18:00", "18:00")] } },
      { days: { ...NO_DAYS, mon: [time("18:00", "20:00"), time("19:00", "21:00")] } },
      { days: { mon: [time("18:00", "20:00")] } },
      { timeZone: "Koala/Kingdom" },
      { notice: "[ticket.closed_by]" },
    ];
    for (const change of refusals) expect([change, (await saveDiscordTicketHours({ ...hours, ...change } as never)).success]).toEqual([change, false]);
    expect(saveTickets).not.toHaveBeenCalled();
  });
});
