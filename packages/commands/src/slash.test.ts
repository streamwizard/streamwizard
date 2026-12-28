import { expect, test } from "bun:test";
import { slashCommands, toSlashCommand } from "./slash";
import { command } from "./test-support";

test("workflows and the bot's own names go first, then the oldest until the plan is full", () => {
  const [a, clips, vote, off, b, c] = [
    command({ names: ["a"] }),
    command({ names: ["clips"] }),
    command({ names: ["vote"] }),
    command({ names: ["off"], onDiscord: false }),
    command({ names: ["b"] }),
    command({ names: ["c"] }),
  ] as const;
  const { shown, without } = slashCommands([a, clips, vote, off, b, c], { taken: new Set(["vote"]), room: 2 });
  expect(shown).toEqual([a, b]);
  expect([...without]).toEqual([[clips.id, "reserved"], [vote.id, "workflow"], [c.id, "full"]]);
});

test("it takes text only when the command does something with it", () => {
  expect(toSlashCommand(command({ names: ["hi"] }))).toEqual({ type: 1, name: "hi", description: "The hi command", options: [] });
  expect(toSlashCommand(command({ names: ["hug"], answer: "{{ event.name }} hugs {{ event.text }}" })).options).toMatchObject([{ name: "text", required: false }]);
  expect(toSlashCommand(command({ names: ["hype"], answer: null, startsWorkflow: true, workflowId: "00000000-0000-4000-8000-000000000001" })).options).toMatchObject([{ name: "text", required: false }]);
  expect(toSlashCommand(command({ names: ["title"], builtin: "settitle", answer: null }))).toMatchObject({
    description: "Changes the stream title",
    options: [{ name: "text", description: "The new title", required: true, max_length: 500 }],
  });
});
