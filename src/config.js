import { TarAzureError, ErrCode } from './errors.js';
import { DEFAULT_CONCURRENCY } from './concurrency.js';
import {
  DEFAULT_BLOCK_SIZE,
  DEFAULT_SOURCE_SAS_TTL_MS,
  MAX_BLOCK_SIZE,
} from './limits.js';

export { DEFAULT_BLOCK_SIZE, MAX_BLOCK_SIZE } from './limits.js';

const DEFAULT_WORK_PREFIX = '__azure_tar__/';
const RESERVED_WORK_ROOT = '__azure_tar__';

/**
 * @typedef {import('./azure.js').AzureContainer} AzureContainer
 */

/**
 * @typedef {object} TarFileSpec
 * @property {string} name   - Blob name in the container
 * @property {number} [size]  - File size in bytes (fetched if omitted)
 * @property {Date}   [mtime] - Modification time (defaults to now)
 */

/**
 * Per-phase concurrency limits. Omitted keys use the library defaults.
 *
 * @typedef {object} TarConcurrency
 * @property {number} [metadata] - Max concurrent metadata requests (default 16)
 * @property {number} [uploads]  - Max concurrent local block uploads (default 8)
 * @property {number} [copies]   - Max concurrent server-side source copies (default 8)
 */

/**
 * @typedef {object} TarAzureConfig
 * @property {AzureContainer}        container   - Azure ContainerClient instance (required)
 * @property {(string|TarFileSpec)[]} files      - Blob names to include (required)
 * @property {string}                targetKey   - Destination blob name for the .tar file (required; must not be inside workPrefix or the reserved __azure_tar__ root)
 * @property {string}                [workPrefix] - Shared work prefix for intermediate segments (default "__azure_tar__/")
 * @property {boolean}               [lowMemory] - Process files in pages (default false)
 * @property {boolean}               [validation] - Enable MD5 checks where Azure supports them: transactionalContentMD5 for local staged blocks and sourceContentMD5 for full-blob copies (default true)
 * @property {boolean}               [largeFileSupport] - Use GNU base-256 for entries >= 8 GiB (default true; requires a reader that supports the GNU extension)
 * @property {number}                [blockSize] - Server-side copy block size in bytes (default 256 MiB; max 4,000 MiB)
 * @property {number}                [sourceSasTtlMs] - Shared-key source copy SAS lifetime in milliseconds (default 1 hour; refreshed near expiry)
 * @property {AbortSignal} [signal] - Optional cancellation signal
 * @property {number|TarConcurrency} [concurrency] - Cap concurrent Azure work per phase (default 16/8/8)
 */

/**
 * @typedef {object} ResolvedConfig
 * @property {AzureContainer}          container
 * @property {(string|TarFileSpec)[]}  files
 * @property {string}                  targetKey
 * @property {string}                  workPrefix
 * @property {boolean}                 lowMemory
 * @property {boolean}                 validation
 * @property {boolean}                 largeFileSupport
 * @property {number}                  blockSize
 * @property {number}                  sourceSasTtlMs
 * @property {AbortSignal}             [signal]
 * @property {{ metadata: number, uploads: number, copies: number }} concurrency
 */

/**
 * @param {string} message
 * @param {Record<string, unknown>} detail
 * @returns {TarAzureError}
 */
