// Promise.all with at most `limit` fn calls in flight. S3 fan-outs used to be
// unbounded, so an instance with thousands of files (or autosave across every
// running instance) opened thousands of sockets and buffered every file at
// once. Results keep input order. The first rejection stops new calls and
// rejects the whole one, but only after the calls in flight have settled: a
// failed config pull is cleaned up right away, and a straggler must not write
// into the next one.
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const errors: unknown[] = [];

  const worker = async () => {
    while (errors.length === 0 && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i] as T, i);
      } catch (error) {
        errors.push(error);
      }
    }
  };

  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker);
  await Promise.all(workers);
  if (errors.length > 0) throw errors[0];
  return results;
}
