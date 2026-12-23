import { toast } from "sonner";
import type { useObsWebSocket } from "@repo/obs-web";

// OBS controls as buttons use them: a request OBS refuses or never answers
// becomes a toast, so the promise never rejects.

type Obs = ReturnType<typeof useObsWebSocket>;

export async function runObsControl(failureTitle: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    toast.error(failureTitle, { description: err instanceof Error ? err.message : "Try again?" });
  }
}

/** "Go live" or "End stream", whichever the button said when it was pressed. */
export function setStreamingFromButton(obs: Pick<Obs, "isStreaming" | "setStreaming">): Promise<void> {
  const live = !obs.isStreaming;
  return runObsControl(live ? "Couldn't go live" : "Couldn't end the stream", () => obs.setStreaming(live));
}

export function switchSceneFromButton(obs: Pick<Obs, "switchScene">, sceneName: string): Promise<void> {
  return runObsControl("Couldn't switch the scene", () => obs.switchScene(sceneName));
}
