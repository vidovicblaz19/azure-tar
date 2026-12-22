import {
  resolveFiles,
  resolveFilesPaged,
  getResultMeta,
  getSourceCopyAccess,
  stageLocalBlock,
  stageSourceRange,
  commitBlocks,
  deleteBlobIfExists,
} from './azure.js';
import { resolveConfig } from './config.js';
import { buildBlockPlan, makeBlockId, MAX_LOCAL_BLOCK_SIZE } from './planner.js';
import { mapLimit } from './concurrency.js';
import {
  MAX_BLOCK_SIZE,
  MAX_COMMITTED_BLOCKS,
  MAX_UNCOMMITTED_BLOCKS,
} from './limits.js';
import { TarAzureError, ErrCode } from './errors.js';

export { TarAzureError, ErrCode };

/**
 * @typedef {import('./config.js').TarAzureConfig} TarAzureConfig
 * @typedef {import('./config.js').TarFileSpec} TarFileSpec
 * @typedef {import('./config.js').TarConcurrency} TarConcurrency
 * @typedef {import('./config.js').ResolvedConfig} ResolvedConfig
 * @typedef {import('./azure.js').AzureContainer} AzureContainer
 * @typedef {import('./azure.js').AzureBlobInfo} AzureBlobInfo
 * @typedef {import('./azure.js').SourceCopyAccess} SourceCopyAccess
 * @typedef {import('./planner.js').PlannedBlock} PlannedBlock
 * @typedef {import('./planner.js').LocalBlock} LocalBlock
 * @typedef {import('./planner.js').CopyBlock} CopyBlock
 * @typedef {import('./planner.js').PlanOptions} PlanOptions
 * @typedef {import('./errors.js').ErrCodeValue} ErrCodeValue
 */

/**
 * Result metadata for a committed tar blob.
 *
 * @typedef {object} TarResult
 * @property {string} key
 * @property {number} size
 * @property {string} etag
 * @property {Date}   lastModified
 * @property {string} [versionId]
 */

/**
 * @typedef {object} SegmentRef
 * @property {string} key
 * @property {number} size
 */

/**
 * @typedef {object} RuntimeOptions
 * @property {number} [maxBlocksPerCommit] - Internal block cap per committed blob (tests)
 * @property {number} [maxLocalBlockSize] - Internal local block cap (tests)
 * @property {number} [pageSize] - Metadata/plan page size (default 500)
 * @property {string} [runToken] - Deterministic work-prefix token (tests)
 */

/**
 * @param {number} [len]
 * @returns {string}
 */
function defaultRunToken(len = 6) {
  const rnd = Math.random().toString(36).slice(2, 2 + len);
  const ts = Date.now().toString(36).slice(-4);
  return `${rnd}${ts}`;
}

/**
 * Delete segment blobs by their known keys. Best-effort; never throws.
 *
 * Process crashes and lost hosts cannot run this cleanup, so production
 * callers should also configure an Azure Blob Storage lifecycle-management
 * policy for `workPrefix` (see README).
 *
 * @param {AzureContainer} container
 * @param {string[]} keys
 * @returns {Promise<void>}
 */
async function cleanupSegments(container, keys) {
  if (keys.length === 0) return;
  await Promise.allSettled(keys.map((key) => deleteBlobIfExists(container, key)));
}

/**
 * Create a tar archive from Azure blobs using server-side block staging.
 *
 * @param {TarAzureConfig} opts
 * @param {RuntimeOptions} [runtime] - Internal/test overrides
 * @returns {Promise<TarResult>}
 *
 * @throws {TarAzureError} on invalid config or file specs
 * @throws Azure API errors pass through unwrapped
 */
