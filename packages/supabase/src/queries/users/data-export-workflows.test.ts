import { describe, expect, test } from "bun:test";
import { exportUserData } from "./data-export";

// "Download my data" has to hold everything the user owns, and no secrets.

const OWNER = { userId: "user-1", broadcasterId: "100" };

type Row = Record<string, unknown>;
type Read = { table: string; columns: string; owner: [string, unknown]; order: string[] };

/** Answers each table's pages from memory and records how it was read. */
function fakeClient(tables: Record<string, Row[]>, discordUserId: string | null = null, user: Row | null = null) {
  const reads: Read[] = [];
  const from = (table: string) => {
    const read: Read = { table, columns: "", owner: ["", null], order: [] };
    const chain = {
      select(columns: string) {
        read.columns = columns;
        return chain;
      },
      eq(column: string, value: unknown) {
        read.owner = [column, value];
        return chain;
      },
      order(column: string) {
        read.order.push(column);
        return chain;
      },
      range: async (first: number, last: number) => {
        reads.push(read);
        return { data: (tables[table] ?? []).slice(first, last + 1), error: null };
      },
      single: async () => ({ data: { name: "Streamer" }, error: null }),
      // Only the Discord link is read this way.
      maybeSingle: async () => ({ data: discordUserId ? { discord_user_id: discordUserId } : null, error: null }),
    };
    return chain;
  };
  const auth = { admin: { getUserById: async () => ({ data: { user }, error: null }) } };
  return { client: { from, auth } as unknown as Parameters<typeof exportUserData>[0], reads };
}

const token = "t".repeat(68);
const webhookUrl = `https://discord.com/api/webhooks/123456789012345678/${token}`;

function revision(version: number, config: Row): Row {
  return { workflow_id: "w1", version, definition: { schemaVersion: 1, nodes: [{ id: "d", type: "discord.webhook_post", config }], edges: [] } };
}

describe("exportUserData: workflows", () => {
  test("holds the workflows, their versions, triggers and runs with steps", async () => {
    const tables = {
      workflows: [{ id: "w1", name: "Raid thanks" }],
      workflow_revisions: [revision(1, { message: "Hi" })],
      workflow_triggers: [{ workflow_id: "w1", event_type: "stream.raid" }],
      shared_workflows: [{ workflow_id: "w1", name: "Raid thanks" }],
      workflow_runs: [{ id: "r1", workflow_run_steps: [{ seq: 1, message: "Thanked in chat" }] }],
    };
    const { client, reads } = fakeClient(tables);
    expect(await exportUserData(client, OWNER)).toMatchObject({ profile: { name: "Streamer" }, ...tables });

    const read = (table: string) => reads.find((r) => r.table === table);
    // Every table is narrowed to the user in the query: the service role sees everyone's rows.
    expect(read("workflow_revisions")?.owner).toEqual(["workflows.user_id", "user-1"]);
    for (const table of ["workflows", "workflow_triggers", "shared_workflows", "workflow_runs"]) expect(read(table)?.owner).toEqual(["user_id", "user-1"]);
    expect(read("workflow_runs")?.columns).toContain("workflow_run_steps(");
  });

  test("masks Discord webhook URLs, wherever a definition holds one", async () => {
    const embed = { fields: [{ name: "Link", value: `Post to ${webhookUrl} please` }] };
    const { client } = fakeClient({
      workflow_revisions: [
        revision(1, { webhookUrl, message: "Live now", embed }),
        revision(2, { webhookUrl: `discord.com/webhooks/123456789012345678/${token}` }),
        revision(3, { webhookUrl: "" }),
      ],
    });
    const data = await exportUserData(client, OWNER);
    expect(JSON.stringify(data)).not.toContain(token);
    expect(data.workflow_revisions).toEqual([
      revision(1, {
        webhookUrl: "Discord webhook 1234…",
        message: "Live now",
        embed: { fields: [{ name: "Link", value: "Post to Discord webhook 1234… please" }] },
      }),
      revision(2, { webhookUrl: "Discord webhook 1234…" }),
      revision(3, { webhookUrl: "" }),
    ]);
  });

  test("reads every page, in a fixed order", async () => {
    const revisions = Array.from({ length: 120 }, (_, i) => revision(i + 1, {}));
    const runs = Array.from({ length: 1200 }, (_, i) => ({ id: `r${i}` }));
    const { client, reads } = fakeClient({ workflow_revisions: revisions, workflow_runs: runs });
    const data = await exportUserData(client, OWNER);
    expect(data.workflow_revisions).toHaveLength(120);
    expect(data.workflow_runs).toHaveLength(1200);
    expect(reads.find((r) => r.table === "workflow_runs")?.order).toEqual(["started_at", "id"]);
    expect(reads.find((r) => r.table === "workflow_revisions")?.order).toEqual(["workflow_id", "version"]);
  });
});

