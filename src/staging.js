import {
  getSourceCopyAccess,
  stageLocalBlock,
  stageSourceRange,
} from './azure.js';
import {
  isCopyBlock,
  isLocalBlock,
} from './planner.js';
import { mapLimit } from './concurrency.js';
import { DEFAULT_SOURCE_SAS_TTL_MS } from './limits.js';
import { throwIfAborted } from './abort.js';
import { getSourceAuthMode, getAccessToken } from './source-auth.js';

/**
 * @typedef {import('./azure.js').AzureContainer} AzureContainer
 * @typedef {import('./azure.js').SourceCopyAccess} SourceCopyAccess
 * @typedef {import('./config.js').ResolvedConfig} ResolvedConfig
 * @typedef {import('./planner.js').PlannedBlock} PlannedBlock
 * @typedef {import('./planner.js').LocalBlock} LocalBlock
 * @typedef {import('./planner.js').CopyBlock} CopyBlock
 */

const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * Cache and refresh source-copy auth per (blob, version) for the run.
 *
 * Shared-key SAS URLs are refreshed near expiry. TokenCredential clients
 * share one cached bearer token across all blobs and refresh it near expiry.
 */
export class SourceAccessProvider {
  /**
   * @param {AzureContainer} container
   * @param {object} [opts]
   * @param {number} [opts.sasTtlMs]
   * @param {() => number} [opts.now]
   * @param {AbortSignal} [opts.signal]
   */
  constructor(container, opts = {}) {
    this.container = container;
    this.sasTtlMs = opts.sasTtlMs ?? DEFAULT_SOURCE_SAS_TTL_MS;
    this.now = opts.now ?? Date.now;
    this.signal = opts.signal;
    this.mode = getSourceAuthMode(container);
    /** @type {Map<string, { access: SourceCopyAccess, validUntil: number }>} */
    this.accessCache = new Map();
    /** @type {Map<string, Promise<SourceCopyAccess>>} */
    this.accessPromises = new Map();
    /** @type {import('@azure/core-auth').AccessToken | undefined} */
    this.token = undefined;
    this.tokenRefreshAt = 0;
    /** @type {Promise<import('@azure/core-auth').AccessToken> | undefined} */
    this.tokenPromise = undefined;
  }

  /**
   * @returns {Promise<import('@azure/core-auth').AccessToken>}
   */
  async getToken() {
    throwIfAborted(this.signal);
    const now = this.now();
    if (this.token && now < this.tokenRefreshAt) return this.token;
    if (this.tokenPromise) return this.tokenPromise;

    const credential =
      /** @type {import('@azure/core-auth').TokenCredential} */ (
        this.container.credential
      );
    const promise = (async () => {
      const token = await getAccessToken(credential, this.signal);
      const lifetime = Math.max(0, token.expiresOnTimestamp - this.now());
      this.token = token;
      this.tokenRefreshAt =
        token.expiresOnTimestamp - Math.min(REFRESH_MARGIN_MS, lifetime / 2);
      return token;
    })();

    this.tokenPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.tokenPromise === promise) this.tokenPromise = undefined;
    }
  }

  /**
   * @param {{ blobName: string, versionId?: string }} block
   * @returns {Promise<SourceCopyAccess>}
   */
  async getAccess(block) {
    throwIfAborted(this.signal);
    const cacheKey = `${block.blobName}\0${block.versionId ?? ''}`;
    const now = this.now();
    const cached = this.accessCache.get(cacheKey);
    if (cached && now < cached.validUntil) return cached.access;

    const pending = this.accessPromises.get(cacheKey);
    if (pending) return pending;

    const promise = this.loadAccess(block, cacheKey, now);
    this.accessPromises.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      if (this.accessPromises.get(cacheKey) === promise) {
        this.accessPromises.delete(cacheKey);
      }
    }
  }

  /**
   * @param {{ blobName: string, versionId?: string }} block
   * @param {string} cacheKey
   * @param {number} now
   * @returns {Promise<SourceCopyAccess>}
   */
  async loadAccess(block, cacheKey, now) {
    let access;
    let validUntil = Infinity;

    if (this.mode === 'shared-key') {
      const expiresOn = new Date(now + this.sasTtlMs);
      access = await getSourceCopyAccess(this.container, block.blobName, {
        versionId: block.versionId,
        expiresOn,
        signal: this.signal,
      });
      validUntil =
        expiresOn.getTime() -
        Math.min(REFRESH_MARGIN_MS, this.sasTtlMs / 2);
    } else if (this.mode === 'token') {
      const token = await this.getToken();
      access = await getSourceCopyAccess(this.container, block.blobName, {
        versionId: block.versionId,
        accessToken: token,
        signal: this.signal,
      });
      const lifetime = Math.max(0, token.expiresOnTimestamp - now);
      validUntil =
        token.expiresOnTimestamp - Math.min(REFRESH_MARGIN_MS, lifetime / 2);
    } else {
      access = await getSourceCopyAccess(this.container, block.blobName, {
        versionId: block.versionId,
        signal: this.signal,
      });
    }

    this.accessCache.set(cacheKey, { access, validUntil });
    return access;
  }
}

/**
 * Stage a plan's blocks on a blob with bounded per-phase concurrency.
 *
 * @param {object} opts
 * @param {AzureContainer} opts.container
 * @param {ResolvedConfig} opts.cfg
 * @param {PlannedBlock[]} opts.plan
 * @param {string} opts.targetKey
 * @param {SourceAccessProvider} opts.sourceAccess
 * @returns {Promise<void>}
 */
export async function stagePlanBlocks({
  container,
  cfg,
  plan,
  targetKey,
  sourceAccess,
}) {
  /** @type {LocalBlock[]} */
  const localBlocks = [];
  /** @type {CopyBlock[]} */
  const copyBlocks = [];
  for (const block of plan) {
    if (isLocalBlock(block)) localBlocks.push(block);
    else if (isCopyBlock(block)) copyBlocks.push(block);
  }

  /** @type {unknown} */
  let firstError;

  /**
   * @param {() => Promise<void>} fn
   * @returns {Promise<void>}
   */
  async function guarded(fn) {
    throwIfAborted(cfg.signal);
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
          { validation: cfg.validation, signal: cfg.signal },
        );
      }),
  );

  const copyPromise = mapLimit(
    copyBlocks,
    cfg.concurrency.copies,
    (block) =>
      guarded(async () => {
        const access = await sourceAccess.getAccess(block);
        /** @type {import('@azure/storage-blob').BlockBlobStageBlockFromURLOptions} */
        const options = {};
        if (cfg.signal) options.abortSignal = cfg.signal;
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
