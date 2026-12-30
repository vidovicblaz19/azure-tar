export type AzureBlobInfo = import('./azure.js').AzureBlobInfo;
export type LocalBlock = {
    kind: 'local';
    blockId: string;
    bytes: Buffer;
};
export type CopyBlock = {
    kind: 'copy';
    blockId: string;
    blobName: string;
    offset: number;
    count: number;
    etag?: string;
    versionId?: string;
    /**
     * - MD5 for full-blob copies when available
     */
    sourceContentMD5?: Uint8Array;
};
export type PlannedBlock = LocalBlock | CopyBlock;
export type PlanOptions = {
    /**
     * - Use GNU base-256 for entries >= 8 GiB (default true)
     */
    largeFileSupport?: boolean;
    /**
     * - Maximum source copy block size in bytes (default 256 MiB)
     */
    blockSize?: number;
    /**
     * - Internal cap for coalesced local blocks (default 4 MiB)
     */
    maxLocalBlockSize?: number;
    /**
     * - Append the 1024-byte end marker (default true)
     */
    includeEndBlocks?: boolean;
    /**
     * - Starting block ID counter (default 0)
     */
    startIndex?: number;
};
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
export declare const MAX_LOCAL_BLOCK_SIZE: number;
/**
 * @param {PlannedBlock} block
 * @returns {block is LocalBlock}
 */
export declare function isLocalBlock(block: PlannedBlock): block is LocalBlock;
/**
 * @param {PlannedBlock} block
 * @returns {block is CopyBlock}
 */
export declare function isCopyBlock(block: PlannedBlock): block is CopyBlock;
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
export declare function makeBlockId(index: number, kind: 'local' | 'copy'): string;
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
export declare function buildBlockPlan(files: AzureBlobInfo[], opts?: PlanOptions): PlannedBlock[];
