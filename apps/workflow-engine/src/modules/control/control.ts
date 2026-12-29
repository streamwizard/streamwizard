import { type EventJob, eventJobId } from "@repo/workflows/queues";
import type { CameraService } from "@/modules/camera/service";
import type { ControlEvent } from "./feed";

/**
 * Acts on one control message. A test request becomes a test event job for
 * that one workflow (the intake checks it belongs to the user); a change
 * clears the cached workflow and trigger lists; what a camera reports goes to
 * the camera watcher. The next ones taken from the viewer queue have to hear it.
 */

type ControlDeps = {
  queueEvent(job: EventJob, jobId: string): Promise<void>;
  forget(userId: string, workflowId: string): void;
  camera: CameraService["handle"];
  tellTurn(userId: string): Promise<void>;
};

export function createControl(deps: ControlDeps) {
  async function handle(event: ControlEvent): Promise<void> {
    if (event.type === "workflow.changed") {
      deps.forget(event.userId, event.payload.workflowId);
      return;
    }
    if (event.type === "queue.turn") {
      await deps.tellTurn(event.userId);
      return;
    }
    if (event.type !== "workflow.test") {
      deps.camera(event);
      return;
    }
    const { workflowId, event: neutral } = event.payload;
    // Every engine replica gets the frame; the deterministic job id keeps it to one run.
    await deps.queueEvent({ event: neutral, userId: event.userId, chainDepth: 0, test: true, workflowId }, eventJobId(neutral));
  }
  return { handle };
}

export type Control = ReturnType<typeof createControl>;
