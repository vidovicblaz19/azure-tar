import { createHash } from 'node:crypto';
import {
  BlobSASPermissions,
  StorageOAuthScopes,
  StorageSharedKeyCredential,
} from '@azure/storage-blob';
import {
  mapLimit,
  METADATA_CONCURRENCY,
} from './concurrency.js';
import { TarAzureError } from './errors.js';

/**
 * @typedef {import('@azure/storage-blob').ContainerClient} AzureContainer
 * @typedef {import('./config.js').TarFileSpec} TarFileSpec
 * @typedef {import('./index.js').TarResult} TarResult
 */

/**
 * Metadata for a source blob.
 *
 * @typedef {object} AzureBlobInfo
 * @property {string}     name
 * @property {number}     size
 * @property {Date}       updated
 * @property {string}     [etag]
 * @property {string}     [versionId]
 * @property {Uint8Array} [contentMD5]
 * @property {string}     [accessTier]
 */

/**
 * @typedef {object} SourceCopyOptions
 * @property {Date}   [expiresOn]   - Explicit expiry time for a shared-key SAS source URL
 * @property {number} [sasExpiryMs] - Relative expiry in milliseconds for a shared-key SAS URL (default 1 hour)
 * @property {string} [versionId]   - Pin the source URL to a specific blob version when available
 */

/**
 * @typedef {object} SourceCopyAccess
 * @property {string} sourceUrl
 * @property {import('@azure/storage-blob').HttpAuthorization} [sourceAuthorization]
 */

/** Default lifetime of a generated source SAS URL (1 hour). */
const DEFAULT_SOURCE_SAS_TTL_MS = 60 * 60 * 1000;

/**
 * Detect a shared-key credential without relying only on `instanceof`, so
 * consumers with a duplicate copy of `@azure/storage-blob` still get SAS URLs.
 *
 * @param {unknown} credential
 * @returns {boolean}
 */
function isSharedKeyCredential(credential) {
  if (!credential || typeof credential !== 'object') return false;
  if (credential instanceof StorageSharedKeyCredential) return true;
  const candidate = /** @type {Record<string, unknown>} */ (credential);
  return (
    typeof candidate.accountName === 'string' &&
    typeof candidate.computeHMACSHA256 === 'function'
  );
}

/**
 * Fetch metadata for one blob using getProperties().
 *
 * @param {AzureContainer} container
 * @param {string} name
 * @param {Date} [fallbackMtime]
 * @returns {Promise<AzureBlobInfo>}
 */
export async function getBlobInfo(container, name, fallbackMtime) {
  const props = await container.getBlobClient(name).getProperties();

  /** @type {AzureBlobInfo} */
  const info = {
    name,
    size: typeof props.contentLength === 'number' ? props.contentLength : 0,
    updated: props.lastModified ?? fallbackMtime ?? new Date(),
  };

  if (props.etag !== undefined) info.etag = props.etag;
  if (props.versionId !== undefined) info.versionId = props.versionId;
  if (props.contentMD5 !== undefined) info.contentMD5 = props.contentMD5;
  if (props.accessTier !== undefined) info.accessTier = props.accessTier;

  return info;
}

/**
 * Resolve blob names / specs into full AzureBlobInfo by fetching
 * metadata for any entries missing size.
 *
 * @param {AzureContainer} container
 * @param {(string|TarFileSpec)[]} entries
 * @param {number} [limit] - Max concurrent metadata requests
 * @returns {Promise<AzureBlobInfo[]>}
 */
export async function resolveFiles(
  container,
  entries,
  limit = METADATA_CONCURRENCY,
) {
  return mapLimit(entries, limit, async (entry) => {
    if (typeof entry === 'string') {
      return getBlobInfo(container, entry);
    }
    if (entry.size != null) {
      return {
        name: entry.name,
        size: entry.size,
        updated: entry.mtime ?? new Date(),
      };
    }
    return getBlobInfo(container, entry.name, entry.mtime);
  });
}

/**
 * Resolve files page by page for low-memory mode.
 *
 * @param {AzureContainer} container
 * @param {(string|TarFileSpec)[]} entries
 * @param {number} [limit] - Max concurrent metadata requests
 * @param {number} [pageSize]
 * @yields {AzureBlobInfo[]}
 */
export async function* resolveFilesPaged(
  container,
  entries,
  limit = METADATA_CONCURRENCY,
  pageSize = 500,
) {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError(`pageSize must be a positive integer, got ${pageSize}.`);
  }

  for (let i = 0; i < entries.length; i += pageSize) {
    yield await resolveFiles(container, entries.slice(i, i + pageSize), limit);
  }
}

