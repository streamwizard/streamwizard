import { isRecord } from "@repo/schemas/is-record";

/**
 * The names of the custom widgets whose code an overlay file brings along, so
 * the streamer can decide before anything is imported. Reads the file loosely:
 * whether it can be imported at all is the server's call, with its own message.
 */
export function widgetsInOverlayFile(text: string): string[] {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isRecord(file) || !Array.isArray(file.widgets)) return [];
  return file.widgets.map((widget: unknown) =>
    isRecord(widget) && typeof widget.name === "string" && widget.name.trim() ? widget.name.trim() : "Untitled widget"
  );
}
