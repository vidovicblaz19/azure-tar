# Changelog

## 0.1.0

Initial release of `azure-tar`, based on the `gcs-tar` 1.5.0 architecture and adapted for Azure Blob Storage server-side block staging.

### Added

- `createTar({ container, files, targetKey, ... })` creates tar archives in Azure Blob Storage using `stageBlock`, `stageBlockFromURL`, and `commitBlockList` with zero client download/re-upload of source blob data.
- Ordered block planner with local byte coalescing, GNU LongLink records for names >= 100 UTF-8 bytes, GNU base-256 headers for entries >= 8 GiB, zero padding, and 1024-byte end-of-archive blocks.
- Fixed-width deterministic base64 block IDs and bounded concurrency per phase (`metadata`, `uploads`, `copies`; defaults 16/8/8). First staging failure stops new work in both upload and copy phases.
- Azure metadata resolution (`getProperties`), paged metadata for `lowMemory`, version ID capture, and ETag/contentMD5/accessTier metadata.
- Source authorization via shared-key read SAS URLs (1-hour default), `TokenCredential` Bearer `sourceAuthorization`, or public blob URLs; source version IDs pin copy URLs when available.
- Optional `blockSize` (default 256 MiB, max 4,000 MiB).
- Automatic segment blob staging under `workPrefix` (`tmp/azure-tar/`) when block plans exceed Azure's 50,000 committed-block limit, including recursive multi-level segment stitching and `lowMemory` page-by-page segment commits.
- Best-effort cleanup of tracked segment blobs with `deleteIfExists` (no listing permission required), pre-existing target preservation on failure, and safe target cleanup on failed commit for newly created targets. Runtime cleanup is best-effort only; the README documents the required Azure lifecycle-management policy for crash-safe cleanup of orphaned segment blobs.
- MD5 validation: `transactionalContentMD5` for local staged blocks and `sourceContentMD5` for full-blob source copies when Azure exposes `contentMD5`; partial ranges omit blob-level MD5. `validation: true` by default.
- Configuration and file-spec validation with `TarAzureError` / `ErrCode` (`INVALID_CONFIG`, `INVALID_SIZE`, `FILE_TOO_LARGE`) and structured `detail`.
- Exported `TarResult` and TypeScript declarations for `TarAzureConfig`, `TarFileSpec`, `TarConcurrency`, `ResolvedConfig`, `AzureContainer`, `AzureBlobInfo`, and `ErrCodeValue`.
- Azurite 3.38.0 Docker Compose setup, storage smoke tests, fake-container unit tests, and Azurite integration parity tests.
- Azure sandbox example supporting connection strings and `DefaultAzureCredential`.

### Changed from the GCS baseline

- GCS compose merge tree replaced by Azure block staging and optional materialized segment tree.
- Public config uses `container` instead of `bucket`; concurrency phase `compose` replaced by `copies`; `blockSize` added; default `workPrefix` is `tmp/azure-tar/`.
- Result shape is `{ key, size: number, etag, lastModified, versionId? }` (no `crc32c`).
- The peer dependency is `@azure/storage-blob` `^12.34.0`; Node.js `>=22` is required.
- Validation uses Azure MD5 options instead of GCS CRC32C.

### Removed

- Persistent pad objects, `padPrefix`, pad caching, and pad power-of-two composition helpers.
- GCS compose APIs, GCS-specific result metadata, GCS dependency, and GCS test infrastructure.
