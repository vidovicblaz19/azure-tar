/** Maximum concurrent metadata requests per createTar run. */
export const METADATA_CONCURRENCY = 16;

/** Maximum concurrent local block uploads per createTar run. */
export const UPLOADS_CONCURRENCY = 8;

/** Maximum concurrent server-side source copies per createTar run. */
export const COPIES_CONCURRENCY = 8;

/** Maximum concurrent segment-blob deletions during cleanup. */
export const CLEANUP_CONCURRENCY = 8;

/** Default per-phase concurrency caps. */
export const DEFAULT_CONCURRENCY = Object.freeze({
  metadata: METADATA_CONCURRENCY,
  uploads: UPLOADS_CONCURRENCY,
  copies: COPIES_CONCURRENCY,
});

/**
 * Map over items with at most `limit` calls in flight. Results keep the
 * input order. After the first failure no new items are started, but
 * in-flight work is allowed to settle before the error is rethrown.
 *
 * @template T, R
 * @param {readonly T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
export async function mapLimit(items, limit, fn) {
  if (items.length === 0) return [];
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`limit must be a positive integer, got ${limit}.`);
  }

  /** @type {R[]} */
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  /** @type {unknown} */
  let firstError;

  async function worker() {
    while (!failed) {
      const index = next++;
      if (index >= items.length) return;

      try {
        results[index] = await fn(items[index], index);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
        return;
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => worker(),
  );
  await Promise.all(workers);

  if (failed) throw firstError;
  return results;
}