export async function createTar(opts, runtime = {}) {
  const cfg = resolveConfig(opts);
  const maxBlocks = runtime.maxBlocksPerCommit ?? MAX_COMMITTED_BLOCKS;
  const maxAllowedBlocks = Math.min(
    MAX_COMMITTED_BLOCKS,
    MAX_UNCOMMITTED_BLOCKS,
  );
  if (!Number.isInteger(maxBlocks) || maxBlocks < 2 || maxBlocks > maxAllowedBlocks) {
    throw new RangeError(
      `maxBlocksPerCommit must be an integer between 2 and ${maxAllowedBlocks}, got ${maxBlocks}.`,
    );
  }

  const pageSize = runtime.pageSize ?? 500;
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError(
      `pageSize must be a positive integer, got ${pageSize}.`,
    );
  }

  const maxLocalBlockSize = runtime.maxLocalBlockSize ?? MAX_LOCAL_BLOCK_SIZE;
  if (
    !Number.isInteger(maxLocalBlockSize) ||
    maxLocalBlockSize < 1 ||
    maxLocalBlockSize > MAX_BLOCK_SIZE
  ) {
    throw new RangeError(
      `maxLocalBlockSize must be a positive integer no greater than ${MAX_BLOCK_SIZE}, got ${maxLocalBlockSize}.`,
    );
  }

  const container = cfg.container;
  const token = runtime.runToken ?? defaultRunToken();
  const workBase = `${cfg.workPrefix}${token}/`;

  /** @type {string[]} */
  const segmentKeys = [];
  /** @type {Map<string, Promise<SourceCopyAccess>>} */
  const sourceAccessCache = new Map();

  /**
   * @param {CopyBlock} block
   * @returns {Promise<SourceCopyAccess>}
   */
  function sourceAccessFor(block) {
    const cacheKey = `${block.blobName}\0${block.versionId ?? ''}`;
    let pending = sourceAccessCache.get(cacheKey);
    if (!pending) {
      pending = getSourceCopyAccess(
        container,
        block.blobName,
        block.versionId ? { versionId: block.versionId } : undefined,
      );
      sourceAccessCache.set(cacheKey, pending);
    }
    return pending;
  }

  /**
   * Stage a plan's blocks on a blob with bounded phase concurrency.
   *
   * @param {PlannedBlock[]} plan
   * @param {string} targetKey
   * @returns {Promise<void>}
   */
  async function stagePlanBlocks(plan, targetKey) {
    /** @type {LocalBlock[]} */
    const localBlocks = [];
    /** @type {CopyBlock[]} */
    const copyBlocks = [];
    for (const block of plan) {
      if (block.kind === 'local') localBlocks.push(block);
      else copyBlocks.push(block);
    }

    /** @type {unknown} */
    let firstError;
    /**
     * @param {() => Promise<void>} fn
     * @returns {Promise<void>}
     */
    async function guarded(fn) {
      if (firstError) throw firstError;
      try {
        await fn();
      } catch (error) {
        if (!firstError) firstError = error;
        throw error;
      }
    }

    const localPromise = mapLimit(
      localBlocks,
      cfg.concurrency.uploads,
      (block) =>
        guarded(async () => {
          await stageLocalBlock(
            container,
            targetKey,
            block.blockId,
            block.bytes,
            { validation: cfg.validation },
          );
        }),
    );

    const copyPromise = mapLimit(
      copyBlocks,
      cfg.concurrency.copies,
      (block) =>
        guarded(async () => {
          const access = await sourceAccessFor(block);
          /** @type {import('@azure/storage-blob').BlockBlobStageBlockFromURLOptions} */
          const options = {};
          if (access.sourceAuthorization) {
            options.sourceAuthorization = access.sourceAuthorization;
          }
          if (cfg.validation && block.sourceContentMD5) {
            options.sourceContentMD5 = block.sourceContentMD5;
          }
          await stageSourceRange(
            container,
            targetKey,
            block.blockId,
            access.sourceUrl,
            block.offset,
            block.count,
            options,
          );
        }),
    );

    const results = await Promise.allSettled([localPromise, copyPromise]);
    if (firstError) throw firstError;
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
  }

  /**
   * @param {PlannedBlock[]} blocks
   * @returns {number}
   */
  function planBytes(blocks) {
    let total = 0;
    for (const block of blocks) {
      total += block.kind === 'local' ? block.bytes.length : block.count;
    }
    return total;
  }

  /** @type {Map<number, number>} */
  const segmentCounters = new Map();

  /**
   * @param {number} level
   * @returns {string}
   */
  function nextSegmentKey(level) {
    const index = segmentCounters.get(level) ?? 0;
    segmentCounters.set(level, index + 1);
    return `${workBase}seg-l${level}-${String(index).padStart(5, '0')}`;
  }

  /**
   * Stage and commit a segment blob.
   *
   * @param {PlannedBlock[]} blocks
   * @param {number} level
   * @returns {Promise<SegmentRef>}
   */
  async function createSegment(blocks, level) {
    const key = nextSegmentKey(level);
    segmentKeys.push(key);
    await stagePlanBlocks(blocks, key);
    await commitBlocks(
      container,
      key,
      blocks.map((block) => block.blockId),
    );
    return { key, size: planBytes(blocks) };
  }

  /**
   * Stage and commit the final destination blob.
   *
   * @param {PlannedBlock[]} blocks
   * @returns {Promise<void>}
   */
  async function commitBlocksToTarget(blocks) {
    if (blocks.length > maxBlocks) {
      throw new TarAzureError(
        `Block list for target blob has ${blocks.length} blocks, exceeding the limit of ${maxBlocks}.`,
        {
          code: ErrCode.FILE_TOO_LARGE,
          detail: { blocks: blocks.length, maxBlocks },
        },
      );
    }

    await stagePlanBlocks(blocks, cfg.targetKey);
    const targetExisted = await container
      .getBlobClient(cfg.targetKey)
      .exists();

    try {
      await commitBlocks(
        container,
        cfg.targetKey,
        blocks.map((block) => block.blockId),
      );
    } catch (error) {
      if (!targetExisted) {
        await deleteBlobIfExists(container, cfg.targetKey).catch(() => {});
      }
      throw error;
    }
  }

  /**
   * Build a copy-block plan stitching a list of segment blobs together.
   *
   * @param {SegmentRef[]} segments
   * @returns {CopyBlock[]}
   */
  function buildStitchPlan(segments) {
    /** @type {CopyBlock[]} */
    const blocks = [];
    let index = 0;
    for (const segment of segments) {
      for (let offset = 0; offset < segment.size; offset += MAX_BLOCK_SIZE) {
        const count = Math.min(MAX_BLOCK_SIZE, segment.size - offset);
        blocks.push({
          kind: 'copy',
          blockId: makeBlockId(index++, 'copy'),
          blobName: segment.key,
          offset,
          count,
        });
      }
    }
    return blocks;
  }

  /** @type {PlannedBlock[]} */
  let pendingBlocks = [];
  /** @type {SegmentRef[]} */
  const leafSegments = [];
  let segmented = cfg.lowMemory;

  async function flushPendingLeaf() {
    if (pendingBlocks.length === 0) return;
    const blocks = pendingBlocks;
    pendingBlocks = [];
    const ref = await createSegment(blocks, 0);
    leafSegments.push(ref);
  }

  /**
   * @param {PlannedBlock[]} blocks
   * @returns {Promise<void>}
   */
  async function appendBlocks(blocks) {
    for (const block of blocks) {
      pendingBlocks.push(block);

      if (segmented) {
        if (pendingBlocks.length >= maxBlocks) {
          await flushPendingLeaf();
        }
      } else if (pendingBlocks.length > maxBlocks) {
        segmented = true;
        const first = pendingBlocks.slice(0, maxBlocks);
        pendingBlocks = pendingBlocks.slice(maxBlocks);
        const ref = await createSegment(first, 0);
        leafSegments.push(ref);
      }
    }
  }

  /**
   * @param {number} startIndex
   * @param {boolean} includeEndBlocks
   * @returns {PlanOptions}
   */
  function commonPlanOptions(startIndex, includeEndBlocks) {
    return {
      largeFileSupport: cfg.largeFileSupport,
      blockSize: cfg.blockSize,
      maxLocalBlockSize,
      includeEndBlocks,
      startIndex,
    };
  }

  let nextBlockIndex = 0;

  async function appendEndBlocks() {
    const endPlan = buildBlockPlan(
      [],
      commonPlanOptions(nextBlockIndex, true),
    );
    nextBlockIndex += endPlan.length;
    await appendBlocks(endPlan);
  }

  /**
   * Stitch leaf segments into the final target, adding intermediate levels
   * when the resulting block list would exceed the commit limit.
   *
   * @returns {Promise<void>}
   */
  async function commitSegmentedTarget() {
    /** @type {SegmentRef[]} */
    let currentSegments = leafSegments;
    let level = 1;

    while (true) {
      const plan = buildStitchPlan(currentSegments);
      if (plan.length <= maxBlocks) {
        await commitBlocksToTarget(plan);
        return;
      }

      /** @type {SegmentRef[]} */
      const parentSegments = [];
      for (let i = 0; i < plan.length; i += maxBlocks) {
        const chunk = plan.slice(i, i + maxBlocks);
        const ref = await createSegment(chunk, level);
        parentSegments.push(ref);
      }

      if (parentSegments.length >= currentSegments.length) {
        throw new TarAzureError(
          'Archive exceeds Azure block limits even after intermediate segmentation.',
          {
            code: ErrCode.FILE_TOO_LARGE,
            detail: {
              requiredBlocks: plan.length,
              maxBlocksPerCommit: maxBlocks,
            },
          },
        );
      }

      currentSegments = parentSegments;
      level++;
    }
  }

  try {
    if (cfg.lowMemory) {
      for await (const page of resolveFilesPaged(
        container,
        cfg.files,
        cfg.concurrency.metadata,
        pageSize,
      )) {
        const plan = buildBlockPlan(
          page,
          commonPlanOptions(nextBlockIndex, false),
        );
        nextBlockIndex += plan.length;
        await appendBlocks(plan);
        await flushPendingLeaf();
      }
      await appendEndBlocks();
    } else {
      const files = await resolveFiles(
        container,
        cfg.files,
        cfg.concurrency.metadata,
      );
      for (let i = 0; i < files.length; i += pageSize) {
        const chunk = files.slice(i, i + pageSize);
        const isLastChunk = i + pageSize >= files.length;
        const plan = buildBlockPlan(
          chunk,
          commonPlanOptions(nextBlockIndex, isLastChunk),
        );
        nextBlockIndex += plan.length;
        await appendBlocks(plan);
      }
      if (files.length === 0) {
        await appendEndBlocks();
      }
    }

    if (segmented) {
      await flushPendingLeaf();
      await commitSegmentedTarget();
    } else {
      await commitBlocksToTarget(pendingBlocks);
    }

    return await getResultMeta(container, cfg.targetKey);
  } finally {
    await cleanupSegments(container, segmentKeys);
  }
}
