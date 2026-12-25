import { afterEach, expect, it, setSystemTime } from "bun:test";
import { createServerTestClient } from "../../../lib/server-test-client";
import { clearProblems, reportProblem } from "./problems";

afterEach(() => void setSystemTime());

const problem = (feature: string, code: string, subjectId = "", guildId = "one") => ({
  guild_id: guildId,
  feature,
  code,
  subject_id: subjectId,
});

it("keeps one row for a problem that is still there, without touching when it began", async () => {
  const { client, tables } = createServerTestClient({
    discord_server_problems: [
      { ...problem("alerts", "missing_permission", "t1"), detail: "Old", first_seen_at: "2027-01-01T00:00:00.000Z", last_seen_at: "2027-01-01T00:00:00.000Z" },
    ],
  });
  setSystemTime(new Date("2027-02-01T00:00:00.000Z"));
  await reportProblem(client, { guildId: "one", feature: "alerts", code: "missing_permission", subjectId: "t1", detail: "New" });
  expect(tables.discord_server_problems).toEqual([
    {
      ...problem("alerts", "missing_permission", "t1"),
      detail: "New",
      first_seen_at: "2027-01-01T00:00:00.000Z",
      last_seen_at: "2027-02-01T00:00:00.000Z",
    },
  ]);
  await reportProblem(client, { guildId: "one", feature: "alerts", code: "missing_permission", detail: "New" });
  expect(tables.discord_server_problems).toHaveLength(2);
});

it("clears one subject, one code or a whole feature, in one server", async () => {
  const setUp = () =>
    createServerTestClient({
      discord_server_problems: [
        problem("alerts", "missing_permission", "t1"),
        problem("alerts", "unknown_channel", "t1"),
        problem("alerts", "missing_permission", "t2"),
        problem("clips", "missing_permission", "t1"),
        problem("alerts", "missing_permission", "t1", "other"),
      ],
    });
  const left = async (clear: Omit<Parameters<typeof clearProblems>[1], "guildId" | "feature">) => {
    const { client, tables } = setUp();
    await clearProblems(client, { guildId: "one", feature: "alerts", ...clear });
    return tables.discord_server_problems?.map((row) => `${row.guild_id} ${row.feature} ${row.code} ${row.subject_id}`);
  };
  const others = ["one clips missing_permission t1", "other alerts missing_permission t1"];
  expect(await left({})).toEqual(others);
  expect(await left({ subjectId: "t1" })).toEqual(["one alerts missing_permission t2", ...others]);
  expect(await left({ subjectId: "t1", code: "unknown_channel" })).toEqual([
    "one alerts missing_permission t1",
    "one alerts missing_permission t2",
    ...others,
  ]);
});
