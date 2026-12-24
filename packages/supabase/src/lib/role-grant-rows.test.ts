import { describe, expect, it } from "bun:test";
import { changeRoleGrant } from "./role-grant-rows";
import { createViewerTestClient } from "./viewer-test-client";

type Seen = Parameters<typeof changeRoleGrant>[1];
const row = () => ({ id: "a", state: "active", grant_days: 1, updated_at: "2027-03-01T12:00:00.000Z" });

describe("changeRoleGrant", () => {
  it("works from what is in the row now, not from what was seen", async () => {
    const seen = row() as unknown as Seen;
    const { client, tables } = createViewerTestClient({
      discord_role_grants: [{ ...row(), grant_days: 5, updated_at: "2027-03-01T12:00:01.000Z" }],
    });
    const changed = await changeRoleGrant(client, seen, ["active"], (grant) => ({ grant_days: grant.grant_days! + 7 }));
    expect(changed).toMatchObject({ grant_days: 12 });
    expect(tables.discord_role_grants?.[0]?.grant_days).toBe(12);
  });

  it("changes nothing once the grant is in another state, or gone", async () => {
    const seen = row() as unknown as Seen;
    const { client, tables } = createViewerTestClient({
      discord_role_grants: [{ ...row(), state: "done", updated_at: "2027-03-01T12:00:01.000Z" }],
    });
    expect(await changeRoleGrant(client, seen, ["active"], () => ({ grant_days: 9 }))).toBeNull();
    expect(tables.discord_role_grants?.[0]?.grant_days).toBe(1);

    const gone = createViewerTestClient({ discord_role_grants: [] });
    expect(await changeRoleGrant(gone.client, seen, ["active"], () => ({ grant_days: 9 }))).toBeNull();
  });

  it("gives up on a row that never stands still", async () => {
    const { client, tables } = createViewerTestClient({ discord_role_grants: [row()] });
    let changes = 0;
    const change = () => {
      tables.discord_role_grants![0]!.updated_at = `other-${++changes}`;
      return { grant_days: 9 };
    };
    await expect(changeRoleGrant(client, row() as unknown as Seen, ["active"], change)).rejects.toThrow(
      "kept changing",
    );
    expect(changes).toBe(5);
  });
});
