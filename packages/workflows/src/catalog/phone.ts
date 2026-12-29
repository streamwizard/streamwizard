import { z } from "zod";
import { PHONE_MESSAGE_MAX_SECONDS } from "@repo/schemas/workflow-phone";
import { formatSeconds } from "./flow";
import { defineAction, type FieldDef, type StepDef } from "./types";
import { ways } from "./ways";

/**
 * Actions on the streamer's own phone, in the StreamWizard Live app. The
 * engine sends a `workflow.phone` command (`@repo/schemas/workflow-phone`)
 * through ws-server; the phone gets it while its live view is open or while it
 * streams.
 */

const COMMON = { kind: "action", provider: "phone" } as const;

const BACK_AFTER_SECONDS = ["5", "10", "15", "30", "60", "120", "300"] as const;
const backAfter = z.enum(["never", ...BACK_AFTER_SECONDS]).default("never");

/** The seconds in a step's "Change it back" setting; 0 for "Leave it". */
export function backAfterSeconds(value: z.infer<typeof backAfter>): number {
  return value === "never" ? 0 : Number(value);
}

function backAfterField(showWhen?: FieldDef["showWhen"]): FieldDef {
  return {
    key: "backAfter",
    label: "Change it back?",
    input: "select",
    options: [
      { value: "never", label: "No, leave it like that" },
      ...BACK_AFTER_SECONDS.map((seconds) => ({ value: seconds, label: `After ${formatSeconds(Number(seconds))}` })),
    ],
    help: "Your phone does this by itself, unless you changed it by hand first.",
    ...(showWhen ? { showWhen } : {}),
  };
}

/** " for 30 seconds" after a summary, or nothing. */
function forAWhile(value: z.infer<typeof backAfter>): string {
  return value === "never" ? "" : ` for ${formatSeconds(Number(value))}`;
}

export const phoneShowMessage = defineAction({
  ...COMMON,
  type: "phone.show_message",
  label: "Show a message on my phone",
  icon: "message-square-text",
  help: "Shows big text on your phone. Only you see it, your viewers don't.",
  config: z.object({
    text: z.string().trim().min(1).max(500),
    seconds: z.number().int().min(3).max(PHONE_MESSAGE_MAX_SECONDS).default(10),
    buzz: z.boolean().default(true),
  }),
  fields: [
    { key: "text", label: "Message", input: "template", placeholder: "Time to drink some water!" },
    { key: "buzz", label: "Let my phone buzz too", input: "boolean" },
    { key: "seconds", label: `How many seconds (3 to ${PHONE_MESSAGE_MAX_SECONDS})`, input: "number", min: 3, max: PHONE_MESSAGE_MAX_SECONDS, advanced: true },
  ],
  summary: (c) => `On my phone: ${c.text}`,
});

export const phoneSay = defineAction({
  ...COMMON,
  type: "phone.say",
  label: "Read text out loud on my phone",
  icon: "volume-2",
  help: "Your phone says the text, in your earbuds when you wear them. Without earbuds your viewers can hear it through your mic.",
  config: z.object({ text: z.string().trim().min(1).max(300) }),
  fields: [{ key: "text", label: "What should it say?", input: "template" }],
  summary: (c) => `Say: ${c.text}`,
});

export const phoneAlert = defineAction({
  ...COMMON,
  type: "phone.alert",
  label: "Buzz or beep my phone",
  icon: "bell-ring",
  help: "Gets your attention when you aren't looking at your phone.",
  config: z.object({ how: z.enum(["buzz", "sound", "both"]).default("both") }),
  fields: [
    {
      key: "how",
      label: "What should it do?",
      input: "select",
      options: [
        { value: "both", label: "Buzz and beep" },
        { value: "buzz", label: "Only buzz" },
        { value: "sound", label: "Only beep" },
      ],
    },
  ],
  summary: (c) => ({ both: "Buzz and beep", buzz: "Buzz", sound: "Beep" })[c.how],
});

