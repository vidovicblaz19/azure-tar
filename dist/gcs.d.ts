/**
 * @typedef {import('@google-cloud/storage').Storage} GcsStorage
 * @typedef {import('@google-cloud/storage').Bucket} GcsBucket
 */
/**
 * @typedef {object} GcsObjectInfo
 * @property {string} name
 * @property {number} size
 * @property {string} [crc32c]
 * @property {string} [md5Hash]
 * @property {Date}   updated
 * @property {string} [contentType]
 */
/**
 * @typedef {import('./config.js').TarFileSpec} TarFileSpec
 */
/**
 * Resolve file keys / specs into full GcsObjectInfo by fetching
 * metadata for any entries missing size or mtime.
 *
 * @param {GcsBucket} bucket
 * @param {(string|TarFileSpec)[]} entries
 * @param {number} [limit] - Max concurrent metadata requests
 * @returns {Promise<GcsObjectInfo[]>}
 */
export function resolveFiles(bucket: GcsBucket, entries: (string | TarFileSpec)[], limit?: number): Promise<GcsObjectInfo[]>;
/**
 * Resolve files page by page for low-memory mode.
 *
 * @param {GcsBucket} bucket
 * @param {(string|TarFileSpec)[]} entries
 * @param {number} [limit] - Max concurrent metadata requests
 * @param {number} [pageSize]
 * @yields {Promise<GcsObjectInfo[]>}
 */
export function resolveFilesPaged(bucket: GcsBucket, entries: (string | TarFileSpec)[], limit?: number, pageSize?: number): AsyncGenerator<GcsObjectInfo[], void, unknown>;
/**
 * Upload a buffer as a GCS object.
 *
 * @param {GcsBucket} bucket
 * @param {string} key
 * @param {Buffer} buffer
 * @param {object} [opts]
 * @param {boolean} [opts.validation] - Enable CRC32C integrity check (default true)
 * @returns {Promise<void>}
 */
export function uploadBuffer(bucket: GcsBucket, key: string, buffer: Buffer, opts?: {
    validation?: boolean | undefined;
}): Promise<void>;
/**
 * Compose an arbitrary number of source objects using a parallel
 * merge tree. Sources are split into batches of ≤32, batches at each
 * level are composed with bounded concurrency, and the process repeats
 * until a single destination object remains.
 *
 * On batch failure at any level, successfully-created intermediates
 * at that level are cleaned and an AggregateError is thrown with
 * each underlying error preserved.
 *
 * GCS API errors (permission, network, etc.) pass through unwrapped
 * in the single-batch (≤32) case.
 *
 * @param {GcsBucket} bucket
 * @param {string[]} sources - array of object keys (any length)
 * @param {string} destination - final composite object key
 * @param {string} intBase - prefix for intermediate compose objects
 * @param {number} [limit] - Max concurrent compose batches per level
 * @returns {Promise<void>}
 */
export function composeAll(bucket: GcsBucket, sources: string[], destination: string, intBase: string, limit?: number): Promise<void>;
export type GcsStorage = import("@google-cloud/storage").Storage;
export type GcsBucket = import("@google-cloud/storage").Bucket;
export type GcsObjectInfo = {
    name: string;
    size: number;
    crc32c?: string | undefined;
    md5Hash?: string | undefined;
    updated: Date;
    contentType?: string | undefined;
};
export type TarFileSpec = import("./config.js").TarFileSpec;
