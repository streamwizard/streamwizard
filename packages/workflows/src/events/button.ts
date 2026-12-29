import type { NeutralEventOf } from "./types";

type Press = {
  workflowId: string;
  broadcasterId: string;
  /** Made by the app for each press: the same press sent again (a bad connection) starts nothing twice. */
  pressId: string;
  /** What the button said. */
  name: string;
  at: Date;
};

export function buttonPressedEvent({ workflowId, broadcasterId, pressId, name, at }: Press): NeutralEventOf<"button.pressed"> {
  return {
    type: "button.pressed",
    provider: "streamwizard",
    id: `button-${workflowId}-${pressId}`,
    broadcasterId,
    occurredAt: at.toISOString(),
    data: { workflowId, name },
  };
}
