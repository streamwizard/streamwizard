import { deriveWidgetSessionToken } from "@repo/schemas/widgets/session-token";

/**
 * What a custom widget's script is handed as `StreamWizard.session`.
 *
 * `subscriberToken` keeps its name because widgets send it as the bearer token
 * of the widget API, but it is the widget's own token: derived from the scene
 * token for this one placed item, and good for the widget API only. The scene
 * token itself stays with the page that embeds the widget.
 */
export interface WidgetSession {
  subscriberToken: string | undefined;
  overlayItemId: string | undefined;
}

interface WidgetSessionSource {
  /** The scene's subscriber token, as the embedding page holds it. */
  subscriberToken?: string;
  sceneId?: string;
  /** Left out while the widget isn't a saved item: it then has no item state to reach. */
  overlayItemId?: string;
}

/**
 * Never rejects and never falls back to the scene token: a widget whose token
 * can't be made (no scene, or a page without WebCrypto) runs without a
 * session, the same as in the widget code editor.
 */
export async function widgetSessionFor({ subscriberToken, sceneId, overlayItemId }: WidgetSessionSource): Promise<WidgetSession> {
  if (!subscriberToken || !sceneId) return { subscriberToken: undefined, overlayItemId };
  let token: string | null = null;
  try {
    token = await deriveWidgetSessionToken(subscriberToken, sceneId, overlayItemId ?? null);
  } catch (error) {
    console.error("[custom widget] couldn't make the widget's token", error);
  }
  return { subscriberToken: token ?? undefined, overlayItemId };
}
