import { resolveConfig } from './config.js';
import {
  resolveFiles,
  getResultMeta,
  getSourceCopyAccess,
  stageLocalBlock,
  stageSourceRange,
  commitBlocks,
  deleteBlobIfExists,
} from './azure.js';
import { buildBlockPlan } from './planner.js';
import { mapLimit } from './concurrency.js';

export { TarAzureError, ErrCode } from './errors.js';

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
 * Stage every block in the planned order with bounded per-phase concurrency.
 *
 * @param {object} opts
 * @param {AzureContainer} opts.container
 * @param {ResolvedConfig} opts.cfg
 * @param {PlannedBlock[]} opts.plan
 * @param {AzureBlobInfo[]} opts.files
 * @param {string} opts.targetKey
 * @returns {Promise<void>}
 */
async function stagePlan({ container, cfg, plan, files, targetKey }) {
  /** @type {LocalBlock[]} */
  const localBlocks = [];
  /** @type {CopyBlock[]} */
  const copyBlocks = [];
  for (const block of plan) {
    if (block.kind === 'local') localBlocks.push(block);
    else copyBlocks.push(block);
  }

  /** @type {Map<string, AzureBlobInfo>} */
  const sourceInfoByName = new Map();
  for (const file of files) {
    if (!sourceInfoByName.has(file.name)) sourceInfoByName.set(file.name, file);
  }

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

  const localPromise = mapLimit(
    localBlocks,
    cfg.concurrency.uploads,
    async (block) => {
      await stageLocalBlock(container, targetKey, block.blockId, block.bytes, {
        validation: cfg.validation,
      });
    },
  );

  const copyPromise = mapLimit(
    copyBlocks,
    cfg.concurrency.copies,
    async (block) => {
      const access = await sourceAccessFor(block);
      /** @type {import('@azure/storage-blob').BlockBlobStageBlockFromURLOptions} */
      const options = {};
      if (access.sourceAuthorization) {
        options.sourceAuthorization = access.sourceAuthorization;
      }
      if (cfg.validation) {
        const info = sourceInfoByName.get(block.blobName);
        if (info?.contentMD5 && block.offset === 0 && block.count === info.size) {
          options.sourceContentMD5 = info.contentMD5;
        }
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
    },
  );

  const results = await Promise.allSettled([localPromise, copyPromise]);
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}

/**
 * Delete any intermediate segment blobs created by this run.
 *
 * @param {AzureContainer} container
 * @param {string[]} segmentKeys
 * @returns {Promise<void>}
 */
async function cleanupSegments(container, segmentKeys) {
  if (segmentKeys.length === 0) return;
  await Promise.allSettled(
    segmentKeys.map((key) => deleteBlobIfExists(container, key)),
  );
}

/**
 * Create a tar archive from Azure blobs using server-side block staging.
 *
 * @param {TarAzureConfig} opts
 * @returns {Promise<TarResult>}
 *
 * @throws {TarAzureError} on invalid config or file specs
 * @throws Azure API errors pass through unwrapped
 */
export async function createTar(opts) {
  const cfg = resolveConfig(opts);
  /** @type {string[]} */
  const segmentKeys = [];

  try {
    const files = await resolveFiles(
      cfg.container,
      cfg.files,
      cfg.concurrency.metadata,
    );
    const plan = buildBlockPlan(files, {
      largeFileSupport: cfg.largeFileSupport,
      blockSize: cfg.blockSize,
    });

    await stagePlan({
      container: cfg.container,
      cfg,
      plan,
      files,
      targetKey: cfg.targetKey,
    });

    const targetExisted = await cfg.container
      .getBlobClient(cfg.targetKey)
      .exists();

    try {
      await commitBlocks(
        cfg.container,
        cfg.targetKey,
        plan.map((block) => block.blockId),
      );
    } catch (error) {
      if (!targetExisted) {
        await deleteBlobIfExists(cfg.container, cfg.targetKey).catch(() => {});
      }
      throw error;
    }

    return await getResultMeta(cfg.container, cfg.targetKey);
  } catch (error) {
    await cleanupSegments(cfg.container, segmentKeys);
    throw error;
  }
}
