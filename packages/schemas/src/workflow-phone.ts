import { z } from "zod";

/**
 * What the workflow engine sends to the StreamWizard Live phone app (ws-server
 * `/internal/broadcast`, type `workflow.phone`). Every phone of the user that
 * has the live view open, or is streaming, does it. The app reads this in
 * `phone/PhoneCommands.kt` and leaves out a command it doesn't know, so a new
 * one here needs no new app version to be safe.
 */

export const WORKFLOW_PHONE_EVENT = "workflow.phone" as const;

/** Longest a message stays on the screen. */
export const PHONE_MESSAGE_MAX_SECONDS = 60;
/** Longest a change can last before the phone puts it back. */
export const PHONE_BACK_AFTER_MAX_SECONDS = 600;

/** Longest countdown before a photo. */
export const PHONE_PHOTO_COUNTDOWN_MAX_SECONDS = 10;

/** The same on every try of a step, so the phone does it once. */
const base = { id: z.string().min(1).max(200) };

/** The phone puts back what it was after this many seconds; 0 leaves it. It does that itself, so a lost connection can't leave somebody muted. */
const backAfter = z.number().int().min(0).max(PHONE_BACK_AFTER_MAX_SECONDS);

export const WorkflowPhoneCommandSchema = z.discriminatedUnion("command", [
  z.object({ ...base, command: z.literal("message"), text: z.string().min(1).max(500), seconds: z.number().int().min(1).max(PHONE_MESSAGE_MAX_SECONDS), buzz: z.boolean() }),
  /** Read out loud. */
  z.object({ ...base, command: z.literal("say"), text: z.string().min(1).max(500) }),
  z.object({ ...base, command: z.literal("alert"), how: z.enum(["buzz", "sound", "both"]) }),
  z.object({ ...base, command: z.literal("flashlight"), action: z.enum(["on", "off", "toggle", "blink"]), backAfter }),
  z.object({ ...base, command: z.literal("camera"), to: z.enum(["front", "back", "other"]), backAfter }),
  /** 1 is the camera's normal view. The phone stops at what its camera can. */
  z.object({ ...base, command: z.literal("zoom"), zoom: z.number().min(0.1).max(100), backAfter }),
  z.object({ ...base, command: z.literal("microphone"), action: z.enum(["mute", "unmute", "toggle"]), backAfter }),
  /** What viewers see. The phone never takes its privacy screen off for a workflow. */
  z.object({ ...base, command: z.literal("cover"), show: z.enum(["starting_soon", "privacy", "camera"]) }),
  z.object({ ...base, command: z.literal("second_camera"), action: z.enum(["on", "off", "swap"]) }),
  /**
   * A photo with the cameras the phone streams with, without the browser
   * sources over them. The phone counts down, takes it and sends it to rest-api.
   * The id is the photo's own (a uuid).
   */
  z.object({
    ...base,
    command: z.literal("snapshot"),
    /** 0: at once. */
    countdown: z.number().int().min(0).max(PHONE_PHOTO_COUNTDOWN_MAX_SECONDS),
    /** Who sees the countdown. It is never in the photo itself. */
    show: z.enum(["me", "viewers"]),
    /** A beep on every number and a click for the photo. */
    sound: z.boolean(),
    /** The same as a buzz. */
    buzz: z.boolean(),
    /** Save one in the phone's gallery too. */
    keep: z.boolean(),
  }),
]);
export type WorkflowPhoneCommand = z.infer<typeof WorkflowPhoneCommandSchema>;

/** Why the phone took no photo. It tells rest-api, so the workflow doesn't have to wait for nothing. */
export const PHONE_PHOTO_PROBLEMS = ["not_live", "covered", "failed"] as const;
export const PhonePhotoProblemSchema = z.object({ problem: z.enum(PHONE_PHOTO_PROBLEMS) });
export type PhonePhotoProblem = (typeof PHONE_PHOTO_PROBLEMS)[number];
