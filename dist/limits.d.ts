/** Default server-side copy block size (256 MiB). */
export declare const DEFAULT_BLOCK_SIZE: number;
/** Maximum supported block size on current Azure service versions (4,000 MiB). */
export declare const MAX_BLOCK_SIZE: number;
/** Maximum number of committed blocks per block blob. */
export declare const MAX_COMMITTED_BLOCKS = 50000;
/** Maximum number of uncommitted blocks per block blob. */
export declare const MAX_UNCOMMITTED_BLOCKS = 100000;
/** Conservative upper bound for a block blob: max blocks × max block size (~190.7 TiB). */
export declare const MAX_BLOCK_BLOB_BYTES: number;
/** Default lifetime for shared-key source copy SAS URLs (1 hour). */
export declare const DEFAULT_SOURCE_SAS_TTL_MS: number;
