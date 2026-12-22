/**
 * Create a tar archive from GCS objects using server-side compose.
 *
 * Uploads only small header parts — pads are pre-cached from
 * power-of-2 building blocks and reused across runs.
 *
 * @param {TarGcsConfig} opts
 * @returns {Promise<{ key: string, size: string, crc32c: string }>}
 *
 * @throws {TarGcsError}  on invalid config or file specs
 * @throws {AggregateError}  when compose batching fails
 * @throws GCS API errors pass through unwrapped
 */
export function createTar(opts: TarGcsConfig): Promise<{
    key: string;
    size: string;
    crc32c: string;
}>;
export type TarGcsConfig = import("./config.js").TarGcsConfig;
export type TarFileSpec = import("./config.js").TarFileSpec;
export type TarConcurrency = import("./config.js").TarConcurrency;
export type ResolvedConfig = import("./config.js").ResolvedConfig;
export type GcsBucket = import("./gcs.js").GcsBucket;
export type GcsObjectInfo = import("./gcs.js").GcsObjectInfo;
export type ErrCodeValue = import("./errors.js").ErrCodeValue;
export { TarGcsError, ErrCode } from "./errors.js";
