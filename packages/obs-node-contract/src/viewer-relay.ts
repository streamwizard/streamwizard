import { z } from "zod";

// The window messages between an app's viewer page and the relay the node
// serves next to the Selkies client, in a cross-origin iframe. The relay pairs
// on `sw-hello`, passes a short list on to Selkies, and reports status and
// expiry back. Clipboard sync is Selkies' own (Ctrl+C and Ctrl+V inside the
// frame), so no clipboard text crosses here.
//
// The relay is bundled into a small script for the page: it takes the types
// from here, not the schema.

/** What the relay tells the app. The app drops anything else. */
export const relayMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("sw-ready"), version: z.number().int().min(1).max(1000) }),
  z.object({ type: z.literal("viewer-expired") }),
  // true while the browser's autoplay rule holds the sound back. Only a click
  // inside the frame lifts it; a click on the app's page doesn't reach the frame.
  z.object({ type: z.literal("audio-state"), blocked: z.boolean() }),
  z.object({
    type: z.literal("pipelineStatusUpdate"),
    video: z.boolean().optional(),
    audio: z.boolean().optional(),
  }),
  z.object({ type: z.literal("clientRoleUpdate"), role: z.string().min(1).max(32) }),
]);
export type RelayMessage = z.infer<typeof relayMessageSchema>;

/** What the relay passes on from the app to the Selkies client. */
export type CoreMessage =
  | { type: "setMute"; value: boolean }
  | { type: "setVolume"; value: number }
  | { type: "pipelineControl"; pipeline: "audio"; enabled: boolean }
  // false draws the desktop at one pixel per screen pixel instead of
  // stretching it to the frame, so text stays sharp on bigger screens.
  | { type: "setScaleLocally"; value: boolean };

/** What an app may send the relay. It drops anything else. */
export type ViewerCommand = { type: "sw-hello" } | CoreMessage;
