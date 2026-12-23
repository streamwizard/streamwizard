import { describe, expect, test } from "bun:test";
import { twitchRaid } from "../catalog/twitch";
import { previewTryIt } from "../try-it-preview";
import { definitionWithTrigger, insertStep, lostSteps, moveStep, removeStep, setIfFails, stepNeighbours } from "./edit";
import { nextNodeId } from "./graph";
import type { EdgeKind, WorkflowDefinition } from "./schema";
import { validateDefinition } from "./validate";
import { variablesBefore } from "./variables";

/* "If this step fails: Go another way": the step has two ways out, "It worked" and "It didn't work". */

const chat = (message: string) => ({ message, sendAs: "bot" });

/** first → clip → link ("It worked"), and sorry on "It didn't work". */
function workflow() {
  const first = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.send_chat", chat("Hi"));
  const clip = insertStep(first.definition, { from: first.nodeId, kind: "next" }, "twitch.create_clip");
  const link = insertStep(clip.definition, { from: clip.nodeId, kind: "next" }, "twitch.send_chat", chat(`{{ steps.${clip.nodeId}.clipUrl }}`));
  const plain = link.definition;
  const split = setIfFails(plain, clip.nodeId, "other_way");
  const sorry = insertStep(split, { from: clip.nodeId, kind: "failed" }, "twitch.send_chat", chat("No clip today"));
  return { plain, split, def: sorry.definition, first: first.nodeId, clip: clip.nodeId, link: link.nodeId, sorry: sorry.nodeId };
}

const typeAt = (def: WorkflowDefinition, from: string, kind: EdgeKind) => def.nodes.find((n) => n.id === nextNodeId(def, from, kind))?.type;
const valid = (def: WorkflowDefinition) => validateDefinition(def, { maxSteps: 20 }).issues;

describe("a step that goes another way when it doesn't work", () => {
  test("picking it keeps what follows and adds a way that ends", () => {
    const { split, clip, link } = workflow();
    expect(nextNodeId(split, clip, "next")).toBe(link);
    expect(typeAt(split, clip, "failed")).toBe("flow.end");
    expect(valid(split)).toEqual([]);
  });

  test("on the last step both ways get an End", () => {
    const { plain, link } = workflow();
    const split = setIfFails(plain, link, "other_way");
    expect([typeAt(split, link, "next"), typeAt(split, link, "failed")]).toEqual(["flow.end", "flow.end"]);
    expect(valid(split)).toEqual([]);
  });

  test("picking something else takes that way and its steps out", () => {
    const { plain, def, clip, sorry } = workflow();
    for (const choice of ["stop", "go_on"] as const) {
      const back = setIfFails(def, clip, choice);
      expect(lostSteps(def, back).map((n) => n.id)).toEqual([sorry]);
      expect(valid(back)).toEqual([]);
    }
    expect(setIfFails(def, clip, "stop")).toEqual(plain);
  });

  test("steps on that way can't use its values; the others can", () => {
    const { def, clip, first, link, sorry } = workflow();
    const from = (id: string) => new Set(variablesBefore(def, id).map((v) => v.nodeId));
    expect(from(link).has(clip)).toBe(true);
    expect(from(sorry).has(clip)).toBe(false);
    expect(from(sorry).has(first)).toBe(true);
    const wrong = { ...def, nodes: def.nodes.map((n) => (n.id === sorry ? { ...n, config: chat(`{{ steps.${clip}.clipUrl }}`) } : n)) };
    expect(valid(wrong).map((i) => i.nodeId)).toEqual([sorry]);
  });

  test("moving it takes that way along, and only that", () => {
    const { def, first, clip, link, sorry } = workflow();
    const { up, down } = stepNeighbours(def, clip);
    const above = up && moveStep(def, clip, up);
    expect(above && [nextNodeId(above, "trigger", "next"), nextNodeId(above, clip, "next"), nextNodeId(above, first, "next"), nextNodeId(above, clip, "failed")]).toEqual([clip, first, link, sorry]);
    // To the end of the line: "It worked" has nothing after it, so it ends.
    const below = down && moveStep(def, clip, down);
    expect(below && [nextNodeId(below, first, "next"), nextNodeId(below, link, "next"), nextNodeId(below, clip, "failed")]).toEqual([link, clip, sorry]);
    expect(below && typeAt(below, clip, "next")).toBe("flow.end");
    // Not into its own way.
    expect(moveStep(def, clip, { from: sorry, kind: "next" })).toBe(def);
  });

  test("removing it keeps what follows and drops that way", () => {
    const { def, first, clip, link, sorry } = workflow();
    const removed = removeStep(def, clip);
    expect(nextNodeId(removed, first, "next")).toBe(link);
    expect(lostSteps(def, removed, clip).map((n) => n.id)).toEqual([sorry]);
  });

  test("a test shows both ways, and says which steps are for when it doesn't work", () => {
    const { def } = workflow();
    expect(previewTryIt(def, twitchRaid, twitchRaid.sample).map((a) => [a.step, a.when])).toEqual([
      ["Send chat message", []],
      ["Create a clip", []],
      ["Send chat message", []],
      ["Send chat message", ["Create a clip: It didn't work"]],
    ]);
  });

  test("a step that a test leaves out counts as if it worked", () => {
    const shoutout = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.shoutout", { userId: "{{ event.from.id }}" });
    const split = setIfFails(shoutout.definition, shoutout.nodeId, "other_way");
    const { definition } = insertStep(split, { from: shoutout.nodeId, kind: "failed" }, "twitch.send_chat", chat("Oops"));
    expect(previewTryIt(definition, twitchRaid, twitchRaid.sample).map((a) => a.step)).toEqual(["Give a shoutout"]);
  });

  test("only for steps that can fail", () => {
    const wait = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "flow.wait", { seconds: 5 });
    expect(setIfFails(wait.definition, wait.nodeId, "other_way").edges).toEqual(wait.definition.edges);
  });
});
