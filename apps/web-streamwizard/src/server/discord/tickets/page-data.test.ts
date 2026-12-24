import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { DEFAULT_TICKET_MESSAGES } from "@repo/discord-message";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as panels from "@repo/supabase/queries/discord/servers/ticket-panels";
import * as config from "@repo/supabase/queries/tickets/config";
import * as tickets from "@repo/supabase/queries/tickets/tickets";
import { NO_DAYS, toStoredHours } from "@/lib/discord/tickets/hours";
import { FIRST_PANEL } from "@/lib/discord/tickets/panel";
import { loadTicketsPage } from "./page-data";

const GUILD = "500000000000000021";
const listProblems = spyOn(problems, "listProblems");
const getTickets = spyOn(tickets, "getTicketSettings");
const countOpen = spyOn(tickets, "countOpenTickets");
const listPanels = spyOn(panels, "listTicketPanels");
const listSubjects = spyOn(config, "listTicketCategories");
const listFields = spyOn(config, "listTicketFormFields");
const spies = [listProblems, getTickets, countOpen, listPanels, listSubjects, listFields];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

const problem = (subject_id: string, detail: string, code = "x") => ({ guild_id: GUILD, feature: "tickets", subject_id, detail, code }) as never;

beforeEach(() => {
  for (const spy of spies) spy.mockReset();
  listProblems.mockResolvedValue([]);
  getTickets.mockResolvedValue(null);
  countOpen.mockResolvedValue(0);
  listPanels.mockResolvedValue([]);
  listSubjects.mockResolvedValue([]);
  listFields.mockResolvedValue(new Map());
});

const SETTINGS = {
  enabled: true,
  staff_role_id: "41",
  category_id: "35",
  blocked_role_ids: ["42"],
  max_open_per_user: null,
  claim_hides_from_other_staff: true,
  close_mode: "either",
  close_request_hours: 24,
  stale_after_hours: 50,
  auto_close_after_hours: null,
  close_on_member_leave: false,
  dm_on_close: true,
  messages: {},
  working_hours: {},
};
const SUBJECT = {
  id: "a",
  name: "Question",
  description: "",
  emoji: null,
  enabled: true,
  archived_at: null,
  feedback_enabled: true,
  required_role_ids: ["42"],
  staff_role_ids: [],
  ping_role_ids: [],
  cooldown_seconds: 3500,
  member_limit: 1,
  total_limit: null,
  claiming_enabled: false,
  opening_message: null,
  discord_category_id: "36",
  channel_name_template: "ticket-[ticket.number]",
  slowmode_seconds: 0,
};

test("tickets without a role or a place are still in the set-up", async () => {
  expect((await loadTicketsPage(GUILD)).forms).toBeNull();
  getTickets.mockResolvedValue({ enabled: false, staff_role_id: "41", category_id: null } as never);
  expect(await loadTicketsPage(GUILD)).toMatchObject({ forms: null, started: { staffRoleId: "41", discordCategoryId: null } });
});

test("a panel without a readable design shows the first text, and leaves out deleted subjects", async () => {
  getTickets.mockResolvedValue(SETTINGS as never);
  listSubjects.mockResolvedValue([SUBJECT, { ...SUBJECT, id: "b", name: "Old", archived_at: "2026-01-01" }] as never);
  listPanels.mockResolvedValue([{ id: "p", name: "Main", panel: { nothing: true }, category_ids: ["a", "b"], channel_id: null, message_ids: [] }] as never);
  listProblems.mockResolvedValue([problem("p", "Publish it again"), problem("", "Give the bot Manage Channels", "missing_permission")]);
  const page = await loadTicketsPage(GUILD);
  expect(page.panels[0]).toMatchObject({ posted: false, problems: ["Publish it again"], saved: { title: FIRST_PANEL.title, subjectIds: ["a"] } });
  expect(page.subjects.map(({ id, onPanel }) => [id, onPanel])).toEqual([["a", true]]);
  expect(page).toMatchObject({ problems: ["Give the bot Manage Channels"], missesPermission: true, forms: { closing: { closeMode: "either", remindAfterHours: 48, closeAfterHours: null } } });
});

test("the forms show what is saved, and the bot's own words where nothing is", async () => {
  getTickets.mockResolvedValue({ ...SETTINGS, messages: { closeDm: "Bye", workingHoursNotice: "Asleep" } } as never);
  listSubjects.mockResolvedValue([{ ...SUBJECT, opening_message: { version: 1, themeId: "classic", elements: [{ id: "e", type: "embed", title: "", description: "Hi!", color: 1, fields: [], footer: "" }] } }] as never);
  const { forms, subjects } = await loadTicketsPage(GUILD);
  expect(forms?.settings).toEqual({ staffRoleId: "41", discordCategoryId: "35", maxOpenPerMember: null, blockedRoleIds: ["42"], hideTaken: true });
  expect(forms?.closing.texts).toMatchObject({ closeDm: "Bye", feedbackPrompt: DEFAULT_TICKET_MESSAGES.feedbackPrompt });
  expect(forms?.closing.texts).not.toHaveProperty("workingHoursNotice");
  expect(forms?.hours).toEqual({ enabled: false, timeZone: null, days: NO_DAYS, notice: "Asleep" });
  expect(subjects[0]?.saved).toMatchObject({ requiredRoleIds: ["42"], waitSeconds: 3600, maxOpenPerMember: 1, maxOpenTogether: null, canTake: false, opening: "Hi!", discordCategoryId: "36" });
});

test("saved hours come back on the clock they were written on", async () => {
  const days = { ...NO_DAYS, fri: [{ start: "20:00", end: "02:00" }] };
  getTickets.mockResolvedValue({ ...SETTINGS, working_hours: toStoredHours("Europe/Amsterdam", days) } as never);
  expect((await loadTicketsPage(GUILD)).forms?.hours).toMatchObject({ enabled: true, timeZone: "Europe/Amsterdam", days });
});
