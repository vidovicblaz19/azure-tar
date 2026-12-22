/**
 * Merge user options with defaults. Validates required fields, options, and file specs.
 * padPrefix is derived from workPrefix by appending "-pad" unless overridden.
 *
 * @param {TarGcsConfig} userOpts
 * @returns {ResolvedConfig}
 * @throws {TarGcsError}
 */
export function resolveConfig(userOpts: TarGcsConfig): ResolvedConfig;
export type GcsBucket = import("./gcs.js").GcsBucket;
export type TarFileSpec = {
    /**
     * - GCS object key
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
     * - Max concurrent header/part uploads (default 8)
     */
    uploads?: number | undefined;
    /**
     * - Max concurrent compose batches (default 8)
     */
    compose?: number | undefined;
};
export type TarGcsConfig = {
    /**
     * - GCS Bucket instance (required)
     */
    bucket: GcsBucket;
    /**
     * - GCS object keys to include (required)
     */
    files: (string | TarFileSpec)[];
    /**
     * - Destination key for the .tar file (required)
     */
    targetKey: string;
    /**
     * - Shared work prefix (default "tmp/gcs-tar/")
     */
    workPrefix?: string | undefined;
    /**
     * - Pad object prefix (derived: "tmp/gcs-tar-pad/")
     */
    padPrefix?: string | undefined;
    /**
     * - Process files in pages (default false)
     */
    lowMemory?: boolean | undefined;
    /**
     * - Enable CRC32C validation on uploads (default true)
     */
    validation?: boolean | undefined;
    /**
     * - Use GNU base-256 for entries >= 8 GiB (default true; requires a reader that supports the GNU extension)
     */
    largeFileSupport?: boolean | undefined;
    /**
     * - Cap concurrent GCS work per phase (default 16/8/8)
     */
    concurrency?: number | TarConcurrency | undefined;
};
export type ResolvedConfig = {
    bucket: GcsBucket;
    files: (string | TarFileSpec)[];
    targetKey: string;
    workPrefix: string;
    padPrefix: string;
    lowMemory: boolean;
    validation: boolean;
    largeFileSupport: boolean;
    concurrency: {
        metadata: number;
        uploads: number;
        compose: number;
    };
};
