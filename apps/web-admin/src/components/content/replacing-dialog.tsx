"use client";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@repo/ui";
import type { Replacement } from "@/hooks/use-draft-replacement";

const WAITING = {
  discard: "Discarding your changes…",
  undo: "Bringing your changes back…",
  proposal: "Taking the change over…",
};
const STORED = {
  discard: {
    title: "Your changes are discarded",
    text: "The text that's on the site didn't load here, though. Reload the page to see it. The version you had is in history.",
  },
  undo: {
    title: "Your changes are back",
    text: "They didn't load here, though. Reload the page to see them.",
  },
  proposal: {
    title: "The change is in your draft",
    text: "It didn't load here, though. Reload the page to see it. The text it replaced is in history.",
  },
};
const UNKNOWN = {
  title: "No answer yet",
  text: "We can't tell if this worked. Reload the page to see. Text that isn't saved yet is kept on this device.",
};

/** Over the page while its draft is being replaced, so nobody types into text that is about to go. */
export function ReplacingDialog({ replacement }: { replacement: Replacement | null }) {
  if (!replacement) return null;
  const { what, stored, late } = replacement;
  const said = !late
    ? { title: WAITING[what], text: "This takes a moment." }
    : stored === null
      ? UNKNOWN
      : STORED[what];
  return (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogHeader aria-live="polite">
          <AlertDialogTitle>{said.title}</AlertDialogTitle>
          <AlertDialogDescription>{said.text}</AlertDialogDescription>
        </AlertDialogHeader>
        {late && (
          <AlertDialogFooter>
            <Button className="h-11 md:h-9" onClick={() => window.location.reload()}>
              Reload the page
            </Button>
          </AlertDialogFooter>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
