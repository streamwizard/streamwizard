import { describe, expect, it } from "bun:test";
import { createViewerTestClient } from "../../../lib/viewer-test-client";
import { deleteWorkflowMessage, findWorkflowMessage, recordWorkflowMessage } from "./workflow-messages";

const message = { guildId: "one", channelId: "7", messageId: "8", workflowId: "w1", userId: "u1" };

describe("messages of a workflow", () => {
  it("are found by the workflow that posted them, and by no other", async () => {
    const { client } = createViewerTestClient({});
    await recordWorkflowMessage(client, message);
    expect(await findWorkflowMessage(client, message)).toMatchObject({
      guild_id: "one",
      channel_id: "7",
      message_id: "8",
    });
    for (const other of [{ workflowId: "w2" }, { userId: "u2" }, { messageId: "9" }]) {
      expect(await findWorkflowMessage(client, { ...message, ...other })).toBeNull();
    }
  });

  it("stay with the workflow that recorded them first", async () => {
    const { client, tables } = createViewerTestClient({});
    await recordWorkflowMessage(client, message);
    await recordWorkflowMessage(client, { ...message, workflowId: "w2" });
    expect(tables.discord_workflow_messages).toHaveLength(1);
    expect(await findWorkflowMessage(client, message)).not.toBeNull();
  });

  it("are forgotten one at a time", async () => {
    const { client } = createViewerTestClient({});
    await recordWorkflowMessage(client, message);
    await recordWorkflowMessage(client, { ...message, messageId: "9" });
    await deleteWorkflowMessage(client, message);
    expect(await findWorkflowMessage(client, message)).toBeNull();
    expect(await findWorkflowMessage(client, { ...message, messageId: "9" })).not.toBeNull();
  });
});
