/**
 * Merge user options with defaults. Validates required fields, options, and file specs.
 *
 * @param {TarAzureConfig} userOpts
 * @returns {ResolvedConfig}
 * @throws {TarAzureError}
 */
export function resolveConfig(userOpts: TarAzureConfig): ResolvedConfig;
/**
 * @typedef {import('./azure.js').AzureContainer} AzureContainer
 */
/** Default server-side copy block size (256 MiB). */
export const DEFAULT_BLOCK_SIZE: number;
/** Maximum supported block size (4,000 MiB). */
export const MAX_BLOCK_SIZE: number;
export type TarFileSpec = {
    /**
     * - Blob name in the container
     */
    name: string;
    /**
     * - File size in bytes (fetched if omitted)
     */
    size?: number | undefined;
    /**
     * - Modification time (defaults to now)
     */
    mtime?: Date | undefined;
};
/**
 * Per-phase concurrency limits. Omitted keys use the library defaults.
 */
export type TarConcurrency = {
    /**
     * - Max concurrent metadata requests (default 16)
     */
    metadata?: number | undefined;
    /**
     * - Max concurrent local block uploads (default 8)
     */
    uploads?: number | undefined;
    /**
     * - Max concurrent server-side source copies (default 8)
     */
    copies?: number | undefined;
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
     * - Destination blob name for the .tar file (required)
     */
    targetKey: string;
    /**
     * - Shared work prefix for intermediate segments (default "tmp/azure-tar/")
     */
    workPrefix?: string | undefined;
    /**
     * - Process files in pages (default false)
     */
    lowMemory?: boolean | undefined;
    /**
     * - Enable integrity validation on staged blocks (default true)
     */
    validation?: boolean | undefined;
    /**
     * - Use GNU base-256 for entries >= 8 GiB (default true; requires a reader that supports the GNU extension)
     */
    largeFileSupport?: boolean | undefined;
    /**
     * - Server-side copy block size in bytes (default 256 MiB; max 4,000 MiB)
     */
    blockSize?: number | undefined;
    /**
     * - Cap concurrent Azure work per phase (default 16/8/8)
     */
    concurrency?: number | TarConcurrency | undefined;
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
    concurrency: {
        metadata: number;
        uploads: number;
        copies: number;
    };
};
export type AzureContainer = import("./azure.js").AzureContainer;
