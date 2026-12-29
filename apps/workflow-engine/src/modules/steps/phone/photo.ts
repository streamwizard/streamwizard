import type { WorkflowPhoneCommand } from "@repo/schemas/workflow-phone";
import type { phoneSnapshot } from "@repo/workflows/catalog/phone";
import type { z } from "zod";
import type { OverlayDelivery } from "../types";

/**
 * "Take a photo of my stream", the parts the executor needs: it parks the run
 * like "Wait for something" does, until rest-api says the photo is in the
 * streamer's media, or why there is none. The photo's id is the wait's id.
 */

type PhotoSettings = z.infer<typeof phoneSnapshot.config>;

/** From zero until the photo is in: the phone sends it slowly, so its stream doesn't notice. */
const PHOTO_WAIT_SECONDS = 60;

export const photoWaitSeconds = (settings: PhotoSettings): number => Number(settings.countdown) + PHOTO_WAIT_SECONDS;

export function photoCommand(id: string, settings: PhotoSettings): WorkflowPhoneCommand {
  const { show, sound, buzz, keep } = settings;
  return { id, command: "snapshot", countdown: Number(settings.countdown), show, sound, buzz, keep };
}

const NO_PHOTO: Record<string, string> = {
  not_open: "No photo: your phone wasn't listening. Go live with the StreamWizard Live app first.",
  unavailable: "No photo: we couldn't reach your phone.",
  not_live: "No photo: your phone wasn't live.",
  covered: "No photo: your phone was hiding the camera.",
  no_room: "No photo: your media storage is full. Delete something to make room.",
  failed: "No photo: something went wrong while taking it.",
};

/** What the history says when there is no photo. Without a known reason it just didn't come. */
export const noPhotoText = (problem: string | undefined): string => NO_PHOTO[problem ?? ""] ?? "No photo: it didn't get here in time. Your connection may be bad. If it still comes, you find it in your media.";

/** Why there is nothing to wait for, right after telling the phone; undefined when a phone has it. */
export const notDelivered = (delivery: OverlayDelivery): string | undefined => (delivery === "delivered" ? undefined : delivery);
