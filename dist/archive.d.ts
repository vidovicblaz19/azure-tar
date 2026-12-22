/**
 * Run the archive build for an already-resolved configuration.
 *
 * @param {ResolvedConfig} cfg
 * @param {RuntimeOptions} [runtime]
 * @returns {Promise<TarResult>}
 */
export function runCreateTar(cfg: ResolvedConfig, runtime?: RuntimeOptions): Promise<TarResult>;
export type ResolvedConfig = import("./config.js").ResolvedConfig;
export type AzureContainer = import("./azure.js").AzureContainer;
export type AzureBlobInfo = import("./azure.js").AzureBlobInfo;
export type SourceCopyAccess = import("./azure.js").SourceCopyAccess;
export type PlannedBlock = import("./planner.js").PlannedBlock;
export type LocalBlock = import("./planner.js").LocalBlock;
export type CopyBlock = import("./planner.js").CopyBlock;
export type PlanOptions = import("./planner.js").PlanOptions;
export type TarResult = import("./index.js").TarResult;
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