function invalidConfig(message, detail) {
  return new TarAzureError(message, { code: ErrCode.INVALID_CONFIG, detail });
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Boundary-aware check for whether a blob key equals or lies under a prefix.
 *
 * @param {string} key
 * @param {string} prefix
 * @returns {boolean}
 */
function isUnderPrefix(key, prefix) {
  const normalized = prefix.replace(/\/?$/, '/');
  return key === normalized.slice(0, -1) || key.startsWith(normalized);
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isNonNegativeSafeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isPositiveSafeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isContainerLike(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof candidate.getBlobClient === 'function' &&
    typeof candidate.getBlockBlobClient === 'function'
  );
}

/**
 * Normalize the concurrency option into per-phase limits.
 *
 * @param {unknown} value
 * @returns {{ metadata: number, uploads: number, copies: number }}
 */
function resolveConcurrency(value) {
  if (value === undefined) return { ...DEFAULT_CONCURRENCY };

  if (typeof value === 'number') {
    if (!isPositiveSafeInteger(value)) {
      throw invalidConfig(
        'concurrency must be a positive integer or an object of positive integers.',
        { field: 'concurrency', value },
      );
    }
    return { metadata: value, uploads: value, copies: value };
  }

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidConfig(
      'concurrency must be a positive integer or an object of positive integers.',
      { field: 'concurrency', received: typeof value },
    );
  }

  const limits = /** @type {Record<string, unknown>} */ (value);
  /** @type {('metadata'|'uploads'|'copies')[]} */
  const allowed = ['metadata', 'uploads', 'copies'];

  for (const key of Object.keys(limits)) {
    if (!allowed.some((name) => name === key)) {
      throw invalidConfig(`concurrency.${key} is not a supported option.`, {
        field: `concurrency.${key}`,
        supported: allowed,
      });
    }
  }

  /** @type {{ metadata: number, uploads: number, copies: number }} */
  const resolved = { ...DEFAULT_CONCURRENCY };

  for (const key of allowed) {
    const limit = limits[key];
    if (limit === undefined) continue;
    if (!isPositiveSafeInteger(limit)) {
      throw invalidConfig(`concurrency.${key} must be a positive integer.`, {
        field: `concurrency.${key}`,
        value: limit,
      });
    }
    resolved[key] = limit;
  }

  return resolved;
}

/**
 * Merge user options with defaults. Validates required fields, options, and file specs.
 *
 * @param {TarAzureConfig} userOpts
 * @returns {ResolvedConfig}
 * @throws {TarAzureError}
 */
