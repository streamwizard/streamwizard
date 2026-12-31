import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { createMessage, parseTicketPanel } from "@repo/discord-message";
import * as sentry from "@repo/sentry";
import * as messages from "@repo/supabase/queries/discord/built-messages";
import * as extras from "@repo/supabase/queries/discord/servers/invite-extras";
import * as rules from "@repo/supabase/queries/discord/servers/role-rules";
import * as panels from "@repo/supabase/queries/discord/servers/ticket-panels";
import { loadGivenRoleIds } from "./given-roles";

const GUILD = "500000000000000021";
const listRules = spyOn(rules, "listRoleRules");
const listMessages = spyOn(messages, "listBuiltMessages");
const listPanels = spyOn(panels, "listTicketPanels");
const listExtras = spyOn(extras, "listInviteExtras");
const report = spyOn(sentry, "reportError");
const spies = [listRules, listMessages, listPanels, listExtras, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

/** A message with one button that gives this role. */
const withButton = (roleId: string) => createMessage([{ type: "buttons", buttons: [{ kind: "role", label: "Get it", style: "primary", roleId }] }]);
const settings = { guild_id: GUILD, live_role_id: null, join_role_id: null, welcome_message: null } as unknown as Parameters<typeof loadGivenRoleIds>[0];

beforeEach(() => {
  for (const spy of spies) spy.mockReset();
  listRules.mockResolvedValue([]);
  listMessages.mockResolvedValue([]);
  listPanels.mockResolvedValue([]);
  listExtras.mockResolvedValue([]);
  report.mockReturnValue(undefined);
});

test("every way the bot gives a role, each role once", async () => {
  listRules.mockResolvedValue([{ kind: "follower", role_id: "11" }, { kind: "reward", role_id: "12" }] as never);
  listMessages.mockResolvedValue([{ published: withButton("15"), draft: withButton("16") }, { published: null, draft: withButton("15") }] as never);
  listPanels.mockResolvedValue([{ panel: { ...parseTicketPanel(null), message: withButton("17") } }] as never);
  listExtras.mockResolvedValue([{ roleId: "19" }, { roleId: null }, { roleId: "14" }] as never);
  const given = await loadGivenRoleIds({ ...settings, live_role_id: "13", join_role_id: "14", welcome_message: withButton("18") as never });
  expect(given?.sort()).toEqual(["11", "12", "13", "14", "15", "16", "17", "18", "19"]);
  for (const list of [listRules, listMessages, listPanels, listExtras]) expect(list.mock.calls.map(([, guildId]) => guildId)).toEqual([GUILD]);
});

test("a server that gives none has an empty list, and one that couldn't be read has none", async () => {
  expect(await loadGivenRoleIds(settings)).toEqual([]);
  listMessages.mockRejectedValue(new Error("away"));
  expect(await loadGivenRoleIds(settings)).toBeNull();
  expect(report).toHaveBeenCalledTimes(1);
});
