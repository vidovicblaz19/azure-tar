export type ResolvedConfig = import('./config.js').ResolvedConfig;
export type TarResult = import('./index.js').TarResult;
export type PlannedBlock = import('./planner.js').PlannedBlock;
export type PlanOptions = import('./planner.js').PlanOptions;
export type RuntimeOptions = {
    /**
     * - Internal block cap per committed blob (tests)
     */
    maxBlocksPerCommit?: number;
    /**
     * - Internal local block cap (tests)
     */
    maxLocalBlockSize?: number;
    /**
     * - Metadata/plan page size (default 500)
     */
    pageSize?: number;
    /**
     * - Deterministic work-prefix token (tests)
     */
    runToken?: string;
};
export type ResolvedRuntime = {
    maxBlocks: number;
    pageSize: number;
    maxLocalBlockSize: number;
    runToken: string;
};
/**
 * Run the archive build for an already-resolved configuration.
 *
 * @param {ResolvedConfig} cfg
 * @param {RuntimeOptions} [runtime]
 * @returns {Promise<TarResult>}
 */
export declare function runArchive(cfg: ResolvedConfig, runtime?: RuntimeOptions): Promise<TarResult>;
