import {
  mapLimit,
  METADATA_CONCURRENCY,
  COMPOSE_CONCURRENCY,
} from './concurrency.js';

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
export async function resolveFiles(bucket, entries, limit = METADATA_CONCURRENCY) {
  return mapLimit(entries, limit, async (entry) => {
    if (typeof entry === 'string') {
      return resolveOne(bucket, entry);
    }
    if (entry.size != null) {
      return {
        name: entry.name,
        size: entry.size,
        updated: entry.mtime ?? new Date(),
      };
    }
    return resolveOne(bucket, entry.name, entry.mtime);
  });
}

/**
 * @param {GcsBucket} bucket
 * @param {string} name
 * @param {Date} [fallbackMtime]
 * @returns {Promise<GcsObjectInfo>}
 */
async function resolveOne(bucket, name, fallbackMtime) {
  const [metadata] = await bucket.file(name).getMetadata();
  return {
    name,
    size: Number(metadata.size ?? 0),
    updated: metadata.updated ? new Date(metadata.updated) : (fallbackMtime ?? new Date()),
  };
}

/**
 * Resolve files page by page for low-memory mode.
 *
 * @param {GcsBucket} bucket
 * @param {(string|TarFileSpec)[]} entries
 * @param {number} [limit] - Max concurrent metadata requests
 * @param {number} [pageSize]
 * @yields {Promise<GcsObjectInfo[]>}
 */
export async function* resolveFilesPaged(
  bucket,
  entries,
  limit = METADATA_CONCURRENCY,
  pageSize = 500,
) {
  for (let i = 0; i < entries.length; i += pageSize) {
    const page = entries.slice(i, i + pageSize);
    yield resolveFiles(bucket, page, limit);
  }
}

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
export async function uploadBuffer(bucket, key, buffer, opts) {
  const file = bucket.file(key);
  await file.save(buffer, { resumable: false, validation: opts?.validation ?? true });
}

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
export async function composeAll(
  bucket,
  sources,
  destination,
  intBase,
  limit = COMPOSE_CONCURRENCY,
) {
  if (sources.length === 0) return;

  if (sources.length <= 32) {
    await bucket.combine(sources, destination);
    return;
  }

  let level = 0;
  let current = sources;
  /** @type {string[]} */
  const cleanPrefixes = [];

  while (current.length > 32) {
    const intPrefix = `${intBase}l${level}/`;
    cleanPrefixes.push(intPrefix);

    const batches = splitBatches(current, 32);
    const results = await mapLimit(
      batches,
      limit,
      async (batch, i) => {
        const key = `${intPrefix}${String(i).padStart(5, '0')}`;
        try {
          await bucket.combine(batch, key);
          return /** @type {PromiseFulfilledResult<string>} */ ({
            status: 'fulfilled',
            value: key,
          });
        } catch (reason) {
          return /** @type {PromiseRejectedResult} */ ({ status: 'rejected', reason });
        }
      },
    );

    /** @type {string[]} */
    const succeeded = [];
    for (const r of results) {
      if (r.status === 'fulfilled') {
        succeeded.push(r.value);
      }
    }

    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length > 0) {
      await Promise.allSettled(
        cleanPrefixes.map((pfx) => bucket.deleteFiles({ prefix: pfx, force: true })),
      );

      const errors = failed.map((r) => /** @type {PromiseRejectedResult} */ (r).reason);
      const msg = `${failed.length} of ${batches.length} compose batches failed at merge level ${level}.`;
      throw new AggregateError(errors, msg);
    }

    current = succeeded;
    level++;
  }

  await bucket.combine(current, destination);

  await Promise.allSettled(
    cleanPrefixes.map((pfx) => bucket.deleteFiles({ prefix: pfx, force: true })),
  );
}

/**
 * @template T
 * @param {T[]} arr
 * @param {number} size
 * @returns {T[][]}
 */
function splitBatches(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}
