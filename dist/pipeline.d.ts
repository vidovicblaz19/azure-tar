/**
 * Run the archive build for an already-resolved configuration.
 *
 * @param {ResolvedConfig} cfg
 * @param {RuntimeOptions} [runtime]
 * @returns {Promise<TarResult>}
 */
export function runArchive(cfg: ResolvedConfig, runtime?: RuntimeOptions): Promise<TarResult>;
export type ResolvedConfig = import("./config.js").ResolvedConfig;
export type TarResult = import("./index.js").TarResult;
export type PlannedBlock = import("./planner.js").PlannedBlock;
export type PlanOptions = import("./planner.js").PlanOptions;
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
export type ResolvedRuntime = {
    maxBlocks: number;
    pageSize: number;
    maxLocalBlockSize: number;
    runToken: string;
};
