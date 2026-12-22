/** What every action that moves a post (publish, schedule, unpublish, ...) returns to the editor. */
export interface MoveResult {
  error: string | null;
  /** The post's lock version after the move. Null when it didn't move. */
  lockVersion: number | null;
}

/** The action never ran. */
export interface MoveRefused extends MoveResult {
  error: string;
  lockVersion: null;
}

/**
 * Runs an action that moves a post with the lock version the editor holds, and
 * keeps the one it returns: a move raises it, and the next move has to carry
 * the new number or it is refused as someone else's.
 */
export async function moveWithLock<R extends MoveResult>(
  lock: { current: number },
  action: (lockVersion: number) => Promise<R>,
): Promise<R> {
  const result = await action(lock.current);
  if (result.lockVersion !== null) lock.current = result.lockVersion;
  return result;
}
