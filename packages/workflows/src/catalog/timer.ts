import { TIMER_LIMITS } from "@repo/schemas/chat-timers";
import { z } from "zod";
import { defineAction, type StepDef } from "./types";
import { ways } from "./ways";

/**
 * Timers: messages the bot says in Twitch chat by itself, set on the Timers tab
 * of the Commands page. The engine posts them outside of any workflow; this
 * only switches one on or off.
 */

export const timerSwitch = defineAction({
  type: "timer.switch",
  kind: "action",
  provider: "timer",
  label: "Switch a timer on or off",
  icon: "timer",
  help: "Switches one of your timers on or off by its name.",
  config: z.object({ name: z.string().trim().min(1).max(200), to: z.enum(["on", "off"]).default("on") }),
  fields: [
    { key: "name", label: "Name of the timer", input: "template", placeholder: "Discord", help: `At most ${TIMER_LIMITS.name} characters, like on the Timers tab.` },
    {
      key: "to",
      label: "Switch it",
      input: "select",
      options: [
        { value: "on", label: "On" },
        { value: "off", label: "Off" },
      ],
    },
  ],
  outputs: [{ key: "name", label: "Name of the timer", type: "string" }],
  branches: ways({ done: "Switched", missing: "Doesn't exist" }),
  skippedInTest: "Your timers don't change in a test run.",
  summary: (c) => `Switch timer ${c.name} ${c.to}`,
});

export const TIMER_STEPS: readonly StepDef[] = [timerSwitch];
