import type { DemoChatLine } from "@/components/public/common/demo-chat";

/**
 * The four things a visitor can set off. Steps and texts are the ones of our
 * ready-made workflows (`@repo/workflows/templates`), so what happens here is
 * what happens on a channel.
 */

export type DemoOverlay = { kind: "clip"; caption: string } | { kind: "sound"; caption: string };

export type DemoStep = {
  icon: string;
  label: string;
  detail: string;
  /** What chat reads when this step is done. */
  says?: string;
  /** What Twitch itself shows in chat. */
  notice?: string;
  /** What the overlay shows from this step on. */
  overlay?: DemoOverlay;
};

export type DemoScenario = {
  id: string;
  button: string;
  trigger: { icon: string; label: string };
  /** What set it off, as chat sees it. */
  opening: Pick<DemoChatLine, "name" | "text" | "color" | "isNotice">;
  steps: DemoStep[];
};

/** `deaths` is counted up by pressing the button, like the real one. */
export function demoScenarios(deaths: number): DemoScenario[] {
  return [
    {
      id: "raid",
      button: "Raid",
      trigger: { icon: "swords", label: "Someone raids me" },
      opening: { name: "", text: "ninetoad is raiding with a party of 42.", isNotice: true },
      steps: [
        { icon: "message-square", label: "Send chat message", detail: "Thank them by name", says: "Thanks for the raid, ninetoad! Welcome to all 42 of you!" },
        { icon: "megaphone", label: "Give a shoutout", detail: "To the raider", notice: "Shoutout to ninetoad" },
        { icon: "clapperboard", label: "Play a clip in my overlay", detail: "One of the raider's clips", overlay: { kind: "clip", caption: "Go check out ninetoad!" } },
      ],
    },
    {
      id: "sub",
      button: "Resub",
      trigger: { icon: "star", label: "Someone subscribes" },
      opening: { name: "", text: "pixelgremlin subscribed for 8 months.", isNotice: true },
      steps: [
        { icon: "split", label: "Only if", detail: "Is it a resub? Yes" },
        { icon: "message-square", label: "Send chat message", detail: "Thank them for their months", says: "Thanks for 8 months, pixelgremlin!" },
      ],
    },
    {
      id: "death",
      button: "!death",
      trigger: { icon: "hash", label: "Someone uses my command" },
      opening: { name: "ModMothra", text: "!death", color: "#FF7F50" },
      steps: [
        { icon: "hash", label: "Update a value", detail: "Deaths, plus 1" },
        { icon: "message-square", label: "Answer the command", detail: "Say the new count", says: `That's death number ${deaths}.` },
      ],
    },
    {
      id: "points",
      button: "Channel points",
      trigger: { icon: "sparkles", label: "Someone redeems a reward" },
      opening: { name: "", text: "sandwichlord redeemed Airhorn.", isNotice: true },
      steps: [{ icon: "volume-2", label: "Play a sound in my overlay", detail: "A sound from your media", overlay: { kind: "sound", caption: "airhorn.mp3" } }],
    },
  ];
}