export const phoneFlashlight = defineAction({
  ...COMMON,
  type: "phone.flashlight",
  label: "Use my phone's flashlight",
  icon: "flashlight",
  help: "Works while you film with the back camera.",
  config: z.object({ action: z.enum(["on", "off", "toggle", "blink"]).default("on"), backAfter }),
  fields: [
    {
      key: "action",
      label: "What should happen?",
      input: "select",
      options: [
        { value: "on", label: "Turn it on" },
        { value: "off", label: "Turn it off" },
        { value: "toggle", label: "Switch: on when it's off, off when it's on" },
        { value: "blink", label: "Blink a few times" },
      ],
    },
    backAfterField({ key: "action", in: ["on", "off", "toggle"] }),
  ],
  summary: (c) => (c.action === "blink" ? "Blink the flashlight" : `${{ on: "Flashlight on", off: "Flashlight off", toggle: "Flashlight on or off" }[c.action]}${forAWhile(c.backAfter)}`),
});

export const phoneCamera = defineAction({
  ...COMMON,
  type: "phone.camera",
  label: "Switch my phone's camera",
  icon: "switch-camera",
  help: "Changes between the camera on the front and the one on the back. With two cameras on stream, it swaps which one is big.",
  config: z.object({ to: z.enum(["other", "front", "back"]).default("other"), backAfter }),
  fields: [
    {
      key: "to",
      label: "Which camera?",
      input: "select",
      options: [
        { value: "other", label: "The other one" },
        { value: "front", label: "Front: it shows me" },
        { value: "back", label: "Back: it shows what I see" },
      ],
    },
    backAfterField(),
  ],
  askBeforeTest: true,
  summary: (c) => `${{ other: "The other camera", front: "Front camera", back: "Back camera" }[c.to]}${forAWhile(c.backAfter)}`,
});

/** What each choice of "How close?" means for the camera; 1 is its normal view. */
export const PHONE_ZOOMS = { wide: 0.5, normal: 1, "2x": 2, "3x": 3, "5x": 5, "10x": 10 } as const;

export const phoneZoom = defineAction({
  ...COMMON,
  type: "phone.zoom",
  label: "Zoom my phone's camera",
  icon: "zoom-in",
  help: "When your camera can't go that far, it goes as far as it can.",
  config: z.object({ zoom: z.enum(["wide", "normal", "2x", "3x", "5x", "10x"]).default("2x"), backAfter }),
  fields: [
    {
      key: "zoom",
      label: "How close?",
      input: "select",
      options: [
        { value: "wide", label: "Wide: show more around me" },
        { value: "normal", label: "Normal" },
        { value: "2x", label: "2x closer" },
        { value: "3x", label: "3x closer" },
        { value: "5x", label: "5x closer" },
        { value: "10x", label: "10x closer" },
      ],
    },
    backAfterField(),
  ],
  askBeforeTest: true,
  summary: (c) => `${{ wide: "Zoom out wide", normal: "Normal zoom" }[c.zoom as string] ?? `Zoom in ${c.zoom}`}${forAWhile(c.backAfter)}`,
});

export const phoneMicrophone = defineAction({
  ...COMMON,
  type: "phone.microphone",
  label: "Mute my phone's mic",
  icon: "mic-off",
  help: "Mutes or unmutes the mic you stream with. It never unmutes while your privacy screen is on.",
  config: z.object({ action: z.enum(["mute", "unmute", "toggle"]).default("mute"), backAfter }),
  fields: [
    {
      key: "action",
      label: "What should happen?",
      input: "select",
      options: [
        { value: "mute", label: "Mute it" },
        { value: "unmute", label: "Unmute it" },
        { value: "toggle", label: "Switch: mute when it's on, unmute when it's muted" },
      ],
    },
    backAfterField(),
  ],
  askBeforeTest: true,
  summary: (c) => `${{ mute: "Mute my mic", unmute: "Unmute my mic", toggle: "Mute or unmute my mic" }[c.action]}${forAWhile(c.backAfter)}`,
});

