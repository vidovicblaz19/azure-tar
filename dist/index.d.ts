/**
 * Create a tar archive from Azure blobs using server-side block staging.
 *
 * @param {TarAzureConfig} opts
 * @param {RuntimeOptions} [runtime] - Internal/test overrides
 * @returns {Promise<TarResult>}
 *
 * @throws {TarAzureError} on invalid config or file specs
 * @throws Azure API errors pass through unwrapped
 */
export function createTar(opts: TarAzureConfig, runtime?: RuntimeOptions): Promise<TarResult>;
export type TarAzureConfig = import("./config.js").TarAzureConfig;
export type TarFileSpec = import("./config.js").TarFileSpec;
export type TarConcurrency = import("./config.js").TarConcurrency;
export type ResolvedConfig = import("./config.js").ResolvedConfig;
export type AzureContainer = import("./azure.js").AzureContainer;
export type AzureBlobInfo = import("./azure.js").AzureBlobInfo;
export type SourceCopyAccess = import("./azure.js").SourceCopyAccess;
export type PlannedBlock = import("./planner.js").PlannedBlock;
export type LocalBlock = import("./planner.js").LocalBlock;
export type CopyBlock = import("./planner.js").CopyBlock;
export type PlanOptions = import("./planner.js").PlanOptions;
export type ErrCodeValue = import("./errors.js").ErrCodeValue;
/**
 * Result metadata for a committed tar blob.
 */
export type TarResult = {
    key: string;
    size: number;
    etag: string;
    lastModified: Date;
    versionId?: string | undefined;
};
export type SegmentRef = {
    key: string;
    size: number;
};
export type RuntimeOptions = {
    /**
     * - Internal block cap per committed blob (tests)
     */
    maxBlocksPerCommit?: number | undefined;
    /**
     * - Internal local block cap (tests)
     */
    maxLocalBlockSize?: number | undefined;
    /**
     * - Metadata/plan page size (default 500)
     */
    pageSize?: number | undefined;
    /**
     * - Deterministic work-prefix token (tests)
     */
    runToken?: string | undefined;
};
import { TarAzureError } from './errors.js';
import { ErrCode } from './errors.js';
export { TarAzureError, ErrCode };
