/**
 * Base error for azure-tar internal failures (config, validation, orchestration).
 * Azure SDK/API errors pass through unwrapped — the consumer owns the
 * @azure/storage-blob dependency and handles its errors directly.
 *
 * @extends Error
 */
export declare class TarAzureError extends Error {
    /** @type {string} */
    code: string;
    /** @type {Record<string, unknown>} */
    detail: Record<string, unknown>;
    /**
     * @param {string} message
     * @param {object} [opts]
     * @param {string} [opts.code]
     * @param {Record<string, unknown>} [opts.detail]
     */
    constructor(message: string, opts?: {
        code?: string;
        detail?: Record<string, unknown>;
    });
}
export type ErrCodeMap = {
    INVALID_CONFIG: 'ERR_INVALID_CONFIG';
    FILE_TOO_LARGE: 'ERR_FILE_TOO_LARGE';
    INVALID_SIZE: 'ERR_INVALID_SIZE';
};
/**
 * @typedef {object} ErrCodeMap
 * @property {'ERR_INVALID_CONFIG'} INVALID_CONFIG
 * @property {'ERR_FILE_TOO_LARGE'} FILE_TOO_LARGE
 * @property {'ERR_INVALID_SIZE'} INVALID_SIZE
 */
/**
 * Error codes reported by azure-tar.
 *
 * @type {Readonly<ErrCodeMap>}
 */
export declare const ErrCode: Readonly<ErrCodeMap>;
export type ErrCodeValue = ErrCodeMap[keyof ErrCodeMap];
/** @typedef {ErrCodeMap[keyof ErrCodeMap]} ErrCodeValue */
