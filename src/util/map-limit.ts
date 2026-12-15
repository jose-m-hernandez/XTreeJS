/**
 * Maps `items` through `fn` with at most `limit` calls in flight. Results keep
 * input order. Used wherever the code stats many paths: one stat per entry,
 * run serially, is the slow part of listing a large directory.
 */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );
  return results;
}

/** How many filesystem calls the listing and tree code keep in flight. */
export const FS_CONCURRENCY = 32;
