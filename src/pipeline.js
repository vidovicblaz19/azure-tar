import { randomUUID } from 'node:crypto';
import {
  resolveFiles,
  resolveFilesPaged,
  getResultMeta,
  commitBlocks,
} from './azure.js';
import { buildBlockPlan, MAX_LOCAL_BLOCK_SIZE } from './planner.js';
import { stagePlanBlocks, SourceAccessProvider } from './staging.js';
import { SegmentWriter } from './segments.js';
import { CLEANUP_CONCURRENCY } from './concurrency.js';
import {
  MAX_BLOCK_SIZE,
  MAX_COMMITTED_BLOCKS,
  MAX_UNCOMMITTED_BLOCKS,
} from './limits.js';

/**
 * @typedef {import('./config.js').ResolvedConfig} ResolvedConfig
 * @typedef {import('./index.js').TarResult} TarResult
 * @typedef {import('./planner.js').PlannedBlock} PlannedBlock
 * @typedef {import('./planner.js').PlanOptions} PlanOptions
 */

/**
 * @typedef {object} RuntimeOptions
 * @property {number} [maxBlocksPerCommit] - Internal block cap per committed blob (tests)
 * @property {number} [maxLocalBlockSize] - Internal local block cap (tests)
 * @property {number} [pageSize] - Metadata/plan page size (default 500)
 * @property {string} [runToken] - Deterministic work-prefix token (tests)
 */

/**
 * @typedef {object} ResolvedRuntime
 * @property {number} maxBlocks
 * @property {number} pageSize
 * @property {number} maxLocalBlockSize
 * @property {string} runToken
 */

/**
 * @param {RuntimeOptions} runtime
 * @returns {ResolvedRuntime}
 */
function resolveRuntime(runtime) {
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

  return {
    maxBlocks,
    pageSize,
    maxLocalBlockSize,
    runToken: runtime.runToken ?? randomUUID(),
  };
}

/**
 * Run the archive build for an already-resolved configuration.
 *
 * @param {ResolvedConfig} cfg
 * @param {RuntimeOptions} [runtime]
 * @returns {Promise<TarResult>}
 */
export async function runArchive(cfg, runtime = {}) {
  if (cfg.signal?.aborted) cfg.signal.throwIfAborted();
  const resolved = resolveRuntime(runtime);
  const container = cfg.container;
  const sourceAccess = new SourceAccessProvider(container, {
    sasTtlMs: cfg.sourceSasTtlMs,
    signal: cfg.signal,
  });

  /** @type {import('@azure/storage-blob').BlockBlobCommitBlockListOptions | undefined} */
  const commitOptions = cfg.signal
    ? { abortSignal: cfg.signal }
    : undefined;

  const writer = new SegmentWriter({
    container,
    workBase: `${cfg.workPrefix}${resolved.runToken}/`,
    maxBlocks: resolved.maxBlocks,
    segmented: cfg.lowMemory,
    cleanupLimit: CLEANUP_CONCURRENCY,
    stage: (blocks, targetKey) =>
      stagePlanBlocks({
        container,
        cfg,
        plan: blocks,
        targetKey,
        sourceAccess,
      }),
    commit: (targetKey, blockIds) =>
      commitBlocks(container, targetKey, blockIds, commitOptions),
  });

  let nextBlockIndex = 0;

  /**
   * @param {number} startIndex
   * @param {boolean} includeEndBlocks
   * @returns {PlanOptions}
   */
  function commonPlanOptions(startIndex, includeEndBlocks) {
    return {
      largeFileSupport: cfg.largeFileSupport,
      blockSize: cfg.blockSize,
      maxLocalBlockSize: resolved.maxLocalBlockSize,
      includeEndBlocks,
      startIndex,
    };
  }

  async function appendEndBlocks() {
    const endPlan = buildBlockPlan(
      [],
      commonPlanOptions(nextBlockIndex, true),
    );
    nextBlockIndex += endPlan.length;
    await writer.append(endPlan);
  }

  try {
    if (cfg.lowMemory) {
      for await (const page of resolveFilesPaged(
        container,
        cfg.files,
        cfg.concurrency.metadata,
        resolved.pageSize,
        cfg.signal,
      )) {
        const plan = buildBlockPlan(
          page,
          commonPlanOptions(nextBlockIndex, false),
        );
        nextBlockIndex += plan.length;
        await writer.append(plan);
        await writer.flushPendingLeaf();
      }
      await appendEndBlocks();
    } else {
      const files = await resolveFiles(
        container,
        cfg.files,
        cfg.concurrency.metadata,
        cfg.signal,
      );
      for (let i = 0; i < files.length; i += resolved.pageSize) {
        const chunk = files.slice(i, i + resolved.pageSize);
        const isLastChunk = i + resolved.pageSize >= files.length;
        const plan = buildBlockPlan(
          chunk,
          commonPlanOptions(nextBlockIndex, isLastChunk),
        );
        nextBlockIndex += plan.length;
        await writer.append(plan);
      }
      if (files.length === 0) {
        await appendEndBlocks();
      }
    }

    const targetBlocks = await writer.finalize();
    await stagePlanBlocks({
      container,
      cfg,
      plan: targetBlocks,
      targetKey: cfg.targetKey,
      sourceAccess,
    });
    await commitBlocks(
      container,
      cfg.targetKey,
      targetBlocks.map((block) => block.blockId),
      commitOptions,
    );

    return await getResultMeta(container, cfg.targetKey, cfg.signal);
  } finally {
    await writer.cleanup();
  }
}
