import { callbackRoute } from "@/server/discord/viewer-link/routes";
import { finishViewerUnlink } from "@/server/discord/viewer-link/viewer-link";

/** Where Discord sends a viewer back who is disconnecting their Twitch account. */
export const GET = callbackRoute(finishViewerUnlink);
