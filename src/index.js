import { resolveConfig } from './config.js';

export { TarAzureError, ErrCode } from './errors.js';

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
export async function createTar(opts) {
  resolveConfig(opts);
  throw new Error('createTar is not available until Azure block staging is implemented.');
}
