/**
 * Fetch metadata for one blob using getProperties().
 *
 * @param {AzureContainer} container
 * @param {string} name
 * @param {Date} [fallbackMtime]
 * @returns {Promise<AzureBlobInfo>}
 */
export function getBlobInfo(container: AzureContainer, name: string, fallbackMtime?: Date): Promise<AzureBlobInfo>;
/**
 * Resolve blob names / specs into full AzureBlobInfo by fetching
 * metadata for any entries missing size.
 *
 * @param {AzureContainer} container
 * @param {(string|TarFileSpec)[]} entries
 * @param {number} [limit] - Max concurrent metadata requests
 * @returns {Promise<AzureBlobInfo[]>}
 */
export function resolveFiles(container: AzureContainer, entries: (string | TarFileSpec)[], limit?: number): Promise<AzureBlobInfo[]>;
/**
 * Resolve files page by page for low-memory mode.
 *
 * @param {AzureContainer} container
 * @param {(string|TarFileSpec)[]} entries
 * @param {number} [limit] - Max concurrent metadata requests
 * @param {number} [pageSize]
 * @yields {AzureBlobInfo[]}
 */
export function resolveFilesPaged(container: AzureContainer, entries: (string | TarFileSpec)[], limit?: number, pageSize?: number): AsyncGenerator<AzureBlobInfo[], void, unknown>;
/**
 * Read result metadata from the committed destination blob.
 *
 * @param {AzureContainer} container
 * @param {string} key
 * @returns {Promise<TarResult>}
 */
export function getResultMeta(container: AzureContainer, key: string): Promise<TarResult>;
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
};
export type SourceCopyAccess = {
    sourceUrl: string;
    sourceAuthorization?: import("@azure/storage-blob").HttpAuthorization | undefined;
};