describe("exportUserData: rows that belong to the user through another row", () => {
  test("holds an overlay's contents, a command's text and a ticket answer, each narrowed to the user", async () => {
    const tables = {
      overlay_items: [{ id: "i1", scene_id: "s1", type: "text", config: { text: "Be right back" } }],
      overlay_item_groups: [{ id: "g1", scene_id: "s1", label: "Alerts" }],
      commands: [{ id: "c1", custom_commands: { command: "!socials", message: "Find me there" } }],
      discord_ticket_answers: [{ id: "a1", ticket_id: "t1", label: "What happened?", value: "My overlay is black" }],
    };
    const { client, reads } = fakeClient(tables, "300");
    expect(await exportUserData(client, OWNER)).toMatchObject(tables);

    const owners = Object.fromEntries(reads.map((read) => [read.table, read.owner]));
    expect(owners.overlay_items).toEqual(["overlay_scenes.user_id", "user-1"]);
    expect(owners.overlay_item_groups).toEqual(["overlay_scenes.user_id", "user-1"]);
    expect(owners.commands).toEqual(["channel_id", "100"]);
    expect(owners.discord_ticket_answers).toEqual(["discord_tickets.opener_discord_user_id", "300"]);
  });

  test("leaves the Discord tables out without a linked Discord", async () => {
    const { client, reads } = fakeClient({});
    await exportUserData(client, OWNER);
    expect(reads.map((read) => read.table)).not.toContain("discord_ticket_answers");
  });
});

describe("exportUserData: signing in", () => {
  const twitch = { email: "me@example.com", name: "Streamer", provider_id: "100", picture: "https://example.com/me.png", custom_claims: { description: "I play games" } };
  const discord = { email: "me@example.com", name: "streamer#0", provider_id: "300", picture: "https://example.com/me-too.png", custom_claims: { global_name: "Streamer" } };
  const at = { created_at: "2026-10-01T10:00:00Z", last_sign_in_at: "2026-10-02T10:00:00Z" };
  const user = {
    id: "user-1",
    email: "me@example.com",
    ...at,
    app_metadata: { provider: "twitch", providers: ["twitch", "discord"] },
    user_metadata: twitch,
    identities: [
      { id: "100", identity_id: "i1", user_id: "user-1", provider: "twitch", identity_data: twitch, ...at },
      { id: "300", identity_id: "i2", user_id: "user-1", provider: "discord", identity_data: discord, ...at },
    ],
    factors: [{ id: "f1", factor_type: "totp", totp: { secret: "factor-secret" } }],
  };

  test("holds what Twitch and Discord told us about the person", async () => {
    const { client } = fakeClient({}, "300", user);
    expect((await exportUserData(client, OWNER)).sign_in).toEqual({
      email: "me@example.com",
      ...at,
      last_sign_in_details: twitch,
      providers: ["twitch", "discord"],
      identities: [
        { provider: "twitch", ...at, details: twitch },
        { provider: "discord", ...at, details: discord },
      ],
    });
  });

  test("leaves out a Discord whose link isn't finished", async () => {
    const unfinished = { ...user.identities[1], id: "301", identity_data: { ...discord, link_finished: false } };
    const { client } = fakeClient({}, null, { ...user, identities: [...user.identities, unfinished] });
    expect((await exportUserData(client, OWNER)).sign_in).toMatchObject({ identities: [{ provider: "twitch" }, { provider: "discord", details: discord }] });
  });

  test("never holds a token, wherever one would sit", async () => {
    const leaky = { ...twitch, provider_token: "secret-1", custom_claims: { ...twitch.custom_claims, refresh_token: "secret-2" } };
    const { client } = fakeClient({}, null, { ...user, user_metadata: leaky, identities: [{ ...user.identities[0], identity_data: leaky }] });
    const { sign_in } = await exportUserData(client, OWNER);
    expect(JSON.stringify(sign_in)).not.toContain("secret-");
    expect(sign_in).toMatchObject({ last_sign_in_details: twitch, identities: [{ details: twitch }] });
  });
});
