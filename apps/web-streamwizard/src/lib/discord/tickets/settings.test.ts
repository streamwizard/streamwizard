import { describe, expect, test } from "bun:test";
import { createMessage, DEFAULT_TICKET_MESSAGES } from "@repo/discord-message";
import { parseWorkingHours, WORKING_DAYS } from "@repo/supabase/queries/tickets/hours";
import { asChannelName, exampleTicketChannel } from "./channel-name";
import { daysInWords, FIRST_DAYS, fromStoredHours, hoursProblem, NO_DAYS, type TeamDays, toStoredHours } from "./hours";
import { openingProblem, openingText, toOpening } from "./opening";
import { answeringWarnings, openingWarnings, teamWarnings } from "./role-warnings";
import { exampleNote, messageVariables, OPENING_VARIABLES, toStoredTexts, withSamples } from "./texts";

const ZONE = "Europe/Amsterdam";
const time = (start: string, end: string) => ({ start, end });
const week = (days: Partial<TeamDays>): TeamDays => ({ ...NO_DAYS, ...days });

describe("the hours of the team", () => {
  test("a stream night past midnight is one line here and two days for the bot", () => {
    const days = week({ fri: [time("20:00", "02:00")], sun: [time("22:00", "01:30")] });
    const stored = toStoredHours(ZONE, days);
    expect(stored.days).toMatchObject({ fri: [time("20:00", "24:00")], sat: [time("00:00", "02:00")], sun: [time("22:00", "24:00")], mon: [time("00:00", "01:30")] });
    expect(fromStoredHours(stored)).toEqual(days);
  });

  test("the bot reads back exactly what is stored, every night of the week included", () => {
    const nights = Object.fromEntries(WORKING_DAYS.map((day) => [day, [time("20:00", "02:00")]])) as TeamDays;
    for (const days of [nights, FIRST_DAYS, week({ wed: [time("09:00", "12:00"), time("13:00", "00:00")] })]) {
      const stored = toStoredHours(ZONE, days);
      expect(parseWorkingHours(stored)).toEqual(stored);
      expect(hoursProblem(ZONE, days)).toBeNull();
      expect(fromStoredHours(stored)).toEqual(days);
    }
  });

  test("days that are open around the clock don't melt together", () => {
    const always = Object.fromEntries(WORKING_DAYS.map((day) => [day, [time("00:00", "00:00")]])) as TeamDays;
    expect(toStoredHours(ZONE, always).days.mon).toEqual([time("00:00", "24:00")]);
    expect(fromStoredHours(toStoredHours(ZONE, always))).toEqual(always);
  });

  test("a week that is never open, and times the bot would drop, are refused by the name of the day", () => {
    expect(hoursProblem(ZONE, NO_DAYS)).toBe("Add hours on at least one day, or switch this off.");
    expect(hoursProblem(ZONE, week({ mon: [time("20:00", "02:00")], tue: [time("01:00", "05:00")] }))).toContain("Tuesday overlap");
    expect(hoursProblem(ZONE, week({ mon: [time("20:00", "02:00")], tue: [time("09:00", "10:00"), time("12:00", "13:00")] }))).toStartWith("Tuesday has more than 2 times");
  });

  test("are said in words", () => {
    expect(daysInWords(FIRST_DAYS)).toBe("every day");
    expect(daysInWords(week({ mon: [time("18:00", "22:00")], fri: [time("18:00", "22:00")] }))).toBe("on Monday and Friday");
  });
});

