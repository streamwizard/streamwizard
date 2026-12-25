import { describe, expect, it } from "bun:test";
import { createServerTestClient } from "../../../lib/server-test-client";
import {
  createTicketPanel,
  deleteTicketPanel,
  getTicketPanel,
  isPanelNameTaken,
  listTicketPanels,
  recordTicketPanelPost,
  updateTicketPanel,
} from "./ticket-panels";

const panel = (id: string, guildId: string, position: number, created = "2027-01-01T00:00:00Z") => ({
  id,
  guild_id: guildId,
  name: id,
  position,
  created_at: created,
  channel_id: null,
  message_ids: [] as string[],
});
const setUp = () =>
  createServerTestClient({
    discord_ticket_panels: [
      panel("shop", "one", 1),
      panel("new", "one", 0, "2027-01-02T00:00:00Z"),
      panel("help", "one", 0),
      panel("other", "two", 0),
    ],
    discord_server_problems: [
      { guild_id: "one", feature: "tickets", code: "missing_permission", subject_id: "help" },
      { guild_id: "one", feature: "tickets", code: "missing_permission", subject_id: "shop" },
    ],
  });

describe("ticket panels", () => {
  it("come in the streamer's order, then oldest first", async () => {
    expect((await listTicketPanels(setUp().client, "one")).map((row) => row.id)).toEqual(["help", "new", "shop"]);
  });

  it("are made for the server that asks", async () => {
    const { client } = setUp();
    const made = await createTicketPanel(client, "two", {
      name: "Orders",
      panel: { title: "Orders" },
      category_ids: ["c1"],
    });
    expect(made).toMatchObject({ guild_id: "two", name: "Orders", category_ids: ["c1"] });
    expect(await listTicketPanels(client, "two")).toHaveLength(2);
  });

  it("have a name of their own in a server", async () => {
    const { client } = setUp();
    const refusal = async (write: Promise<unknown>) => write.then(() => null, (error: unknown) => error);
    const input = { name: "help", panel: {}, category_ids: [] };
    expect(isPanelNameTaken(await refusal(createTicketPanel(client, "one", input)))).toBe(true);
    expect(isPanelNameTaken(await refusal(updateTicketPanel(client, "one", "shop", { name: "help" })))).toBe(true);
    expect(await refusal(createTicketPanel(client, "two", input))).toBeNull();
    for (const error of [null, new Error("db down"), { code: "23514", message: "discord limit reached: max_ticket_panels" }]) {
      expect(isPanelNameTaken(error)).toBe(false);
    }
  });

  it("can't be read, changed or deleted by another server", async () => {
    const { client, tables } = setUp();
    expect(await getTicketPanel(client, "two", "help")).toBeNull();
    expect(await updateTicketPanel(client, "two", "help", { name: "Mine" })).toBeNull();
    expect(await recordTicketPanelPost(client, "two", "help", { channelId: "7", messageIds: ["8"] })).toBe(false);
    await deleteTicketPanel(client, "two", "help");
    expect(tables.discord_ticket_panels?.find((row) => row.id === "help")).toMatchObject({
      name: "help",
      channel_id: null,
    });
    expect(await updateTicketPanel(client, "one", "help", { name: "Mine" })).toMatchObject({ name: "Mine" });
  });

  it("remember where the bot put them, until it takes them down", async () => {
    const { client } = setUp();
    expect(await recordTicketPanelPost(client, "one", "help", { channelId: "7", messageIds: ["8", "9"] })).toBe(true);
    expect(await getTicketPanel(client, "one", "help")).toMatchObject({ channel_id: "7", message_ids: ["8", "9"] });
    await recordTicketPanelPost(client, "one", "help", null);
    expect(await getTicketPanel(client, "one", "help")).toMatchObject({ channel_id: null, message_ids: [] });
  });

  it("take their problems with them", async () => {
    const { client, tables } = setUp();
    await deleteTicketPanel(client, "one", "help");
    expect((await listTicketPanels(client, "one")).map((row) => row.id)).toEqual(["new", "shop"]);
    expect(tables.discord_server_problems?.map((problem) => problem.subject_id)).toEqual(["shop"]);
  });
});
