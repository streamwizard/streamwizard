import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createTestClient, type TestRow } from "../../lib/test-client";
import type { Database } from "../../types/supabase";
import { toggleDefaultCommand } from "./commands";

const CHANNEL = "1001";
const OTHER_CHANNEL = "2002";
const UPTIME = "d0000000-0000-4000-8000-000000000001";
const DISCORD = "d0000000-0000-4000-8000-000000000002";

/** The in-memory client, plus the one insert toggleDefaultCommand makes. */
function commandsClient(rows: TestRow[]) {
  const tables = { commands: rows };
  const base = createTestClient(tables);
  const from = (table: "commands") => ({
    ...base.from(table),
    insert: async (row: TestRow) => {
      tables.commands.push(row);
      return { error: null };
    },
  });
  return { client: { from } as unknown as SupabaseClient<Database>, rows: () => tables.commands };
}

const row = (id: string, channel: string, command: string, enabled: boolean): TestRow => ({
  id,
  channel_id: channel,
  default_command_id: command,
  custom_command_id: null,
  enabled,
});

describe("toggleDefaultCommand", () => {
  test("changes the channel's row and adds none", async () => {
    const { client, rows } = commandsClient([row("a", CHANNEL, UPTIME, false), row("b", CHANNEL, DISCORD, false)]);
    await toggleDefaultCommand(client, CHANNEL, UPTIME, true);
    expect(rows()).toEqual([row("a", CHANNEL, UPTIME, true), row("b", CHANNEL, DISCORD, false)]);
  });

  test("gives every row of the same command the new state instead of adding another", async () => {
    const { client, rows } = commandsClient([
      row("a", CHANNEL, UPTIME, true),
      row("b", CHANNEL, UPTIME, false),
      row("c", CHANNEL, UPTIME, true),
    ]);
    await toggleDefaultCommand(client, CHANNEL, UPTIME, false);
    expect(rows()).toHaveLength(3);
    expect(rows().map((r) => r.enabled)).toEqual([false, false, false]);
  });

  test("adds one row when the channel has none for the command", async () => {
    const { client, rows } = commandsClient([row("a", CHANNEL, DISCORD, true)]);
    await toggleDefaultCommand(client, CHANNEL, UPTIME, true);
    expect(rows()).toEqual([
      row("a", CHANNEL, DISCORD, true),
      { channel_id: CHANNEL, default_command_id: UPTIME, enabled: true },
    ]);
  });

  test("leaves other channels' rows alone", async () => {
    const { client, rows } = commandsClient([row("a", OTHER_CHANNEL, UPTIME, true), row("b", CHANNEL, UPTIME, true)]);
    await toggleDefaultCommand(client, CHANNEL, UPTIME, false);
    expect(rows()).toEqual([row("a", OTHER_CHANNEL, UPTIME, true), row("b", CHANNEL, UPTIME, false)]);
  });

  test("throws when the update fails, without inserting", async () => {
    const dbError = { message: "boom" };
    let inserted = false;
    const chain = {
      update: () => chain,
      eq: () => chain,
      select: async () => ({ data: null, error: dbError }),
      insert: async () => {
        inserted = true;
        return { error: null };
      },
    };
    const client = { from: () => chain } as unknown as SupabaseClient<Database>;
    await expect(toggleDefaultCommand(client, CHANNEL, UPTIME, true)).rejects.toBe(dbError);
    expect(inserted).toBe(false);
  });
});
