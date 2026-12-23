import { editorMessageSchema, readMessage, type EditorMessage, type PreviewMessage } from "@repo/schemas/cms-preview-messages";

// The preview's side of the messages with the CMS editor around it
// (@repo/schemas/cms-preview-messages). Opened in a tab there is no editor.

type Page = Pick<Window, "addEventListener" | "removeEventListener"> & { parent: Pick<Window, "postMessage"> };

/** Tells the editor around this page something. Only a page on `origin` gets it. */
export function tellEditor(page: Page, origin: string, message: PreviewMessage) {
  if (page.parent !== (page as unknown)) page.parent.postMessage(message, origin);
}

/** What the editor says. Messages from any other window or origin do nothing. */
export function onEditorMessage(page: Page, origin: string, take: (message: EditorMessage) => void): () => void {
  const listen = (event: MessageEvent) => {
    if (page.parent === (page as unknown)) return;
    const message = readMessage(editorMessageSchema, event, { window: page.parent, origin });
    if (message) take(message);
  };
  page.addEventListener("message", listen);
  return () => page.removeEventListener("message", listen);
}

type LoadingImage = Pick<HTMLImageElement, "complete" | "naturalWidth" | "addEventListener" | "removeEventListener">;

/** Runs `then` once the image is in, or right away without one. Never for an image that can't load. */
export function whenDrawn(image: LoadingImage | null, then: () => void): () => void {
  if (!image || (image.complete && image.naturalWidth > 0)) {
    then();
    return () => undefined;
  }
  image.addEventListener("load", then, { once: true });
  return () => image.removeEventListener("load", then);
}
