import { deleteBlobIfExists } from './azure.js';
import { mapLimit } from './concurrency.js';
import {
  MAX_BLOCK_SIZE,
  MAX_COMMITTED_BLOCKS,
  MAX_UNCOMMITTED_BLOCKS,
} from './limits.js';
import { makeBlockId } from './planner.js';
import { TarAzureError, ErrCode } from './errors.js';

/**
 * @typedef {import('./azure.js').AzureContainer} AzureContainer
 * @typedef {import('./planner.js').PlannedBlock} PlannedBlock
 * @typedef {import('./planner.js').CopyBlock} CopyBlock
 */

/**
 * @typedef {object} SegmentRef
 * @property {string} key
 * @property {number} size
 */

/**
 * @typedef {object} SegmentWriterOptions
 * @property {AzureContainer} container
 * @property {string} workBase
 * @property {number} maxBlocks
 * @property {boolean} [segmented]
 * @property {number} [cleanupLimit]
 * @property {(blocks: PlannedBlock[], targetKey: string) => Promise<void>} stage
 * @property {(targetKey: string, blockIds: string[]) => Promise<void>} commit
 */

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

/**
 * Yield copy blocks that stitch a list of segment blobs in order.
 *
 * @param {SegmentRef[]} segments
 * @returns {Generator<CopyBlock, void, void>}
 */
function* buildStitchBlocks(segments) {
  let index = 0;
  for (const segment of segments) {
    for (let offset = 0; offset < segment.size; offset += MAX_BLOCK_SIZE) {
      const count = Math.min(MAX_BLOCK_SIZE, segment.size - offset);
      yield {
        kind: 'copy',
        blockId: makeBlockId(index++, 'copy'),
        blobName: segment.key,
        offset,
        count,
      };
    }
  }
}

/**
 * Track pending blocks and materialize segment blob levels when needed.
 */
export class SegmentWriter {
  /**
   * @param {SegmentWriterOptions} opts
   */
  constructor(opts) {
    const maxAllowed = Math.min(MAX_COMMITTED_BLOCKS, MAX_UNCOMMITTED_BLOCKS);
    if (
      !Number.isInteger(opts.maxBlocks) ||
      opts.maxBlocks < 2 ||
      opts.maxBlocks > maxAllowed
    ) {
      throw new RangeError(
        `maxBlocksPerCommit must be an integer between 2 and ${maxAllowed}, got ${opts.maxBlocks}.`,
      );
    }
    const cleanupLimit = opts.cleanupLimit ?? 8;
    if (!Number.isInteger(cleanupLimit) || cleanupLimit < 1) {
      throw new RangeError(
        `cleanupLimit must be a positive integer, got ${cleanupLimit}.`,
      );
    }

    this.container = opts.container;
    this.workBase = opts.workBase;
    this.maxBlocks = opts.maxBlocks;
    this.cleanupLimit = cleanupLimit;
    this.stage = opts.stage;
    this.commit = opts.commit;
    /** @type {PlannedBlock[]} */
    this.pendingBlocks = [];
    /** @type {SegmentRef[]} */
    this.leafSegments = [];
    /** @type {Map<number, number>} */
    this.segmentCounters = new Map();
    /** @type {Set<string>} */
    this.activeSegmentKeys = new Set();
    this.segmented = opts.segmented ?? false;
  }

  /**
   * @param {number} level
   * @returns {string}
   */
  nextSegmentKey(level) {
    const index = this.segmentCounters.get(level) ?? 0;
    this.segmentCounters.set(level, index + 1);
    return `${this.workBase}seg-l${level}-${String(index).padStart(5, '0')}`;
  }

  /**
   * @param {PlannedBlock[]} blocks
   * @param {number} level
   * @returns {Promise<SegmentRef>}
   */
  async createSegment(blocks, level) {
    const key = this.nextSegmentKey(level);
    this.activeSegmentKeys.add(key);
    await this.stage(blocks, key);
    await this.commit(
      key,
      blocks.map((block) => block.blockId),
    );
    return { key, size: planBytes(blocks) };
  }

