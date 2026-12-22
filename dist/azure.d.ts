/**
 * Classify how source-copy URLs must be authorized for a container client.
 *
 * @param {AzureContainer} container
 * @returns {SourceAuthMode}
 */
export function getSourceAuthMode(container: AzureContainer): SourceAuthMode;
/**
 * Fetch metadata for one blob using getProperties().
 *
 * @param {AzureContainer} container
 * @param {string} name
 * @param {Date} [fallbackMtime]
 * @param {AbortSignal} [signal]
 * @returns {Promise<AzureBlobInfo>}
 */
export function getBlobInfo(container: AzureContainer, name: string, fallbackMtime?: Date, signal?: AbortSignal): Promise<AzureBlobInfo>;
/**
 * Resolve blob names / specs into full AzureBlobInfo by fetching
 * metadata for any entries missing size.
 *
 * @param {AzureContainer} container
 * @param {(string|TarFileSpec)[]} entries
 * @param {number} [limit] - Max concurrent metadata requests
 * @param {AbortSignal} [signal]
 * @returns {Promise<AzureBlobInfo[]>}
 */
export function resolveFiles(container: AzureContainer, entries: (string | TarFileSpec)[], limit?: number, signal?: AbortSignal): Promise<AzureBlobInfo[]>;
/**
 * Resolve files page by page for low-memory mode.
 *
 * @param {AzureContainer} container
 * @param {(string|TarFileSpec)[]} entries
 * @param {number} [limit] - Max concurrent metadata requests
 * @param {number} [pageSize]
 * @param {AbortSignal} [signal]
 * @yields {AzureBlobInfo[]}
 */
export function resolveFilesPaged(container: AzureContainer, entries: (string | TarFileSpec)[], limit?: number, pageSize?: number, signal?: AbortSignal): AsyncGenerator<AzureBlobInfo[], void, unknown>;
/**
 * Read result metadata from the committed destination blob.
 *
 * @param {AzureContainer} container
 * @param {string} key
 * @param {AbortSignal} [signal]
 * @returns {Promise<TarResult>}
 */
export function getResultMeta(container: AzureContainer, key: string, signal?: AbortSignal): Promise<TarResult>;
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
export function getSourceCopyAccess(container: AzureContainer, blobName: string, opts?: SourceCopyOptions): Promise<SourceCopyAccess>;
/**
 * Delete a blob if it exists.
 *
 * @param {AzureContainer} container
 * @param {string} name
 * @returns {Promise<boolean>} true when a blob was deleted
 */
export function deleteBlobIfExists(container: AzureContainer, name: string): Promise<boolean>;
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
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<void>}
 */
export function stageLocalBlock(container: AzureContainer, blobName: string, blockId: string, bytes: Buffer, opts?: {
    validation?: boolean | undefined;
    signal?: AbortSignal | undefined;
}): Promise<void>;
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
export function stageSourceRange(container: AzureContainer, blobName: string, blockId: string, sourceUrl: string, offset: number, count: number, options?: import("@azure/storage-blob").BlockBlobStageBlockFromURLOptions): Promise<void>;
/**
 * Commit an ordered block list to the destination blob.
 *
 * @param {AzureContainer} container
 * @param {string} blobName
 * @param {string[]} blockIds
 * @param {import('@azure/storage-blob').BlockBlobCommitBlockListOptions} [options]
 * @returns {Promise<void>}
 */
export function commitBlocks(container: AzureContainer, blobName: string, blockIds: string[], options?: import("@azure/storage-blob").BlockBlobCommitBlockListOptions): Promise<void>;
export type AzureContainer = import("@azure/storage-blob").ContainerClient;
export type TarFileSpec = import("./config.js").TarFileSpec;
export type TarResult = import("./index.js").TarResult;
/**
 * Metadata for a source blob.
 */
export type AzureBlobInfo = {
    name: string;
    size: number;
    updated: Date;
    etag?: string | undefined;
    versionId?: string | undefined;
    contentMD5?: Uint8Array<ArrayBufferLike> | undefined;
    accessTier?: string | undefined;
};
export type SourceCopyOptions = {
    /**
     * - Explicit expiry time for a shared-key SAS source URL
     */
    expiresOn?: Date | undefined;
    /**
     * - Relative expiry in milliseconds for a shared-key SAS URL (default 1 hour)
     */
    sasExpiryMs?: number | undefined;
    /**
     * - Pin the source URL to a specific blob version when available
     */
    versionId?: string | undefined;
    /**
     * - Pre-fetched bearer token (internal caching)
     */
    accessToken?: import("@azure/core-auth").AccessToken | undefined;
    /**
     * - Optional cancellation signal
     */
    signal?: AbortSignal | undefined;
};
export type SourceCopyAccess = {
    sourceUrl: string;
    sourceAuthorization?: import("@azure/storage-blob").HttpAuthorization | undefined;
};
export type SourceAuthMode = "shared-key" | "token" | "none";
