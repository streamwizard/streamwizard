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

export function toggleStreamFromButton(obs: Pick<Obs, "isStreaming" | "toggleStream">): Promise<void> {
  return runObsControl(obs.isStreaming ? "Couldn't end the stream" : "Couldn't go live", obs.toggleStream);
}

export function switchSceneFromButton(obs: Pick<Obs, "switchScene">, sceneName: string): Promise<void> {
  return runObsControl("Couldn't switch the scene", () => obs.switchScene(sceneName));
}
