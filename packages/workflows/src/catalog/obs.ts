import { z } from "zod";
import { VISIBILITY_ACTIONS } from "./overlay";
import { defineAction, type StepDef } from "./types";

/**
 * Cloud OBS actions, sent to the streamer's own running Cloud OBS
 * (`@repo/obs-command`). Scenes and sources go by the name they have in OBS:
 * OBS only lists them while it runs, and a workflow is mostly made before that.
 */

/** A scene or source name: OBS itself has no limit, this is far past any real one. */
const obsName = z.string().trim().max(200);

export const obsSwitchScene = defineAction({
  type: "obs.switch_scene",
  kind: "action",
  provider: "obs",
  label: "Switch scene",
  icon: "monitor",
  help: "Puts another scene of your Cloud OBS on stream.",
  config: z.object({ scene: obsName.min(1) }),
  fields: [{ key: "scene", label: "Scene", input: "text", ownAccount: true, placeholder: "BRB", help: "The name it has in your Cloud OBS." }],
  requires: { product: "cloud_obs" },
  askBeforeTest: true,
  summary: (c) => `Switch to: ${c.scene}`,
});

export const obsSetSource = defineAction({
  type: "obs.set_source",
  kind: "action",
  provider: "obs",
  label: "Show or hide a source",
  icon: "eye",
  help: "Shows or hides a source in your Cloud OBS, like a camera or an image.",
  config: z.object({ source: obsName.min(1), action: z.enum(VISIBILITY_ACTIONS).default("show"), scene: obsName.default("") }),
  fields: [
    { key: "source", label: "Source", input: "text", ownAccount: true, placeholder: "Webcam", help: "The name it has in your Cloud OBS." },
    {
      key: "action",
      label: "What should happen?",
      input: "select",
      options: [
        { value: "show", label: "Show it" },
        { value: "hide", label: "Hide it" },
        { value: "toggle", label: "Switch: show it when hidden, hide it when shown" },
      ],
    },
    { key: "scene", label: "In which scene?", input: "text", ownAccount: true, placeholder: "The scene that's on", help: "Leave it empty for the scene that's on at that moment." },
  ],
  requires: { product: "cloud_obs" },
  askBeforeTest: true,
  summary: (c) => `${{ show: "Show", hide: "Hide", toggle: "Show or hide" }[c.action]}: ${c.source}`,
});

export const OBS_STEPS: readonly StepDef[] = [obsSwitchScene, obsSetSource];
