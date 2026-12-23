import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { findPlace, samePosition } from "@repo/cms/publish/find-place";
import {
  previewMessageSchema,
  readMessage,
  type EditorMessage,
  type PostPlace,
} from "@repo/schemas/cms-preview-messages";
import { useCheckJump } from "../checks/check-jumps";
import { useEditorWorkspace, type EditorHandle } from "../editor-workspace";
import { placeOfCursor, placesInEditor } from "./places-in-editor";

/**
 * A click with the mouse gives the text its focus before the cursor moves, and
 * a held arrow key passes many blocks. The preview gets where it ends.
 */
const CURSOR_RESTS_MS = 100;
const NO_EDITORS: EditorHandle[] = [];

/**
 * A click in the preview puts the cursor there in the editor, and the preview
 * hears which block the cursor is in. Neither changes anything in the post.
 */
export function usePreviewPlaces(frame: RefObject<HTMLIFrameElement | null>, origin: string | null) {
  const editors = useEditorWorkspace()?.editors ?? NO_EDITORS;
  const jump = useCheckJump();
  const last = useRef<PostPlace | null>(null);

  const point = useEffectEvent(() => {
    const message: EditorMessage = { kind: "preview:point", place: last.current };
    if (origin) frame.current?.contentWindow?.postMessage(message, origin);
  });
  const goTo = useEffectEvent((wanted: PostPlace) => {
    const places = placesInEditor(editors);
    const place = places[findPlace(places, wanted)];
    if (place) jump({ code: null, place });
  });

  useEffect(() => {
    if (!origin) return;
    const listen = (event: MessageEvent) => {
      const message = readMessage(previewMessageSchema, event, { window: frame.current?.contentWindow, origin });
      if (message?.kind === "preview:pick") goTo(message.place);
      if (message?.kind !== "preview:shown") return;
      // Another text is on screen there: the block may only be on it now, or say something else.
      last.current = placeOfCursor(editors) ?? last.current;
      point();
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [frame, origin, editors]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      const place = placeOfCursor(editors);
      if (!place || (last.current && samePosition(last.current, place))) return;
      last.current = place;
      point();
    };
    const lookSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(look, CURSOR_RESTS_MS);
    };
    document.addEventListener("focusin", lookSoon);
    for (const { editor } of editors) editor.on("selectionUpdate", lookSoon);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusin", lookSoon);
      for (const { editor } of editors) editor.off("selectionUpdate", lookSoon);
    };
  }, [editors]);
}
