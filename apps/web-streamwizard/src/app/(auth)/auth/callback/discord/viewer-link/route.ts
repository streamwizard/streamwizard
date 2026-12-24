import { callbackRoute } from "@/server/discord/viewer-link/routes";
import { finishViewerLink } from "@/server/discord/viewer-link/viewer-link";

/** Where Discord sends a viewer back who is connecting their Twitch account. */
export const GET = callbackRoute(finishViewerLink);
