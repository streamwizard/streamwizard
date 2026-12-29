"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { DRAFT_FIELDS, type FieldName } from "@repo/cms/draft/fields";
import type { CheckPlace } from "@repo/cms/publish/place";
import { useOverview } from "../overview-context";
import { useLocked } from "../lockable";

// What is wrong with a field, under the field itself. Only once the writer has
// been there or tried to publish: a new draft misses nearly everything, and
// that is no mistake yet.

interface Checks {
  /** What blocks publishing at this place, if it is time to say so. `key` is what `leave` got. */
  errorAt: (key: string, at: (place: CheckPlace) => boolean) => string | null;
  leave: (key: string) => void;
}

const ChecksContext = createContext<Checks>({ errorAt: () => null, leave: () => {} });

export function FieldChecks({ attempted, children }: { attempted: boolean; children: React.ReactNode }) {
  const { readiness } = useOverview();
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const leave = useCallback(
    (key: string) => setLeft((current) => (current.has(key) ? current : new Set(current).add(key))),
    [],
  );
  const checks = useMemo<Checks>(
    () => ({
      errorAt: (key, at) => {
        if (!attempted && !left.has(key)) return null;
        const error = readiness.find(
          // The counter under a field says it is too long, while it is being typed.
          ({ code, severity, place }) => severity === "error" && code !== "too_long" && place !== null && at(place),
        );
        return error?.message ?? null;
      },
      leave,
    }),
    [readiness, attempted, left, leave],
  );
  return <ChecksContext.Provider value={checks}>{children}</ChecksContext.Provider>;
}

/** A field's name, its error and where a check finds it: what FormField takes. */
export function useFields() {
  const { errorAt, leave } = useContext(ChecksContext);
  const locked = useLocked();
  return (field: Exclude<FieldName, "sectionTitle">) => ({
    label: DRAFT_FIELDS[field].label,
    field,
    // In a post that can't be edited there is nothing to do about it.
    error: locked ? null : errorAt(field, (place) => place.kind === "field" && place.field === field),
    onLeave: () => leave(field),
  });
}

/** The same for the titles of the sections, which go by their id: they can move. */
export function useSectionChecks() {
  const { errorAt, leave } = useContext(ChecksContext);
  const locked = useLocked();
  const errorOf = useCallback(
    (id: string, index: number) =>
      locked ? null : errorAt(id, (place) => place.kind === "section" && place.section === index),
    [errorAt, locked],
  );
  return { errorOf, leave };
}
