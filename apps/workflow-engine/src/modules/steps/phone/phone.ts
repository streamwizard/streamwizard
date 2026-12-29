import type { WorkflowPhoneCommand } from "@repo/schemas/workflow-phone";
import {
  backAfterSeconds,
  PHONE_ZOOMS,
  phoneAlert,
  phoneCamera,
  phoneCover,
  phoneFlashlight,
  phoneMicrophone,
  phoneSay,
  phoneSecondCamera,
  phoneShowMessage,
  phoneZoom,
} from "@repo/workflows/catalog/phone";
import { stepText } from "../twitch/text";
import { defineHandler, type StepContext, type StepResult, type StepServices } from "../types";

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;

/**
 * Sends one command to the streamer's phone. A phone that isn't listening
 * skips the step: a message or a mute that comes minutes later is worse than
 * none, so nothing waits for it or is tried again.
 */
async function tellPhone(services: StepServices, ctx: StepContext, command: WithoutId<WorkflowPhoneCommand>): Promise<StepResult> {
  const delivery = await services.phone(ctx.userId, { ...command, id: ctx.idempotencyKey });
  if (delivery === "not_open") return { skip: "Your phone wasn't listening. Open the live view in the StreamWizard Live app." };
  if (delivery === "unavailable") return { skip: "Couldn't reach your phone." };
  return { ok: true, message: "Sent to your phone" };
}

export const phoneShowMessageHandler = defineHandler(phoneShowMessage, async ({ config, scope, ctx, services }) => {
  // Only the streamer sees it, so no [test] tag.
  const text = stepText(config.text, scope, false).trim();
  if (!text) return { skip: "There was nothing to show." };
  return tellPhone(services, ctx, { command: "message", text, seconds: config.seconds, buzz: config.buzz });
});

export const phoneSayHandler = defineHandler(phoneSay, async ({ config, scope, ctx, services }) => {
  const text = stepText(config.text, scope, false, 300).trim();
  if (!text) return { skip: "There was nothing to say." };
  return tellPhone(services, ctx, { command: "say", text });
});

export const phoneAlertHandler = defineHandler(phoneAlert, ({ config, ctx, services }) => tellPhone(services, ctx, { command: "alert", how: config.how }));

export const phoneFlashlightHandler = defineHandler(phoneFlashlight, ({ config, ctx, services }) =>
  tellPhone(services, ctx, { command: "flashlight", action: config.action, backAfter: config.action === "blink" ? 0 : backAfterSeconds(config.backAfter) }),
);

export const phoneCameraHandler = defineHandler(phoneCamera, ({ config, ctx, services }) =>
  tellPhone(services, ctx, { command: "camera", to: config.to, backAfter: backAfterSeconds(config.backAfter) }),
);

export const phoneZoomHandler = defineHandler(phoneZoom, ({ config, ctx, services }) =>
  tellPhone(services, ctx, { command: "zoom", zoom: PHONE_ZOOMS[config.zoom], backAfter: backAfterSeconds(config.backAfter) }),
);

export const phoneMicrophoneHandler = defineHandler(phoneMicrophone, ({ config, ctx, services }) =>
  tellPhone(services, ctx, { command: "microphone", action: config.action, backAfter: backAfterSeconds(config.backAfter) }),
);

export const phoneCoverHandler = defineHandler(phoneCover, ({ config, ctx, services }) => tellPhone(services, ctx, { command: "cover", show: config.show }));

export const phoneSecondCameraHandler = defineHandler(phoneSecondCamera, ({ config, ctx, services }) =>
  tellPhone(services, ctx, { command: "second_camera", action: config.action }),
);
