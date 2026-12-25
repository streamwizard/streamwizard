const queues = new Map<string, Promise<unknown>>();

/**
 * Runs `fn` after anything earlier with the same key has finished, so two
 * changes to the same thing never work from the same stale state.
 */
export async function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(key, next);
  try {
    return await next;
  } finally {
    if (queues.get(key) === next) queues.delete(key);
  }
}
