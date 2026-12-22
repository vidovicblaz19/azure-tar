import {
  DEFAULT_BLOCK_SIZE,
  MAX_BLOCK_BLOB_BYTES,
  MAX_BLOCK_SIZE,
} from './limits.js';
import { encodeHeader, encodeLongLinkHeader, pad512 } from './tar.js';
import { TarAzureError, ErrCode } from './errors.js';

/**
 * @typedef {import('./azure.js').AzureBlobInfo} AzureBlobInfo
 */

/**
 * @typedef {object} LocalBlock
 * @property {'local'} kind
 * @property {string} blockId
 * @property {Buffer} bytes
 */

/**
 * @typedef {object} CopyBlock
 * @property {'copy'} kind
 * @property {string} blockId
 * @property {string} blobName
 * @property {number} offset
 * @property {number} count
 * @property {string} [etag]
 * @property {string} [versionId]
 * @property {Uint8Array} [sourceContentMD5] - MD5 for full-blob copies when available
 */

/** @typedef {LocalBlock | CopyBlock} PlannedBlock */

/**
 * @typedef {object} PlanOptions
 * @property {boolean} [largeFileSupport] - Use GNU base-256 for entries >= 8 GiB (default true)
 * @property {number} [blockSize] - Maximum source copy block size in bytes (default 256 MiB)
 * @property {number} [maxLocalBlockSize] - Internal cap for coalesced local blocks (default 4 MiB)
 * @property {boolean} [includeEndBlocks] - Append the 1024-byte end marker (default true)
 * @property {number} [startIndex] - Starting block ID counter (default 0)
 */

/** Maximum bytes combined into one staged local block. */
export const MAX_LOCAL_BLOCK_SIZE = 4 * 1024 * 1024;

/**
 * @param {PlannedBlock} block
 * @returns {block is LocalBlock}
 */
export function isLocalBlock(block) {
  return block.kind === 'local';
}

/**
 * @param {PlannedBlock} block
 * @returns {block is CopyBlock}
 */
export function isCopyBlock(block) {
  return block.kind === 'copy';
}

/**
 * Create a fixed-width base64 block ID.
 *
 * The encoded ID is always 16 characters (12 raw bytes): one kind byte,
 * three reserved zero bytes, and an 8-byte big-endian counter.
 *
 * @param {number} index
 * @param {'local'|'copy'} kind
 * @returns {string}
 */
export function makeBlockId(index, kind) {
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError(`Block index must be a non-negative integer, got ${index}.`);
  }

  const buf = Buffer.alloc(12);
  buf[0] = kind === 'local' ? 1 : 2;
  buf.writeBigUInt64BE(BigInt(index), 4);
  return buf.toString('base64');
}

/**
 * Plan an ordered Azure block list for a tar archive.
 *
 * Local tar bytes (headers, LongLink records, padding, end blocks) are
 * coalesced into local blocks. Source data becomes copy blocks split at
 * `blockSize`. The end-of-archive marker is always two 512-byte zero blocks.
 *
 * @param {AzureBlobInfo[]} files
 * @param {PlanOptions} [opts]
 * @returns {PlannedBlock[]}
 */
