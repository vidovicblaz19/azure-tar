/**
 * Stage a plan's blocks on a blob with bounded per-phase concurrency.
 *
 * @param {object} opts
 * @param {AzureContainer} opts.container
 * @param {ResolvedConfig} opts.cfg
 * @param {PlannedBlock[]} opts.plan
 * @param {string} opts.targetKey
 * @param {SourceAccessProvider} opts.sourceAccess
 * @returns {Promise<void>}
 */
export function stagePlanBlocks({ container, cfg, plan, targetKey, sourceAccess, }: {
    container: AzureContainer;
    cfg: ResolvedConfig;
    plan: PlannedBlock[];
    targetKey: string;
    sourceAccess: SourceAccessProvider;
}): Promise<void>;
/**
 * Cache and refresh source-copy auth per (blob, version) for the run.
 *
 * Shared-key SAS URLs are refreshed near expiry. TokenCredential clients
 * share one cached bearer token across all blobs and refresh it near expiry.
 */
export class SourceAccessProvider {
    /**
     * @param {AzureContainer} container
     * @param {object} [opts]
     * @param {number} [opts.sasTtlMs]
     * @param {() => number} [opts.now]
     * @param {AbortSignal} [opts.signal]
     */
    constructor(container: AzureContainer, opts?: {
        sasTtlMs?: number | undefined;
        now?: (() => number) | undefined;
        signal?: AbortSignal | undefined;
    });
    container: import("@azure/storage-blob").ContainerClient;
    sasTtlMs: number;
    now: () => number;
    signal: AbortSignal | undefined;
    mode: import("./source-auth.js").SourceAuthMode;
    /** @type {Map<string, { access: SourceCopyAccess, validUntil: number }>} */
    accessCache: Map<string, {
        access: SourceCopyAccess;
        validUntil: number;
    }>;
    /** @type {Map<string, Promise<SourceCopyAccess>>} */
    accessPromises: Map<string, Promise<SourceCopyAccess>>;
    /** @type {import('@azure/core-auth').AccessToken | undefined} */
    token: import("@azure/core-auth").AccessToken | undefined;
    tokenRefreshAt: number;
    /** @type {Promise<import('@azure/core-auth').AccessToken> | undefined} */
    tokenPromise: Promise<import("@azure/core-auth").AccessToken> | undefined;
    /**
     * @returns {Promise<import('@azure/core-auth').AccessToken>}
     */
    getToken(): Promise<import("@azure/core-auth").AccessToken>;
    /**
     * @param {{ blobName: string, versionId?: string }} block
     * @returns {Promise<SourceCopyAccess>}
     */
    getAccess(block: {
        blobName: string;
        versionId?: string;
    }): Promise<SourceCopyAccess>;
    /**
     * @param {{ blobName: string, versionId?: string }} block
     * @param {string} cacheKey
     * @param {number} now
     * @returns {Promise<SourceCopyAccess>}
     */
    loadAccess(block: {
        blobName: string;
        versionId?: string;
    }, cacheKey: string, now: number): Promise<SourceCopyAccess>;
}
export type AzureContainer = import("./azure.js").AzureContainer;
export type SourceCopyAccess = import("./azure.js").SourceCopyAccess;
export type ResolvedConfig = import("./config.js").ResolvedConfig;
export type PlannedBlock = import("./planner.js").PlannedBlock;
export type LocalBlock = import("./planner.js").LocalBlock;
export type CopyBlock = import("./planner.js").CopyBlock;
