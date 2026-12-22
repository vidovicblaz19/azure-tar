/**
 * @typedef {import('@google-cloud/storage').Bucket} GcsBucket
 */
/**
 * Per-createTar cache of pad object keys, keyed by pad size. Values are
 * promises so concurrent lookups for the same size share one request.
 *
 * @typedef {Map<number, Promise<string>>} PadCache
 */
/**
 * Ensure base power-of-2 pad objects exist under padPrefix.
 * Skips any that already exist.
 *
 * @param {GcsBucket} bucket
 * @param {string} padPrefix - e.g., "tmp/gcs-tar-pad/"
 * @param {object} [opts]
 * @param {boolean} [opts.validation] - Enable CRC32C integrity check on uploads
 * @returns {Promise<void>}
 */
export function ensureBasePads(bucket: GcsBucket, padPrefix: string, opts?: {
    validation?: boolean | undefined;
}): Promise<void>;
/**
 * Get the pad-sz key for a given pad length. Creates the combined
 * pad object from power-of-2 building blocks if it doesn't exist yet.
 * Results are cached per createTar run, so each distinct size is
 * resolved with at most one exists()/combine() pair.
 *
 * Returns an empty string if size is 0 (no padding needed).
 *
 * @param {GcsBucket} bucket
 * @param {string} padPrefix - e.g., "tmp/gcs-tar-pad/"
 * @param {number} size - padding size (0–511)
 * @param {PadCache} cache
 * @returns {Promise<string>} - object key of the pad, or "" if size 0
 */
export function ensurePad(bucket: GcsBucket, padPrefix: string, size: number, cache: PadCache): Promise<string>;
export type GcsBucket = import("@google-cloud/storage").Bucket;
/**
 * Per-createTar cache of pad object keys, keyed by pad size. Values are
 * promises so concurrent lookups for the same size share one request.
 */
export type PadCache = Map<number, Promise<string>>;
