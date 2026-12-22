/** Default server-side copy block size (256 MiB). */
export const DEFAULT_BLOCK_SIZE = 256 * 1024 * 1024;

/** Maximum supported block size on current Azure service versions (4,000 MiB). */
export const MAX_BLOCK_SIZE = 4000 * 1024 * 1024;

/** Maximum number of committed blocks per block blob. */
export const MAX_COMMITTED_BLOCKS = 50_000;

/** Maximum number of uncommitted blocks per block blob. */
export const MAX_UNCOMMITTED_BLOCKS = 100_000;

/** Conservative upper bound for a block blob: max blocks × max block size (~190.7 TiB). */
export const MAX_BLOCK_BLOB_BYTES = MAX_COMMITTED_BLOCKS * MAX_BLOCK_SIZE;

/** Default lifetime for shared-key source copy SAS URLs (1 hour). */
export const DEFAULT_SOURCE_SAS_TTL_MS = 60 * 60 * 1000;
