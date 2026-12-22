/**
 * @typedef {import('./config.js').TarAzureConfig} TarAzureConfig
 * @typedef {import('./config.js').TarFileSpec} TarFileSpec
 * @typedef {import('./config.js').TarConcurrency} TarConcurrency
 * @typedef {import('./config.js').ResolvedConfig} ResolvedConfig
 * @typedef {import('./azure.js').AzureContainer} AzureContainer
 * @typedef {import('./azure.js').AzureBlobInfo} AzureBlobInfo
 * @typedef {import('./errors.js').ErrCodeValue} ErrCodeValue
 */
/**
 * Result metadata for a committed tar blob.
 *
 * @typedef {object} TarResult
 * @property {string} key
 * @property {number} size
 * @property {string} etag
 * @property {Date}   lastModified
 * @property {string} [versionId]
 */
/**
 * Create a tar archive from Azure blobs using server-side block staging.
 *
 * @param {TarAzureConfig} opts
 * @returns {Promise<TarResult>}
 *
 * @throws {TarAzureError} on invalid config or file specs
 * @throws Azure API errors pass through unwrapped
 */
export function createTar(opts: TarAzureConfig): Promise<TarResult>;
export type TarAzureConfig = import("./config.js").TarAzureConfig;
export type TarFileSpec = import("./config.js").TarFileSpec;
export type TarConcurrency = import("./config.js").TarConcurrency;
export type ResolvedConfig = import("./config.js").ResolvedConfig;
export type AzureContainer = import("./azure.js").AzureContainer;
export type AzureBlobInfo = import("./azure.js").AzureBlobInfo;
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
export { TarAzureError, ErrCode } from "./errors.js";
