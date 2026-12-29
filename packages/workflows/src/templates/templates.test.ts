import { describe, expect, test } from "bun:test";
import { choosePath, type WorkflowPath } from "../conditions/paths";
import { validateDefinition } from "../definition/validate";
import { valueKey } from "../catalog/state";
import { savedValuesUsed } from "../try-it-preview";
import { resolveTemplate } from "../variables/resolve";
import { READY_MADE, READY_MADE_IDS } from "./ready-made";
import { getTemplate, WORKFLOW_TEMPLATES } from "./templates";

const PLAYER = "0f6b7a52-3c1d-4e8f-9a2b-6c5d4e3f2a1b";

describe("workflow templates", () => {
  test("slugs are unique", () => {
    expect(new Set(WORKFLOW_TEMPLATES.map((t) => t.slug)).size).toBe(WORKFLOW_TEMPLATES.length);
    expect(getTemplate("thank-raiders")?.name).toBe("Thank raiders");
  });

  test("every template is valid once it has a player", () => {
    for (const template of WORKFLOW_TEMPLATES.filter((t) => !t.needsMedia)) {
      const result = validateDefinition(template.build({ overlayItemId: PLAYER }), { maxSteps: 20 });
      expect({ slug: template.slug, issues: result.issues }).toEqual({ slug: template.slug, issues: [] });
    }
  });

  test("a template lists every saved value its steps use", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const keys = (scope: string) => (template.values ?? []).filter((v) => v.scope === scope).map((v) => valueKey(v.name));
      expect({ slug: template.slug, ...savedValuesUsed(template.build({ overlayItemId: PLAYER })) }).toEqual({
        slug: template.slug,
        channel: keys("channel"),
        viewer: keys("viewer"),
      });
    }
  });

  test("a template has a command exactly when a command starts it", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const trigger = template.build({ overlayItemId: PLAYER }).nodes[0]?.type;
      expect({ slug: template.slug, hasCommand: template.command !== undefined }).toEqual({ slug: template.slug, hasCommand: trigger === "command.used" });
      expect(trigger).not.toBe("twitch.chat_message");
    }
  });

  test("a template with a file to pick says so on that step", () => {
    const template = getTemplate("channel-point-sound");
    const result = validateDefinition(template!.build({ overlayItemId: PLAYER }), { maxSteps: 20 });
    expect(result.issues.map((i) => i.nodeId)).toEqual(["sound"]);
    expect(result.issues[0]?.message).toContain("Pick a sound.");
  });

  test("without a player, only the overlay steps need a setting", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const def = template.build({ overlayItemId: null });
      const result = validateDefinition(def, { maxSteps: 20 });
      const flagged = result.issues.map((i) => def.nodes.find((n) => n.id === i.nodeId)?.type);
      expect(result.ok).toBe(!template.needsOverlayPlayer);
      for (const type of flagged) expect(type?.startsWith("overlay.")).toBe(true);
    }
  });
});

describe("ready-made commands", () => {
  test("each one is valid as it is, and starts with its command", () => {
    for (const id of READY_MADE_IDS) {
      const { slug, command, build } = READY_MADE[id];
      const definition = build({ overlayItemId: null });
      expect({ id, slug, name: command.name, trigger: definition.nodes[0]?.type }).toEqual({ id, slug: id, name: id, trigger: "command.used" });
      expect({ id, issues: validateDefinition(definition, { maxSteps: 20 }).issues }).toEqual({ id, issues: [] });
    }
  });

  test("!quote says all of it, with the game only when there is one", () => {
    const { nodes } = READY_MADE.quote.build({ overlayItemId: null });
    const { message } = nodes.find((node) => node.id === "done")!.config as { message: string };
    const say = (gameAndDate: string) => resolveTemplate(message, { event: {}, steps: { first: { number: 12, text: "I'm not lost", gameAndDate } } });
    expect(say("Minecraft | 29 Dec 2026")).toBe(`#12: "I'm not lost" | Minecraft | 29 Dec 2026`);
    expect(say("29 Dec 2026")).toBe(`#12: "I'm not lost" | 29 Dec 2026`);
    expect(READY_MADE_IDS.filter((id) => READY_MADE[id].command.onDiscord)).toEqual(["quote"]);
  });

  /** The step a command of several words goes to. */
  const goesTo = (id: "cmd" | "timer" | "setqueue", text: string) => {
    const { nodes, edges } = READY_MADE[id].build({ overlayItemId: null });
    const { paths } = nodes.find((node) => node.type === "flow.choose_path")!.config as { paths: WorkflowPath[] };
    const [firstWord, secondWord = "", afterSecondWord = ""] = text.split(" ");
    const { kind } = choosePath(paths, { event: { firstWord, secondWord, afterSecondWord } });
    return nodes.find((node) => node.id === edges.find((edge) => edge.from === "choose" && edge.kind === kind)?.to);
  };

  test("!cmd takes the path of its first word, and explains itself for any other", () => {
    expect(["add !a hi", "Edit !a hi", "REMOVE !a"].map((text) => goesTo("cmd", text)?.type)).toEqual(["command.add", "command.edit", "command.remove"]);
    for (const text of ["", "add", "add !a", "edit !a", "remove", "rename !a hi"]) expect({ text, to: goesTo("cmd", text)?.type }).toEqual({ text, to: "command.answer" });
  });

  test("!timer switches the one they name, also with a name of more words", () => {
    expect(goesTo("timer", "on Discord")).toMatchObject({ type: "timer.switch", config: { to: "on" } });
    const { config } = goesTo("timer", "OFF Discord link")!;
    expect(config).toMatchObject({ to: "off" });
    const event = { secondWord: "Discord", afterSecondWord: "link" };
    expect(resolveTemplate((config as { name: string }).name, { event })).toBe("Discord link");
    expect(resolveTemplate((config as { name: string }).name, { event: { ...event, afterSecondWord: "" } })).toBe("Discord");
    for (const text of ["", "on", "off", "Discord"]) expect({ text, to: goesTo("timer", text)?.type }).toEqual({ text, to: "command.answer" });
  });

  test("!setqueue does what its first word says, and explains itself for any other", () => {
    expect(["open", "CLOSE now", "empty"].map((text) => goesTo("setqueue", text))).toMatchObject([
      { type: "queue.open", config: { to: "open" } },
      { type: "queue.open", config: { to: "close" } },
      { type: "queue.empty" },
    ]);
    for (const text of ["", "clear"]) expect({ text, to: goesTo("setqueue", text)?.type }).toEqual({ text, to: "command.answer" });
  });
});
