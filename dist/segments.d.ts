/**
 * Track pending blocks and materialize segment blob levels when needed.
 */
export class SegmentWriter {
    /**
     * @param {SegmentWriterOptions} opts
     */
    constructor(opts: SegmentWriterOptions);
    container: import("@azure/storage-blob").ContainerClient;
    workBase: string;
    maxBlocks: number;
    cleanupLimit: number;
    stage: (blocks: PlannedBlock[], targetKey: string) => Promise<void>;
    commit: (targetKey: string, blockIds: string[]) => Promise<void>;
    /** @type {PlannedBlock[]} */
    pendingBlocks: PlannedBlock[];
    /** @type {SegmentRef[]} */
    leafSegments: SegmentRef[];
    /** @type {Map<number, number>} */
    segmentCounters: Map<number, number>;
    /** @type {Set<string>} */
    activeSegmentKeys: Set<string>;
    segmented: boolean;
    /**
     * @param {number} level
     * @returns {string}
     */
    nextSegmentKey(level: number): string;
    /**
     * @param {PlannedBlock[]} blocks
     * @param {number} level
     * @returns {Promise<SegmentRef>}
     */
    createSegment(blocks: PlannedBlock[], level: number): Promise<SegmentRef>;
    /**
     * @param {string[]} keys
     * @param {boolean} retainFailures
     * @returns {Promise<void>}
     */
    deleteSomeKeys(keys: string[], retainFailures: boolean): Promise<void>;
    /**
     * @param {PlannedBlock[]} blocks
     * @returns {Promise<void>}
     */
    append(blocks: PlannedBlock[]): Promise<void>;
    /**
     * @returns {Promise<void>}
     */
    flushPendingLeaf(): Promise<void>;
    /**
     * Finish planning and return the block list for the final target blob.
     *
     * @returns {Promise<PlannedBlock[]>}
     */
    finalize(): Promise<PlannedBlock[]>;
    /**
     * Best-effort cleanup of any remaining segment blobs created by this run.
     *
     * @returns {Promise<void>}
     */
    cleanup(): Promise<void>;
}
export type AzureContainer = import("./azure.js").AzureContainer;
export type PlannedBlock = import("./planner.js").PlannedBlock;
export type CopyBlock = import("./planner.js").CopyBlock;
export type SegmentRef = {
    key: string;
    size: number;
};
export type SegmentWriterOptions = {
    container: AzureContainer;
    workBase: string;
    maxBlocks: number;
    segmented?: boolean | undefined;
    cleanupLimit?: number | undefined;
    stage: (blocks: PlannedBlock[], targetKey: string) => Promise<void>;
    commit: (targetKey: string, blockIds: string[]) => Promise<void>;
};