export function buildBlockPlan(files, opts = {}) {
  const largeFileSupport = opts.largeFileSupport ?? true;
  const blockSize = opts.blockSize ?? DEFAULT_BLOCK_SIZE;
  const maxLocalBlockSize = opts.maxLocalBlockSize ?? MAX_LOCAL_BLOCK_SIZE;
  const includeEndBlocks = opts.includeEndBlocks ?? true;
  const startIndex = opts.startIndex ?? 0;

  if (!Number.isInteger(blockSize) || blockSize < 1) {
    throw new RangeError(`blockSize must be a positive integer, got ${blockSize}.`);
  }
  if (blockSize > MAX_BLOCK_SIZE) {
    throw new RangeError(
      `blockSize ${blockSize} exceeds the maximum block size of ${MAX_BLOCK_SIZE} bytes.`,
    );
  }
  if (!Number.isInteger(maxLocalBlockSize) || maxLocalBlockSize < 1) {
    throw new RangeError(
      `maxLocalBlockSize must be a positive integer, got ${maxLocalBlockSize}.`,
    );
  }
  if (maxLocalBlockSize > MAX_BLOCK_SIZE) {
    throw new RangeError(
      `maxLocalBlockSize ${maxLocalBlockSize} exceeds the maximum block size of ${MAX_BLOCK_SIZE} bytes.`,
    );
  }
  if (!Number.isInteger(startIndex) || startIndex < 0) {
    throw new RangeError(
      `startIndex must be a non-negative integer, got ${startIndex}.`,
    );
  }

  /** @type {PlannedBlock[]} */
  const blocks = [];
  /** @type {Buffer[]} */
  let localChunks = [];
  let localLength = 0;
  let blockIndex = startIndex;
  let plannedBytes = 0;

  /**
   * @param {number} additional
   */
  function ensureCapacity(additional) {
    if (!Number.isSafeInteger(additional) || additional < 0) {
      throw new TarAzureError(`Invalid tar entry size: ${additional}.`, {
        code: ErrCode.INVALID_SIZE,
        detail: { size: additional },
      });
    }
    if (additional > MAX_BLOCK_BLOB_BYTES - plannedBytes) {
      throw new TarAzureError(
        `Archive exceeds Azure's maximum block blob size (${MAX_BLOCK_BLOB_BYTES} bytes).`,
        {
          code: ErrCode.FILE_TOO_LARGE,
          detail: {
            plannedBytes,
            additionalBytes: additional,
            maxArchiveBytes: MAX_BLOCK_BLOB_BYTES,
          },
        },
      );
    }
    plannedBytes += additional;
  }

  /**
   * @param {'local'|'copy'} kind
   * @returns {string}
   */
  function allocateBlockId(kind) {
    return makeBlockId(blockIndex++, kind);
  }

  function flushLocal() {
    if (localLength === 0) return;
    const bytes =
      localChunks.length === 1
        ? localChunks[0]
        : Buffer.concat(localChunks, localLength);
    blocks.push({
      kind: 'local',
      blockId: allocateBlockId('local'),
      bytes,
    });
    localChunks = [];
    localLength = 0;
  }

  /**
   * @param {Buffer} bytes
   */
  function pushLocal(bytes) {
    if (bytes.length === 0) return;
    ensureCapacity(bytes.length);
    let offset = 0;
    while (offset < bytes.length) {
      const remaining = maxLocalBlockSize - localLength;
      if (remaining === 0) {
        flushLocal();
        continue;
      }
      const take = Math.min(remaining, bytes.length - offset);
      localChunks.push(
        offset === 0 && take === bytes.length
          ? bytes
          : bytes.subarray(offset, offset + take),
      );
      localLength += take;
      offset += take;
      if (localLength >= maxLocalBlockSize) {
        flushLocal();
      }
    }
  }

  for (const file of files) {
    if (
      !Number.isSafeInteger(file.size) ||
      file.size < 0
    ) {
      throw new TarAzureError(`Invalid tar entry size: ${file.size}.`, {
        code: ErrCode.INVALID_SIZE,
        detail: { name: file.name, size: file.size },
      });
    }

    const nameBytes = Buffer.byteLength(file.name, 'utf8');

    if (nameBytes >= 100) {
      pushLocal(encodeLongLinkHeader(file.name));
      const llBodyLen = pad512(nameBytes + 1);
      const llBody = Buffer.alloc(llBodyLen);
      llBody.write(file.name + '\0', 0, 'utf8');
      pushLocal(llBody);
    }

    pushLocal(
      encodeHeader(
        { name: file.name, size: file.size, mtime: file.updated },
        { largeFileSupport },
      ),
    );

    if (file.size > 0) {
      flushLocal();
      ensureCapacity(file.size);
      for (let offset = 0; offset < file.size; offset += blockSize) {
        const count = Math.min(blockSize, file.size - offset);
        /** @type {CopyBlock} */
        const block = {
          kind: 'copy',
          blockId: allocateBlockId('copy'),
          blobName: file.name,
          offset,
          count,
        };
        if (file.etag !== undefined) block.etag = file.etag;
        if (file.versionId !== undefined) block.versionId = file.versionId;
        if (file.contentMD5 && offset === 0 && count === file.size) {
          block.sourceContentMD5 = file.contentMD5;
        }
        blocks.push(block);
      }
    }

    const padLen = pad512(file.size) - file.size || 0;
    if (padLen > 0) {
      pushLocal(Buffer.alloc(padLen));
    }
  }

  if (includeEndBlocks) {
    // Two 512-byte zero blocks terminate the archive.
    pushLocal(Buffer.alloc(1024));
  }
  flushLocal();

  return blocks;
}
