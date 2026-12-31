import { beforeEach, expect, mock, test } from "bun:test";
import { CommandSchema, commandToRow } from "@repo/commands/schema";
import type { ChatCommandRow, ChatCommandValues } from "@repo/supabase/queries/commands/chat-commands";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { savedEdit } from "@/lib/workflows/command-edits";
import type { AuthContext } from "@/lib/auth";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

// The editor's store, its save, the server action and what loads the command. Only the database is made up.

const ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const WORKFLOW = "7d0f3c55-2a7e-4a55-8f0b-0a4b8f6c1d2e";
const ctx = { user: { id: "user-1" }, supabase: {}, broadcasterId: "1" } as unknown as AuthContext;
let row: ChatCommandRow;

/** What a save does to the row, wherever it comes from. */
function write(values: Partial<ChatCommandValues>) {
  const updated_at = row.updated_at.replace(/\d{3}(?=\+)/, (last) => String(Number(last) + 1));
  row = { ...row, ...values, updated_at } as ChatCommandRow;
  return { id: ID, updatedAt: updated_at };
}

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => ctx }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
mock.module("@/server/commands/notify", () => ({ notifyCommandsChanged: async () => {} }));
const realCommands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({
  ...realCommands,
  listChatCommands: async () => [row],
  listWorkflowCommandRows: async () => [],
  listCommandWorkflows: async () => [{ id: WORKFLOW, name: "Hype", enabled: true, answers: false }],
  saveChatCommand: async (_client: unknown, _user: string, _id: string, values: ChatCommandValues, expected?: string | null) => (expected && expected !== row.updated_at ? "changed" : write(values)),
}));

const { saveCommands } = await import("./save-commands");
const { loadStartingCommands } = await import("@/server/commands/load");
const store = () => useWorkflowBuilderStore.getState();

/** A tab with the editor open, where somebody changes one setting. */
async function openTab() {
  const [command] = await loadStartingCommands(ctx, WORKFLOW);
  return { setOnDiscord: (onDiscord: boolean) => store().editCommand(ID, savedEdit(command!.id, command!.command, command!.updatedAt), (now) => ({ ...now, onDiscord })) };
}

beforeEach(() => {
  const command = CommandSchema.parse({ names: ["hype"], answer: null, startsWorkflow: true, workflowId: WORKFLOW, onDiscord: false });
  const workflow = { name: "Hype", enabled: true, triggerType: "command.used", readyMade: null, answers: false };
  row = { ...commandToRow(command), id: ID, user_id: "user-1", updated_at: "2027-03-01T18:00:00.123456+00:00", workflow } as ChatCommandRow;
  store().load("Hype", definitionWithTrigger("command.used"));
});

test("a command that was changed in another tab stays as it is there", async () => {
  const tab = await openTab();
  write({ names: ["hypetrain"] });
  tab.setOnDiscord(true);
  expect(await saveCommands()).toBe(false);
  expect(row).toMatchObject({ names: ["hypetrain"], on_discord: false });
  expect(store().commandErrors[ID]?.form).toBe("This command was changed in another tab. Refresh the page to see it.");
});

test("one tab can save again and again", async () => {
  const tab = await openTab();
  for (const onDiscord of [true, false, true]) {
    tab.setOnDiscord(onDiscord);
    expect(await saveCommands()).toBe(true);
    expect(row.on_discord).toBe(onDiscord);
  }
});
