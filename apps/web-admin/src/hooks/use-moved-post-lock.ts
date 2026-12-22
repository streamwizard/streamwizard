import { useEffect, useEffectEvent, useRef } from "react";

interface PostVersion {
  status: string;
  lockVersion: number;
}

/**
 * The version an open editor should hold after the page was refreshed. One
 * step that took a scheduled post off its schedule is a move, like the
 * scheduler publishing the post or giving up on it: the text is the same, so
 * the editor can go on from there. Any other step may be someone else's text,
 * and has to stay a conflict.
 */
export function lockAfterRefresh(held: PostVersion, refreshed: PostVersion): number {
  const unscheduled = held.status === "scheduled" && refreshed.status !== "scheduled";
  const moved = unscheduled && refreshed.lockVersion === held.lockVersion + 1;
  return moved ? refreshed.lockVersion : held.lockVersion;
}

/** Hands the editor its next version when a refresh shows that the scheduler moved the post. */
export function useMovedPostLock(
  { status, lockVersion }: PostVersion,
  onRefresh: (follow: (held: number) => number) => void,
) {
  const heldStatus = useRef(status);
  const refreshed = useEffectEvent(onRefresh);
  useEffect(() => {
    const before = heldStatus.current;
    heldStatus.current = status;
    refreshed((held) => lockAfterRefresh({ status: before, lockVersion: held }, { status, lockVersion }));
  }, [status, lockVersion]);
}
