"use client";

import { useEffect } from "react";
import { setCheckMarks } from "../blocks/check-marks";
import { useOverview } from "../overview-context";
import { useEditorWorkspace } from "../editor-workspace";

/** Gives every text editor the places to mark. Shows nothing itself, so new marks render no section. */
export function BlockMarks() {
  const { readiness } = useOverview();
  const editors = useEditorWorkspace()?.editors;
  useEffect(() => {
    for (const { editor, section } of editors ?? [])
      setCheckMarks(
        editor,
        readiness.flatMap(({ place, severity }) =>
          place?.kind === "block" && place.section === section ? [{ place, severity }] : [],
        ),
      );
  }, [readiness, editors]);
  return null;
}
