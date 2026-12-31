import { expect, test } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { type ChatCommandValues, saveChatCommand } from "./chat-commands";

const READ_AT = "2027-03-01T18:00:00.123456+00:00";
const NEWER = "2027-03-01T18:00:00.123789+00:00";
const values = { names: ["hype"], answer: "Hype!" } as ChatCommandValues;

/** Saves over the command of "me" that is now from `updated_at`, and gives it back as it is after that. */
async function save(updated_at: string, expected?: string | null, userId = "me"): Promise<[saved: unknown, row: TestRow]> {
  const row: TestRow = { id: "c1", user_id: "me", names: ["hypetrain"], updated_at };
  return [await saveChatCommand(createTestClient({ chat_commands: [row] }), userId, "c1", values, expected), row];
}

test("a command is saved over the version that was changed", async () => {
  const [saved, row] = await save(READ_AT, READ_AT);
  expect(saved).toEqual({ id: "c1", updatedAt: READ_AT });
  expect(row.names).toEqual(["hype"]);
});

test("one that was saved in between stays as it is", async () => {
  const [saved, row] = await save(NEWER, READ_AT);
  expect(saved).toBe("changed");
  expect(row.names).toEqual(["hypetrain"]);
});

test("without the version it is saved over anything", async () => {
  for (const expected of [undefined, null]) expect((await save(NEWER, expected))[1].names).toEqual(["hype"]);
});

test("one that isn't there, or is somebody else's, is gone", async () => {
  expect(await saveChatCommand(createTestClient({ chat_commands: [] }), "me", "c1", values, READ_AT)).toBe("gone");
  expect((await save(READ_AT, READ_AT, "somebody else"))[0]).toBe("gone");
});
