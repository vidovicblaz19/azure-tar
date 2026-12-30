export type AzureContainer = import('./azure.js').AzureContainer;
export type TarFileSpec = {
    /**
     * - Blob name in the container
     */
    name: string;
    /**
     * - File size in bytes (fetched if omitted)
     */
    size?: number;
    /**
     * - Modification time fallback when blob metadata lacks lastModified
     */
    mtime?: Date;
};
export type TarConcurrency = {
    /**
     * - Max concurrent metadata requests (default 16)
     */
    metadata?: number;
    /**
     * - Max concurrent local block uploads (default 8)
     */
    uploads?: number;
    /**
     * - Max concurrent server-side source copies (default 8)
     */
    copies?: number;
};
export type TarAzureConfig = {
    /**
     * - Azure ContainerClient instance (required)
     */
    container: AzureContainer;
    /**
     * - Blob names to include (required)
     */
    files: (string | TarFileSpec)[];
    /**
     * - Destination blob name for the .tar file (required; must not be inside workPrefix or the reserved __azure_tar__ root)
     */
    targetKey: string;
    /**
     * - Shared work prefix for intermediate segments (default "__azure_tar__/")
     */
    workPrefix?: string;
    /**
     * - Process files in pages (default false)
     */
    lowMemory?: boolean;
    /**
     * - Enable MD5 checks where Azure supports them: transactionalContentMD5 for local staged blocks and sourceContentMD5 for full-blob copies (default true)
     */
    validation?: boolean;
    /**
     * - Use GNU base-256 for entries >= 8 GiB (default true; requires a reader that supports the GNU extension)
     */
    largeFileSupport?: boolean;
    /**
     * - Server-side copy block size in bytes (default 256 MiB; max 4,000 MiB)
     */
    blockSize?: number;
    /**
     * - Shared-key source copy SAS lifetime in milliseconds (default 1 hour; refreshed near expiry)
     */
    sourceSasTtlMs?: number;
    /**
     * - Optional cancellation signal
     */
    signal?: AbortSignal;
    /**
     * - Cap concurrent Azure work per phase (default 16/8/8)
     */
    concurrency?: number | TarConcurrency;
};
export type ResolvedConfig = {
    container: AzureContainer;
    files: (string | TarFileSpec)[];
    targetKey: string;
    workPrefix: string;
    lowMemory: boolean;
    validation: boolean;
    largeFileSupport: boolean;
    blockSize: number;
    sourceSasTtlMs: number;
    signal?: AbortSignal;
    concurrency: {
        metadata: number;
        uploads: number;
        copies: number;
    };
};
/**
 * Merge user options with defaults. Validates required fields, options, and file specs.
 *
 * @param {TarAzureConfig} userOpts
 * @returns {ResolvedConfig}
 * @throws {TarAzureError}
 */
export declare function resolveConfig(userOpts: TarAzureConfig): ResolvedConfig;
