import { expect, test } from "bun:test";
import { type WorkflowPhoneCommand, WorkflowPhoneCommandSchema } from "@repo/schemas/workflow-phone";
import { listSteps } from "@repo/workflows/catalog/registry";
import type { ActionDef } from "@repo/workflows/catalog/types";
import { getHandler } from "../registry";
import { ctx, scope, servicesWith } from "../twitch/test-kit";
import type { OverlayDelivery, StepResult } from "../types";

// The photo step waits for its photo, so the executor runs it (runs/photo.test.ts).
const steps = (listSteps({ provider: "phone" }) as ActionDef[]).filter((step) => step.type !== "phone.snapshot");

async function run(type: string, config: Record<string, unknown> = {}, delivery: OverlayDelivery = "delivered", event: object = scope.event): Promise<{ result: StepResult; sent: WorkflowPhoneCommand[] }> {
  const sent: WorkflowPhoneCommand[] = [];
  const services = {
    ...servicesWith({}),
    phone: async (userId: string, command: WorkflowPhoneCommand) => {
      expect(userId).toBe(ctx.userId);
      sent.push(command);
      return delivery;
    },
  };
  const step = steps.find((s) => s.type === type)!;
  return { result: await getHandler(type)!.run({ config: step.config.parse(config), scope: { ...scope, event }, ctx, services }), sent };
}

test("every choice of every phone step is a command the phone knows", async () => {
  expect(steps.length).toBe(9);
  for (const step of steps) {
    const texts = Object.fromEntries(step.fields.filter((f) => f.input === "template").map((f) => [f.key, "Hi"]));
    const configs = step.fields.flatMap((field) => (field.options ?? []).map((option) => ({ ...texts, [field.key]: option.value })));
    for (const config of [texts, ...configs]) {
      const { sent, result } = await run(step.type, config);
      expect([step.type, config, WorkflowPhoneCommandSchema.safeParse(sent[0]).success]).toEqual([step.type, config, true]);
      expect(result).toEqual({ ok: true, message: "Sent to your phone" });
      expect(sent[0]!.id).toBe(ctx.idempotencyKey);
      expect(step.summary(step.config.parse(config) as never)).not.toContain("undefined");
    }
  }
});

test("a message has the event's values in it, and an empty one isn't sent", async () => {
  const { sent } = await run("phone.show_message", { text: "{{ event.from.name }} is here" });
  expect(sent).toEqual([{ id: "x", command: "message", text: "SampleViewer is here", seconds: 10, buzz: true }]);
  for (const type of ["phone.show_message", "phone.say"]) {
    const empty = await run(type, { text: "{{ event.from.name }}" }, "delivered", { ...scope.event, from: { name: "" } });
    expect([type, empty.sent, "skip" in empty.result]).toEqual([type, [], true]);
  }
});

test("the time to change it back goes along in seconds", async () => {
  expect((await run("phone.microphone", { backAfter: "30" })).sent[0]).toEqual({ id: "x", command: "microphone", action: "mute", backAfter: 30 });
  expect((await run("phone.zoom", { zoom: "wide" })).sent[0]).toEqual({ id: "x", command: "zoom", zoom: 0.5, backAfter: 0 });
  // Blinking ends by itself, whatever an earlier choice left behind.
  expect((await run("phone.flashlight", { action: "blink", backAfter: "30" })).sent[0]).toMatchObject({ backAfter: 0 });
});

test("a phone that isn't there skips the step, and nothing is tried again", async () => {
  expect((await run("phone.alert", {}, "not_open")).result).toEqual({ skip: "Your phone wasn't listening. Open the live view in the StreamWizard Live app." });
  expect((await run("phone.alert", {}, "unavailable")).result).toEqual({ skip: "Couldn't reach your phone." });
});