/**
 * Read result metadata from the committed destination blob.
 *
 * @param {AzureContainer} container
 * @param {string} key
 * @returns {Promise<TarResult>}
 */
export async function getResultMeta(container, key) {
  const props = await container.getBlockBlobClient(key).getProperties();

  /** @type {TarResult} */
  const result = {
    key,
    size: typeof props.contentLength === 'number' ? props.contentLength : 0,
    etag: props.etag ?? '',
    lastModified: props.lastModified ?? new Date(),
  };

  if (props.versionId !== undefined) result.versionId = props.versionId;

  return result;
}

/**
 * Build source URL / authorization for Put Block From URL.
 *
 * Shared-key clients get a short-lived read SAS URL. TokenCredential-based
 * clients use the blob URL plus a Bearer `sourceAuthorization` entry. Public
 * or pre-authorized clients use the blob URL as-is. No SAS tokens or bearer
 * tokens are logged or included in thrown error messages by this module.
 *
 * @param {AzureContainer} container
 * @param {string} blobName
 * @param {SourceCopyOptions} [opts]
 * @returns {Promise<SourceCopyAccess>}
 */
export async function getSourceCopyAccess(container, blobName, opts = {}) {
  const baseClient = container.getBlobClient(blobName);
  const client = opts.versionId
    ? baseClient.withVersion(opts.versionId)
    : baseClient;
  const credential = container.credential;

  if (isSharedKeyCredential(credential)) {
    const expiresOn =
      opts.expiresOn ??
      new Date(Date.now() + (opts.sasExpiryMs ?? DEFAULT_SOURCE_SAS_TTL_MS));
    const sourceUrl = await client.generateSasUrl({
      permissions: BlobSASPermissions.parse('r'),
      expiresOn,
    });
    return { sourceUrl };
  }

  if (credential && typeof (/** @type {any} */ (credential).getToken) === 'function') {
    const tokenCredential =
      /** @type {import('@azure/core-auth').TokenCredential} */ (credential);
    const token = await tokenCredential.getToken(StorageOAuthScopes);
    if (!token || !token.token) {
      throw new TarAzureError(
        'Failed to acquire an access token for Azure source copy authorization.',
        { detail: { reason: 'empty-token' } },
      );
    }
    return {
      sourceUrl: client.url,
      sourceAuthorization: {
        scheme: 'Bearer',
        value: token.token,
      },
    };
  }

  return { sourceUrl: client.url };
}

/**
 * Delete a blob if it exists.
 *
 * @param {AzureContainer} container
 * @param {string} name
 * @returns {Promise<boolean>} true when a blob was deleted
 */
export async function deleteBlobIfExists(container, name) {
  const response = await container.getBlobClient(name).deleteIfExists();
  return response.succeeded;
}

/**
 * Stage a local block on the destination block blob.
 *
 * When validation is enabled, sends an MD5 checksum for the block content
 * via `transactionalContentMD5`.
 *
 * @param {AzureContainer} container
 * @param {string} blobName
 * @param {string} blockId
 * @param {Buffer} bytes
 * @param {object} [opts]
 * @param {boolean} [opts.validation] - Enable transactional MD5 validation (default true)
 * @returns {Promise<void>}
 */
export async function stageLocalBlock(
  container,
  blobName,
  blockId,
  bytes,
  opts,
) {
  /** @type {import('@azure/storage-blob').BlockBlobStageBlockOptions} */
  const options = {};
  if (opts?.validation ?? true) {
    options.transactionalContentMD5 = createHash('md5').update(bytes).digest();
  }

  await container
    .getBlockBlobClient(blobName)
    .stageBlock(blockId, bytes, bytes.length, options);
}

/**
 * Stage a server-side source range block with Put Block From URL.
 *
 * @param {AzureContainer} container
 * @param {string} blobName
 * @param {string} blockId
 * @param {string} sourceUrl
 * @param {number} offset
 * @param {number} count
 * @param {import('@azure/storage-blob').BlockBlobStageBlockFromURLOptions} [options]
 * @returns {Promise<void>}
 */
export async function stageSourceRange(
  container,
  blobName,
  blockId,
  sourceUrl,
  offset,
  count,
  options,
) {
  await container
    .getBlockBlobClient(blobName)
    .stageBlockFromURL(blockId, sourceUrl, offset, count, options);
}

/**
 * Commit an ordered block list to the destination blob.
 *
 * @param {AzureContainer} container
 * @param {string} blobName
 * @param {string[]} blockIds
 * @param {import('@azure/storage-blob').BlockBlobCommitBlockListOptions} [options]
 * @returns {Promise<void>}
 */
export async function commitBlocks(container, blobName, blockIds, options) {
  await container
    .getBlockBlobClient(blobName)
    .commitBlockList(blockIds, options);
}

export {};
