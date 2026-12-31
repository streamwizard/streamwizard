import { beforeEach, expect, mock, spyOn, test } from "bun:test";
import { TwitchApi } from "@repo/twitch-api";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";

// The builder sends its unsaved edits to be previewed. These pin that the
// preview is about those edits, that they pass the same checks as a save, and
// that asking never saves them.

const WORKFLOW = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
let savedReads = 0;
let saves = 0;

const chat = (message: string) =>
  insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.send_chat", { message }).definition;

// Spread the real exports: bun shares module mocks across test files.
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => ({ user: { id: "user-1", user_metadata: { name: "pia_on_discord" }, identities: [{ provider: "discord", id: "9", identity_data: { name: "pia_on_discord" } }, { provider: "twitch", id: "1", identity_data: { name: "pia_live", nickname: "Pia_Live" } }] }, supabase: {}, broadcasterId: "1" }) }));
const realManage = await import("@repo/supabase/queries/workflows/manage");
mock.module("@repo/supabase/queries/workflows/manage", () => ({
  ...realManage,
  getWorkflowForEdit: async () => {
    savedReads++;
    return { definition: chat("the saved text") };
  },
}));
const realCommands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({ ...realCommands, listChatCommands: async () => [] }));
const realWorkflows = await import("@repo/supabase/queries/workflows/workflows");
mock.module("@repo/supabase/queries/workflows/workflows", () => ({
  ...realWorkflows,
  saveWorkflowVersion: async () => {
    saves++;
    return { workflowId: WORKFLOW, version: 2, enabled: false, becameOwn: false };
  },
}));
const realUser = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({ ...realUser, getTwitchLinkByUserId: async () => ({ twitch_scopes: null }) }));
const realLimits = await import("@/lib/workflows/limits");
mock.module("@/lib/workflows/limits", () => ({ ...realLimits, loadStepProducts: async () => [], loadWorkflowLimits: async () => ({ max_steps_per_workflow: 20, allowed_step_types: null }) }));

const { previewTryWorkflow } = await import("./run");
const { resetLookupLimits } = await import("@/lib/twitch/lookup-limits");

beforeEach(() => {
  resetLookupLimits();
  savedReads = 0;
  saves = 0;
});

const texts = (result: Awaited<ReturnType<typeof previewTryWorkflow>>) => result.actions.flatMap((a) => a.details.map((d) => d.value));

test("unsaved edits are what the preview shows, and stay unsaved", async () => {
  const result = await previewTryWorkflow(WORKFLOW, {}, chat("the edited text"));
  expect(result.error).toBeNull();
  expect(texts(result).join()).toContain("the edited text");
  expect(savedReads).toBe(0);
  expect(saves).toBe(0);
});

test("without edits it previews the saved version", async () => {
  const result = await previewTryWorkflow(WORKFLOW);
  expect(texts(result).join()).toContain("the saved text");
});

test("the streamer stands in with their own Twitch login and name", async () => {
  const result = await previewTryWorkflow(WORKFLOW, {}, chat("{{ event.from.name }} is at twitch.tv/{{ event.from.login }}"));
  expect(texts(result).join()).toContain("Pia_Live is at twitch.tv/pia_live");
});

test("unfinished or unreadable edits are refused with what is wrong", async () => {
  expect(await previewTryWorkflow(WORKFLOW, {}, chat(""))).toMatchObject({ actions: [], error: expect.stringContaining("Fill in \"Message\"") });
  expect(await previewTryWorkflow(WORKFLOW, {}, { nodes: "nope" })).toMatchObject({ actions: [], error: expect.stringContaining("couldn't be read") });
  expect(await previewTryWorkflow(WORKFLOW, {}, null)).toMatchObject({ actions: [] });
  expect(savedReads).toBe(0);
});

test("a typed Twitch name counts as a lookup of the user", async () => {
  const client = Object.getPrototypeOf(new TwitchApi(null).search) as TwitchApi["search"];
  const lookup = spyOn(client, "lookupUserByLogin").mockResolvedValue({ id: "5", login: "raider", display_name: "Raider" } as never);
  const preview = () => previewTryWorkflow(WORKFLOW, { "from.name": "Raider" });
  for (let n = 1; n <= 60; n++) expect((await preview()).error).toBeNull();
  expect((await preview()).error).toContain("a lot of searching");
  expect(lookup).toHaveBeenCalledTimes(60);
  lookup.mockRestore();
});
