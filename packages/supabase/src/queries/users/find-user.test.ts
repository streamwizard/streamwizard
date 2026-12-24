import { expect, test } from "bun:test";
import { createAnsweringClient, createTestClient } from "../../lib/test-client";
import { findUsersByNameOrEmail } from "./find-user";

const client = createTestClient({
  users: [
    { id: "a", name: "streamer_a", email: "a@example.test" },
    { id: "b", name: "same", email: "b@example.test" },
    { id: "c", name: "same", email: "c@example.test" },
    { id: "d", name: "same", email: "d@example.test" },
  ],
});
const ids = async (text: string) => (await findUsersByNameOrEmail(client, text)).map((user) => user.id);

test("finds by exact name, or by address when it has an @", async () => {
  expect(await ids("streamer_a")).toEqual(["a"]);
  expect(await ids("b@example.test")).toEqual(["b"]);
  expect(await ids("streamer")).toEqual([]);
});

test("two at most for a name that more accounts have", async () => {
  expect(await ids("same")).toEqual(["b", "c"]);
});

test("throws on an error", async () => {
  const { client: failing } = createAnsweringClient([{ error: { code: "08006" } }]);
  await expect(findUsersByNameOrEmail(failing, "streamer_a")).rejects.toMatchObject({ code: "08006" });
});