describe("the bot's own texts", () => {
  test("an empty one, and the bot's own, is taken out, and texts of other forms aren't named", () => {
    expect(toStoredTexts({ closeDm: "", staleWarning: "Still there?" })).toEqual({ closeDm: null, staleWarning: "Still there?" });
    expect(toStoredTexts({ workingHoursNotice: DEFAULT_TICKET_MESSAGES.workingHoursNotice })).toEqual({ workingHoursNotice: null });
  });

  test("the reminder that says nothing about closing doesn't say who closes either: that differs per server", () => {
    expect(DEFAULT_TICKET_MESSAGES.staleWarning).not.toMatch(/staff|team/i);
  });

  test("every text the bot starts with can be shown with an example, without a placeholder left", () => {
    for (const [key, text] of Object.entries(DEFAULT_TICKET_MESSAGES)) {
      const shown = withSamples(text, messageVariables(key as keyof typeof DEFAULT_TICKET_MESSAGES).known);
      expect([key, shown]).toEqual([key, expect.not.stringMatching(/\[[a-z]+\.|StreamWizard|OBS/)]);
    }
  });

  test("the example has the hours that are chosen, not made-up ones", () => {
    expect(withSamples("[request.hours] hours, [member.mention]", messageVariables("closeRequest").known, { "request.hours": "72" })).toBe("72 hours, @Wumpus");
  });

  test("the closing message says that its last sentence isn't always there, as long as it has that sentence", () => {
    expect(exampleNote("closeDm", DEFAULT_TICKET_MESSAGES.closeDm)).toContain('leaves out "Open a new ticket any time."');
    expect(exampleNote("closeDm", "Bye!")).toBeUndefined();
    expect(exampleNote("staleWarning", DEFAULT_TICKET_MESSAGES.staleWarning)).toBeUndefined();
  });

  test("a reminder that a ticket closes on says so when the hours aren't in it", () => {
    expect(exampleNote("closingSoon", "Still there?")).toContain("doesn't say when the ticket closes");
    expect(exampleNote("closingSoon", "It closes in [close.hours] hours.")).toBeUndefined();
    expect(exampleNote("closingSoon", "")).toBeUndefined();
    expect(exampleNote("staleWarning", "Still there?")).toBeUndefined();
  });

  test("every button puts in something the bot fills in there", () => {
    expect(OPENING_VARIABLES.offered).toHaveLength(4);
    for (const key of Object.keys(DEFAULT_TICKET_MESSAGES) as (keyof typeof DEFAULT_TICKET_MESSAGES)[]) {
      const { offered, known } = messageVariables(key);
      expect(offered.length).toBeGreaterThan(0);
      for (const variable of offered) expect(known).toContainEqual(variable);
    }
  });
});

describe("the first message of a ticket", () => {
  test("is a design Discord takes, and comes back as the text", () => {
    const design = toOpening("Hi [member.mention], we usually answer within [stats.avg_response].", null);
    expect(design && openingProblem(design)).toBeNull();
    expect(openingText(design)).toBe("Hi [member.mention], we usually answer within [stats.avg_response].");
    expect(toOpening("", design)).toBeNull();
    expect(openingText({ broken: true })).toBe("");
  });

  test("a new text leaves the rest of a design alone", () => {
    const saved = createMessage([{ type: "embed", title: "Hello", description: "Old", color: 1, fields: [], footer: "Mods" }]);
    expect(toOpening("New", saved)?.elements).toEqual([expect.objectContaining({ title: "Hello", description: "New", color: 1, footer: "Mods" })]);
  });
});

test("the example of a channel's name is what the bot would make of it", () => {
  expect(asChannelName("Help  For [member.name]")).toBe("help-for-[member.name]");
  expect(exampleTicketChannel("[ticket.category]-[ticket.number]", "Giveaway prize!")).toBe("giveaway-prize-0042");
  expect(exampleTicketChannel("[ticket.category]-[member.name]", " ")).toBe("question-wumpus");
});

describe("roles that can't work", () => {
  const roles = [
    { value: "1", label: "Mods", mentionable: false },
    { value: "2", label: "Followers", mentionable: true },
    { value: "3", label: "Subscribers", mentionable: false },
  ];
  const now = (members: Record<string, number> | null = { 1: 2, 2: 40, 3: 5 }, pingsEveryRole: boolean | null = true) => ({ roles, members, pingsEveryRole });

  test("a needed role that nobody has, that is blocked or that is gone, is said by name", () => {
    expect(openingWarnings({ required: ["2"], blocked: [] }, now())).toEqual([]);
    expect(openingWarnings({ required: ["2"], blocked: [] }, now({ 1: 2 }))).toEqual([expect.stringContaining("nobody has that role")]);
    expect(openingWarnings({ required: ["2"], blocked: ["2"] }, now())).toEqual([expect.stringContaining("they need Followers, and your settings say")]);
    expect(openingWarnings({ required: ["9"], blocked: [] }, now())).toEqual([expect.stringContaining("deleted in Discord")]);
  });

  test("without a count from Discord nobody is called missing", () => {
    expect(openingWarnings({ required: ["2"], blocked: [] }, now(null))).toEqual([]);
    expect(teamWarnings({ staff: "1", blocked: [] }, now(null))).toEqual([]);
  });

  test("the team's own role", () => {
    expect(teamWarnings({ staff: "1", blocked: ["2"] }, now())).toEqual([]);
    expect(teamWarnings({ staff: "1", blocked: ["1"] }, now())).toEqual([expect.stringContaining("can't open a ticket themselves")]);
    expect(teamWarnings({ staff: "1", blocked: [] }, now({ 1: 0 }))).toEqual([expect.stringContaining("Nobody has the role Mods")]);
    expect(teamWarnings({ staff: null, blocked: [] }, now())).toEqual([]);
  });

  test("a ping for people who can't see the ticket", () => {
    const picked = { team: "1", staff: ["3"], pinged: ["1", "3"], blocked: [] };
    expect(answeringWarnings(picked, now())).toEqual([]);
    expect(answeringWarnings({ ...picked, pinged: ["2"] }, now())).toEqual([expect.stringContaining("Followers gets a ping, but can't see")]);
    expect(answeringWarnings({ ...picked, staff: ["9"], pinged: ["9"] }, now())).toHaveLength(2);
  });

  test("a role the bot can't ping: the ones of a subject, or the team's when it has none", () => {
    const cant = now(undefined, false);
    const mods = expect.stringContaining("Mods doesn't get a ping from the bot");
    expect(teamWarnings({ staff: "1", blocked: [] }, cant)).toEqual([mods]);
    expect(teamWarnings({ staff: "2", blocked: [] }, cant)).toEqual([]);
    const picked = { team: "1", staff: [], pinged: [], blocked: [] };
    expect(answeringWarnings(picked, cant)).toEqual([mods]);
    // Followers get the ping then, and nobody else.
    expect(answeringWarnings({ ...picked, staff: ["2"], pinged: ["2"] }, cant)).toEqual([]);
    expect(answeringWarnings({ ...picked, pinged: ["3"] }, cant)).toEqual([expect.stringContaining("Subscribers doesn't get a ping")]);
  });

  test("a bot that may ping every role, or of which Discord didn't say it, is no reason to warn", () => {
    for (const pingsEveryRole of [true, null]) expect(teamWarnings({ staff: "1", blocked: [] }, now(undefined, pingsEveryRole))).toEqual([]);
  });
});
