/**
 * Validate the internal per-commit block limit.
 *
 * @param {number} maxBlocks
 * @returns {number}
 */
export function validateMaxBlocks(maxBlocks: number): number;
/**
 * Track pending blocks and materialize segment blob levels when needed.
 */
export class SegmentWriter {
    /**
     * @param {SegmentWriterOptions} opts
     */
    constructor(opts: SegmentWriterOptions);
    maxBlocks: number;
    workBase: string;
    stage: (blocks: PlannedBlock[], targetKey: string) => Promise<void>;
    commit: (targetKey: string, blockIds: string[]) => Promise<void>;
    /** @type {PlannedBlock[]} */
    pendingBlocks: PlannedBlock[];
    /** @type {SegmentRef[]} */
    leafSegments: SegmentRef[];
    /** @type {Map<number, number>} */
    segmentCounters: Map<number, number>;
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
}
export type PlannedBlock = import("./planner.js").PlannedBlock;
export type CopyBlock = import("./planner.js").CopyBlock;
export type SegmentRef = {
    key: string;
    size: number;
};
export type SegmentWriterOptions = {
    workBase: string;
    maxBlocks: number;
    segmented?: boolean | undefined;
    stage: (blocks: PlannedBlock[], targetKey: string) => Promise<void>;
    commit: (targetKey: string, blockIds: string[]) => Promise<void>;
};
