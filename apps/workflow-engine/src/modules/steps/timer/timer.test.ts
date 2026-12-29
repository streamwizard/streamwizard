import { expect, test } from "bun:test";
import { ctx, servicesWith } from "../twitch/test-kit";
import { timerSwitchHandler } from "./timer";

test("switches the timer they name, and says so when there is none", async () => {
  const asked: unknown[] = [];
  const run = (typed: string, to: "on" | "off") =>
    timerSwitchHandler.run({
      config: { name: "{{ event.text }}", to },
      scope: { event: { text: typed } },
      ctx,
      services: { ...servicesWith({}), switchTimer: async (_user, name, on) => (asked.push([name, on]), name.toLowerCase() === "discord link" ? "Discord link" : null) },
    });
  expect(await run("discord   LINK", "off")).toMatchObject({ way: "path:done", outputs: { name: "Discord link" } });
  expect(await run("Socials", "on")).toMatchObject({ way: "path:missing", outputs: { name: "Socials" } });
  expect(await run(" ", "on")).toMatchObject({ way: "path:missing" });
  expect(asked).toEqual([
    ["discord LINK", false],
    ["Socials", true],
  ]);
});
