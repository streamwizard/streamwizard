import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as config from "@repo/supabase/queries/tickets/config";
import * as saves from "@repo/supabase/queries/tickets/save-category";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";
import * as audit from "@/lib/discord/audit";
import * as bridge from "@/lib/discord/bot-bridge";

// The form of a ticket category: one save for all its questions, and what the
// admin reads when somebody else was first.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const GUILD = "100000000000000001";
const CATEGORY = "cccccccc-0000-4000-8000-000000000001";
const QUESTION = "cccccccc-0000-4000-8000-000000000002";

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ACTOR }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}), supabaseAdmin: {} }));
const { DiscordApi } = await import("@repo/discord-api");
const context = spyOn(await import("@/lib/discord/api"), "requireDiscordContext").mockImplementation(() => ({
  api: new DiscordApi({ botToken: "test", guildId: GUILD }),
  guildId: GUILD,
}));
const category = spyOn(config, "getTicketCategory");
const fields = spyOn(config, "listCategoryFormFields");
const save = spyOn(saves, "saveTicketCategory");
const record = spyOn(audit, "recordChange");
const callBot = spyOn(bridge, "callBot");
afterAll(() => {
  for (const spy of [context, category, fields, save, record, callBot]) spy.mockRestore();
});
const { rows: logRows } = await keepAdminLog();

const { saveTicketCategoryFormAction } = await import("./ticket-design");
const question = (label: string, id?: string) => ({ id, kind: "text" as const, label, placeholder: "", style: "short" as const, required: true, minLength: null, maxLength: 200, options: [] });
const saveForm = () => saveTicketCategoryFormAction(CATEGORY, [question("What is it about?", QUESTION), question("Since when?")]);

beforeEach(() => {
  for (const spy of [category, fields, save, record, callBot]) spy.mockReset();
  category.mockResolvedValue({ id: CATEGORY, name: "Bug" } as never);
  fields.mockResolvedValue([{ id: QUESTION, kind: "text", label: "Old words" }] as never);
  save.mockResolvedValue(CATEGORY);
  record.mockResolvedValue(undefined as never);
  callBot.mockResolvedValue({ ok: true, data: {} } as never);
});

test("saves the whole form at once, in its order, and leaves the category itself alone", async () => {
  expect((await saveForm()).error).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0]?.slice(1)).toEqual([
    GUILD,
    { id: CATEGORY, fields: [expect.objectContaining({ id: QUESTION, label: "What is it about?" }), expect.objectContaining({ label: "Since when?" })] },
  ]);
  expect(logRows).toEqual([expect.objectContaining({ action: "tickets.save-form", result: "done" })]);
});

test("a category deleted, or a form changed, in the meantime is said, and isn't written down as done", async () => {
  save.mockResolvedValue(null);
  expect((await saveForm()).error).toContain("doesn't exist anymore");
  save.mockRejectedValue({ code: "P0002", message: "discord ticket form changed" });
  expect((await saveForm()).error).toContain("changed in another tab");
  expect(logRows.map(({ result }) => result)).toEqual(["failed", "failed"]);
  expect(record).not.toHaveBeenCalled();
  expect(callBot).not.toHaveBeenCalled();
});