export const phoneCover = defineAction({
  ...COMMON,
  type: "phone.cover",
  label: "Hide my phone's camera",
  icon: "eye-off",
  help: "Viewers see a card instead of your camera, and your mic is muted. A workflow can turn the privacy screen on, but only you can turn it off, on your phone.",
  config: z.object({ show: z.enum(["privacy", "starting_soon", "camera"]).default("privacy") }),
  fields: [
    {
      key: "show",
      label: "What should viewers see?",
      input: "select",
      options: [
        { value: "privacy", label: "The privacy screen" },
        { value: "starting_soon", label: "\"Starting soon\"" },
        { value: "camera", label: "My camera again, after \"Starting soon\"" },
      ],
    },
  ],
  askBeforeTest: true,
  summary: (c) => ({ privacy: "Privacy screen on", starting_soon: "Show \"Starting soon\"", camera: "Show my camera again" })[c.show],
});

export const phoneSecondCamera = defineAction({
  ...COMMON,
  type: "phone.second_camera",
  label: "Show two cameras",
  icon: "picture-in-picture-2",
  help: "Puts your front and back camera on stream together. Not every phone can do this.",
  config: z.object({ action: z.enum(["on", "off", "swap"]).default("on") }),
  fields: [
    {
      key: "action",
      label: "What should happen?",
      input: "select",
      options: [
        { value: "on", label: "Show the second camera" },
        { value: "off", label: "Hide the second camera" },
        { value: "swap", label: "Swap the big one and the small one" },
      ],
    },
  ],
  askBeforeTest: true,
  summary: (c) => ({ on: "Second camera on", off: "Second camera off", swap: "Swap the two cameras" })[c.action],
});

export const phoneSnapshot = defineAction({
  ...COMMON,
  type: "phone.snapshot",
  label: "Take a photo of my stream",
  icon: "camera",
  help: "Takes a photo with your phone's camera and keeps it in your media. The next steps can use it, like a Discord message. Browser sources aren't in the photo. Works while your phone is live.",
  config: z.object({
    countdown: z.enum(["0", "3", "5", "10"]).default("3"),
    show: z.enum(["me", "viewers"]).default("me"),
    sound: z.boolean().default(false),
    buzz: z.boolean().default(true),
    keep: z.boolean().default(false),
  }),
  fields: [
    {
      key: "countdown",
      label: "Count down first?",
      input: "select",
      options: [
        { value: "0", label: "No, take it right away" },
        { value: "3", label: "Yes: 3, 2, 1" },
        { value: "5", label: "Yes, from 5" },
        { value: "10", label: "Yes, from 10" },
      ],
    },
    {
      key: "show",
      label: "Who sees the countdown?",
      input: "select",
      options: [
        { value: "me", label: "Only me, on my phone" },
        { value: "viewers", label: "Me and my viewers" },
      ],
      help: "The numbers are never in the photo.",
      showWhen: { key: "countdown", in: ["3", "5", "10"] },
    },
    {
      key: "sound",
      label: "Let my phone make a sound",
      input: "boolean",
      help: "A beep on every number and a click when the photo is taken. Your viewers can hear it too, through your microphone.",
    },
    { key: "buzz", label: "Let my phone buzz", input: "boolean", help: "On every number, and when the photo is taken." },
    { key: "keep", label: "Save it on my phone too", input: "boolean" },
  ],
  outputs: [{ key: "url", label: "The photo", type: "string", picture: true }],
  branches: ways({ done: "Photo taken", missing: "No photo" }),
  summary: (c) => (c.countdown === "0" ? "Take a photo of my stream" : `Count down from ${c.countdown}, then take a photo`),
});

export const PHONE_STEPS: readonly StepDef[] = [phoneShowMessage, phoneSay, phoneAlert, phoneMicrophone, phoneCover, phoneCamera, phoneZoom, phoneSecondCamera, phoneFlashlight, phoneSnapshot];