export function resolveConfig(userOpts) {
  if (!userOpts || typeof userOpts !== 'object') {
    throw invalidConfig(
      'Config must be an object with at least "container", "files", and "targetKey".',
      { field: 'config' },
    );
  }

  const missing = [];
  if (!userOpts.container) missing.push('container');
  if (userOpts.files === undefined) missing.push('files');
  if (userOpts.targetKey === undefined) missing.push('targetKey');

  if (missing.length > 0) {
    throw new TarAzureError(
      `Missing required config: ${missing.join(', ')}.`,
      { code: ErrCode.INVALID_CONFIG, detail: { missing } },
    );
  }

  if (!isContainerLike(userOpts.container)) {
    throw invalidConfig(
      'container must be an Azure ContainerClient instance (getBlobClient/getBlockBlobClient methods required).',
      { field: 'container', received: typeof userOpts.container },
    );
  }

  if (!isNonEmptyString(userOpts.targetKey)) {
    throw invalidConfig('targetKey must be a non-empty string.', {
      field: 'targetKey',
      received: typeof userOpts.targetKey,
    });
  }

  if (!Array.isArray(userOpts.files)) {
    throw invalidConfig('files must be an array.', {
      field: 'files',
      received: typeof userOpts.files,
    });
  }

  if (userOpts.workPrefix !== undefined) {
    if (!isNonEmptyString(userOpts.workPrefix)) {
      throw invalidConfig('workPrefix must be a non-empty string when provided.', {
        field: 'workPrefix',
        received: typeof userOpts.workPrefix,
      });
    }
  }

  const workPrefix = (userOpts.workPrefix ?? DEFAULT_WORK_PREFIX).replace(/\/?$/, '/');
  if (
    isUnderPrefix(userOpts.targetKey, workPrefix) ||
    isUnderPrefix(userOpts.targetKey, RESERVED_WORK_ROOT)
  ) {
    throw invalidConfig(
      `targetKey must not be inside the reserved work prefix "${RESERVED_WORK_ROOT}/".`,
      {
        field: 'targetKey',
        workPrefix,
        reservedPrefix: `${RESERVED_WORK_ROOT}/`,
      },
    );
  }

  for (const field of /** @type {const} */ ([
    'lowMemory',
    'validation',
    'largeFileSupport',
  ])) {
    const value = userOpts[field];
    if (value !== undefined && typeof value !== 'boolean') {
      throw invalidConfig(`${field} must be a boolean when provided.`, {
        field,
        received: typeof value,
      });
    }
  }

  if (userOpts.blockSize !== undefined) {
    if (
      !isPositiveSafeInteger(userOpts.blockSize) ||
      userOpts.blockSize > MAX_BLOCK_SIZE
    ) {
      throw invalidConfig(
        `blockSize must be a positive integer no greater than ${MAX_BLOCK_SIZE} bytes (4,000 MiB).`,
        {
          field: 'blockSize',
          value: userOpts.blockSize,
          max: MAX_BLOCK_SIZE,
        },
      );
    }
  }

  if (
    userOpts.sourceSasTtlMs !== undefined &&
    !isPositiveSafeInteger(userOpts.sourceSasTtlMs)
  ) {
    throw invalidConfig('sourceSasTtlMs must be a positive integer when provided.', {
      field: 'sourceSasTtlMs',
      value: userOpts.sourceSasTtlMs,
    });
  }

  if (userOpts.signal !== undefined) {
    const signal = /** @type {any} */ (userOpts.signal);
    if (
      !signal ||
      typeof signal !== 'object' ||
      typeof signal.aborted !== 'boolean' ||
      typeof signal.addEventListener !== 'function' ||
      typeof signal.throwIfAborted !== 'function'
    ) {
      throw invalidConfig('signal must be an AbortSignal when provided.', {
        field: 'signal',
        received: typeof userOpts.signal,
      });
    }
  }

  for (let i = 0; i < userOpts.files.length; i++) {
    const entry = /** @type {unknown} */ (userOpts.files[i]);
    const field = `files[${i}]`;

    if (typeof entry === 'string') {
      if (entry.length === 0) {
        throw invalidConfig(`${field} must be a non-empty string.`, { field, index: i });
      }
      continue;
    }

    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalidConfig(
        `${field} must be a non-empty string or an object with a non-empty "name".`,
        { field, index: i, received: typeof entry },
      );
    }

    const spec = /** @type {Record<string, unknown>} */ (entry);

    if (!isNonEmptyString(spec.name)) {
      throw invalidConfig(`${field}.name must be a non-empty string.`, {
        field: `${field}.name`,
        index: i,
        received: typeof spec.name,
      });
    }

    if (spec.size !== undefined && spec.size !== null && !isNonNegativeSafeInteger(spec.size)) {
      throw invalidConfig(`${field}.size must be a non-negative safe integer.`, {
        field: `${field}.size`,
        index: i,
        value: spec.size,
      });
    }

    if (spec.mtime !== undefined && spec.mtime !== null) {
      const mtime = spec.mtime;
      if (!(mtime instanceof Date) || Number.isNaN(mtime.getTime())) {
        throw invalidConfig(`${field}.mtime must be a valid Date.`, {
          field: `${field}.mtime`,
          index: i,
          value: mtime instanceof Date ? mtime.toString() : typeof mtime,
        });
      }
    }
  }

  const concurrency = resolveConcurrency(userOpts.concurrency);

  return {
    container: /** @type {AzureContainer} */ (userOpts.container),
    targetKey: userOpts.targetKey,
    files: userOpts.files,
    workPrefix,
    blockSize: userOpts.blockSize ?? DEFAULT_BLOCK_SIZE,
    sourceSasTtlMs: userOpts.sourceSasTtlMs ?? DEFAULT_SOURCE_SAS_TTL_MS,
    ...(userOpts.signal ? { signal: userOpts.signal } : {}),
    lowMemory: userOpts.lowMemory ?? false,
    validation: userOpts.validation ?? true,
    largeFileSupport: userOpts.largeFileSupport ?? true,
    concurrency,
  };
}
