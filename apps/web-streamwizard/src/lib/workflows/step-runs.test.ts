import { expect, test } from "bun:test";
import { discordMemberJoined } from "@repo/workflows/catalog/discord-triggers";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { listVariables } from "@repo/workflows/definition/variables";
import { toStepRuns } from "./step-runs";

const def = (() => {
  const base = definitionWithTrigger("twitch.raid");
  return insertStep(base, { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "hi", sendAs: "bot" });
})();
const variables = listVariables(def.definition);

test("a step's runs list what it gave by label, with its note; bad stored detail is ignored", () => {
  const runs = toStepRuns(
    [
      {
        id: "r1",
        is_test: true,
        status: "succeeded",
        started_at: "2026-12-17T20:00:00.000Z",
        workflow_run_steps: [{ seq: 2, outcome: "ok", message: "Sent", detail: { outputs: { messageId: "m-1" } }, at: "2026-12-17T20:00:01.000Z" }],
      },
      {
        id: "r2",
        is_test: false,
        status: "succeeded",
        started_at: "2026-12-17T19:00:00.000Z",
        workflow_run_steps: [{ seq: 2, outcome: "skipped", message: "Nope", detail: { outputs: "not an object" }, at: "2026-12-17T19:00:01.000Z" }],
      },
    ],
    { nodeId: def.nodeId },
    variables,
  );
  expect(runs[0]?.lines[0]?.values).toEqual([{ label: "Sent message id", value: "m-1" }]);
  expect(runs[1]?.lines[0]?.values).toEqual([]);
  expect(runs[1]?.isTest).toBe(false);
});

test("the trigger's runs show the event's values, hidden ones left out", () => {
  const runs = toStepRuns(
    [{ id: "r1", is_test: false, status: "succeeded", started_at: "2026-12-17T20:00:00.000Z", trigger_event: { ...twitchRaid.sample, data: { from: { id: "1", login: "bot", name: "Bot" }, viewers: 7 } } }],
    { nodeId: "trigger", trigger: twitchRaid },
    variables,
  );
  expect(runs[0]?.lines[0]?.values).toEqual([
    { label: "Raider's name", value: "Bot" },
    { label: "Viewer count", value: "7" },
  ]);
});

test("a Discord member's roles are listed by name, with the days as they were when it ran", () => {
  const { sample } = discordMemberJoined;
  const member = { id: "200000000000000001", name: "Mia", roles: [{ id: "400000000000000001", name: "VIP" }, { id: "400000000000000002", name: "Mod" }], joinedAt: "2026-12-10T20:00:00.000Z" };
  const runs = toStepRuns(
    [{ id: "r1", is_test: false, status: "succeeded", started_at: "2026-12-17T20:00:00.000Z", trigger_event: { ...sample, data: { ...sample.data, member } } }],
    { nodeId: "trigger", trigger: discordMemberJoined },
    listVariables(definitionWithTrigger("discord.member_joined")),
  );
  const values = Object.fromEntries((runs[0]?.lines[0]?.values ?? []).map(({ label, value }) => [label, value]));
  expect(values).toMatchObject({ Roles: "VIP, Mod", "Has been here for (days)": "7", "Is boosting": "(empty)" });
});
