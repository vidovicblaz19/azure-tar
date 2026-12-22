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
export function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]>;
/** Maximum concurrent metadata requests per createTar run. */
export const METADATA_CONCURRENCY: 16;
/** Maximum concurrent local block uploads per createTar run. */
export const UPLOADS_CONCURRENCY: 8;
/** Maximum concurrent server-side source copies per createTar run. */
export const COPIES_CONCURRENCY: 8;
/** Maximum concurrent segment-blob deletions during cleanup. */
export const CLEANUP_CONCURRENCY: 8;
/** Default per-phase concurrency caps. */
export const DEFAULT_CONCURRENCY: Readonly<{
    metadata: 16;
    uploads: 8;
    copies: 8;
}>;
