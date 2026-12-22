import { useImperativeHandle, type RefObject } from "react";

/** Opens a dialog of PublishControls from somewhere else on the page. */
export interface PublishDialogs {
  publish: () => void;
  schedule: () => void;
}

export type PublishDialogsRef = RefObject<PublishDialogs | null>;

/** PublishControls owns the dialogs; this hands their openers to the parent. */
export function usePublishDialogs(ref: PublishDialogsRef, dialogs: PublishDialogs) {
  useImperativeHandle(ref, () => dialogs);
}
