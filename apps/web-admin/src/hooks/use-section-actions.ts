"use client";

import { useEffect, useRef, type RefObject } from "react";
import { toast } from "sonner";
import type { DraftSection } from "@/lib/cms/draft";
import {
  copyOfSection,
  insertSection,
  newSection,
  putBack,
  removedSection,
  type RemovedSection,
} from "@/lib/cms/editor/sections";

const UNDO_MS = 10_000;

/**
 * Adding, duplicating and deleting guide sections, with focus on what the
 * change left behind. A deleted section can be put back for 10 seconds, also
 * when the post was saved without it.
 */
export function useSectionActions(
  root: RefObject<HTMLElement | null>,
  sections: DraftSection[],
  onChange: (update: (sections: DraftSection[]) => DraftSection[]) => void,
  /** Every link on the page. */
  anchors: readonly string[],
) {
  /** What gets focus once the change is on the page. */
  const focusOn = useRef<string | null>(null);
  useEffect(() => {
    if (!focusOn.current) return;
    root.current?.querySelector<HTMLElement>(focusOn.current)?.focus();
    focusOn.current = null;
  }, [root, sections]);

  // Undo belongs to the list on screen: not to another page, nor to the version a restore put in its place.
  const undos = useRef(new Map<string | number, RemovedSection>());
  useEffect(() => {
    const shown = undos.current;
    return () => shown.forEach((_, id) => toast.dismiss(id));
  }, []);

  const add = (index: number, section = newSection()) => {
    focusOn.current = `[data-section-id="${section.id}"] [data-outline-section]`;
    onChange((current) => insertSection(current, index, section));
  };

  const menuOf = (id: string) => `[data-section-id="${id}"] [data-section-menu]`;

  const remove = (index: number) => {
    const section = sections[index]!;
    const neighbour = sections[index + 1] ?? sections[index - 1];
    focusOn.current = neighbour ? menuOf(neighbour.id) : "[data-add-section]";
    onChange((current) => current.filter((other) => other.id !== section.id));
    const removed = removedSection(sections, index, [...undos.current.values()]);
    const undo = toast(`Section ${index + 1} deleted.`, {
      duration: UNDO_MS,
      classNames: { actionButton: "max-md:h-11! max-md:px-4!" },
      action: {
        label: "Undo",
        onClick: () => {
          // Sonner gives focus back when it leaves the toast. Now, or it takes it from the section later.
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          focusOn.current = menuOf(section.id);
          undos.current.delete(undo);
          onChange((current) => putBack(current, removed));
        },
      },
    });
    undos.current.set(undo, removed);
  };

  return { add, duplicate: (index: number) => add(index + 1, copyOfSection(sections[index]!, anchors)), remove };
}
