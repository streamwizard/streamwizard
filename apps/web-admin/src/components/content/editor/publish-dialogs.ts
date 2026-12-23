import { useImperativeHandle, type RefObject } from "react";

/** What PublishControls does, for a button somewhere else on the page. All but `unschedule` open a dialog first. */
export interface PublishDialogs {
  publish: () => void;
  schedule: () => void;
  /** For what is scheduled already. */
  changeTime: () => void;
  unschedule: () => void;
}

export type PublishDialogsRef = RefObject<PublishDialogs | null>;

/** PublishControls owns these; this hands them to the parent. */
export function usePublishDialogs(ref: PublishDialogsRef, dialogs: PublishDialogs) {
  useImperativeHandle(ref, () => dialogs);
}