  /**
   * @param {string[]} keys
   * @param {boolean} retainFailures
   * @returns {Promise<void>}
   */
  async deleteSomeKeys(keys, retainFailures) {
    if (keys.length === 0) return;
    await mapLimit(keys, this.cleanupLimit, async (key) => {
      try {
        await deleteBlobIfExists(this.container, key);
        this.activeSegmentKeys.delete(key);
      } catch {
        if (!retainFailures) this.activeSegmentKeys.delete(key);
      }
    });
  }

  /**
   * @param {PlannedBlock[]} blocks
   * @returns {Promise<void>}
   */
  async append(blocks) {
    for (const block of blocks) {
      this.pendingBlocks.push(block);

      if (this.segmented) {
        if (this.pendingBlocks.length >= this.maxBlocks) {
          await this.flushPendingLeaf();
        }
      } else if (this.pendingBlocks.length > this.maxBlocks) {
        this.segmented = true;
        const first = this.pendingBlocks.slice(0, this.maxBlocks);
        this.pendingBlocks = this.pendingBlocks.slice(this.maxBlocks);
        const ref = await this.createSegment(first, 0);
        this.leafSegments.push(ref);
      }
    }
  }

  /**
   * @returns {Promise<void>}
   */
  async flushPendingLeaf() {
    if (this.pendingBlocks.length === 0) return;
    const blocks = this.pendingBlocks;
    this.pendingBlocks = [];
    const ref = await this.createSegment(blocks, 0);
    this.leafSegments.push(ref);
  }

  /**
   * Finish planning and return the block list for the final target blob.
   *
   * @returns {Promise<PlannedBlock[]>}
   */
  async finalize() {
    if (!this.segmented) {
      const blocks = this.pendingBlocks;
      this.pendingBlocks = [];
      return blocks;
    }

    await this.flushPendingLeaf();
    /** @type {SegmentRef[]} */
    let currentSegments = this.leafSegments;
    let level = 1;

    while (true) {
      /** @type {CopyBlock[]} */
      let directBlocks = [];
      let overflow = false;
      /** @type {CopyBlock[]} */
      let chunk = [];
      /** @type {SegmentRef[]} */
      const parentSegments = [];

      for (const block of buildStitchBlocks(currentSegments)) {
        if (!overflow) {
          directBlocks.push(block);
          if (directBlocks.length > this.maxBlocks) {
            overflow = true;
            const fullChunk = directBlocks.slice(0, this.maxBlocks);
            parentSegments.push(await this.createSegment(fullChunk, level));
            chunk = directBlocks.slice(this.maxBlocks);
            directBlocks = [];
          }
          continue;
        }

        chunk.push(block);
        if (chunk.length >= this.maxBlocks) {
          parentSegments.push(await this.createSegment(chunk, level));
          chunk = [];
        }
      }

      if (!overflow) return directBlocks;

      if (chunk.length > 0) {
        parentSegments.push(await this.createSegment(chunk, level));
      }

      if (parentSegments.length >= currentSegments.length) {
        throw new TarAzureError(
          'Archive exceeds Azure block limits even after intermediate segmentation.',
          {
            code: ErrCode.FILE_TOO_LARGE,
            detail: {
              requiredBlocks: parentSegments.length * this.maxBlocks,
              maxBlocksPerCommit: this.maxBlocks,
            },
          },
        );
      }

      const previousKeys = currentSegments.map((segment) => segment.key);
      currentSegments = parentSegments;
      level++;
      await this.deleteSomeKeys(previousKeys, true);
    }
  }

  /**
   * Best-effort cleanup of any remaining segment blobs created by this run.
   *
   * @returns {Promise<void>}
   */
  async cleanup() {
    await this.deleteSomeKeys([...this.activeSegmentKeys], false);
  }
}
