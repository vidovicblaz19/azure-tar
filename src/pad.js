import { PAD_SIZES, decomposeBits } from './tar.js';
import { uploadBuffer } from './gcs.js';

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
export async function ensureBasePads(bucket, padPrefix, opts) {
  const [existing] = await bucket.getFiles({
    prefix: padPrefix,
    autoPaginate: true,
  });
  const existingNames = new Set(existing.map((f) => f.name));

  for (const sz of PAD_SIZES) {
    const key = `${padPrefix}${sz}`;
    if (!existingNames.has(key)) {
      await uploadBuffer(bucket, key, Buffer.alloc(sz), opts);
    }
  }
}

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
export async function ensurePad(bucket, padPrefix, size, cache) {
  if (size === 0) return '';

  let pad = cache.get(size);
  if (!pad) {
    pad = createPad(bucket, padPrefix, size);
    cache.set(size, pad);
  }

  return pad;
}

/**
 * Look up or compose one pad object.
 *
 * @param {GcsBucket} bucket
 * @param {string} padPrefix
 * @param {number} size
 * @returns {Promise<string>}
 */
async function createPad(bucket, padPrefix, size) {
  const padKey = `${padPrefix}sz/${size}`;

  const [exists] = await bucket.file(padKey).exists();
  if (exists) return padKey;

  const bits = decomposeBits(size);
  const srcKeys = bits.map((b) => `${padPrefix}${b}`);
  await bucket.combine(srcKeys, padKey);

  return padKey;
}
