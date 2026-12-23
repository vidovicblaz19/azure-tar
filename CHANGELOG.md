# Changelog

## 1.0.0

First stable release of `azure-tar`.

### Highlights

- Creates tar archives in Azure Blob Storage using server-side block staging (`stageBlock`, `stageBlockFromURL`, `commitBlockList`) with zero source data transfer through the client.
- Reserved `__azure_tar__/` default work prefix with segment blobs stored at `__azure_tar__/<run-uuid>/seg-l<level>-<index>`.
- Rejects `targetKey` values equal to or under the configured `workPrefix` or reserved `__azure_tar__` root with `TarAzureError` / `ErrCode.INVALID_CONFIG`.
- Lifecycle-only cleanup: no runtime deletion of segment or target blobs; Azure lifecycle policies expire segments.
- Supports GNU LongLink names, GNU base-256 large files, MD5 validation, bounded concurrency, `AbortSignal` cancellation, and generated TypeScript declarations.
- Verified against Azurite 3.38.0 integration tests and a real Azure Blob Storage account.

### Changed since 0.2.0

- No public API changes. Version promoted to `1.0.0` after real-Azure validation.

### Migration from 0.1.x

- 1.0.0 includes the breaking prefix and target-validation changes introduced in 0.2.0; see the 0.2.0 section below for migration steps.

## 0.2.0

### Breaking changes

- Default `workPrefix` changed from `tmp/azure-tar/` to the reserved `__azure_tar__/` prefix. Segment blobs now use `__azure_tar__/<run-uuid>/seg-l<level>-<index>`.
- `targetKey` values that equal or lie under the resolved `workPrefix` or the reserved `__azure_tar__` root (including the bare `__azure_tar__` name) are now rejected with `TarAzureError`, `ErrCode.INVALID_CONFIG`, and `detail.field = "targetKey"`. This applies to both default and custom `workPrefix` values.

### Changed

- Lifecycle documentation and `examples/azure-lifecycle-policy.json` now target `<container>/__azure_tar__/` with `prefixMatch`.
- Lifecycle-only cleanup is unchanged: the library performs no runtime deletion of segment or target blobs; Azure lifecycle-management policies on `workPrefix` remain the sole cleanup mechanism.

### Migration from 0.1.x

- Update Azure lifecycle policy `prefixMatch` entries from `<container>/tmp/azure-tar/` to `<container>/__azure_tar__/`.
- Delete legacy `tmp/azure-tar/` segment blobs separately if desired; the library will not manage them.
- For a staged migration, callers may explicitly pass `workPrefix: "tmp/azure-tar/"` until their lifecycle policy is updated.
- Ensure archive `targetKey` values are not inside the configured work prefix or the reserved `__azure_tar__` root.

## 0.1.0

Initial release of `azure-tar`, based on the `gcs-tar` 1.5.0 architecture and adapted for Azure Blob Storage server-side block staging.

### Added

- `createTar({ container, files, targetKey, ... })` creates tar archives in Azure Blob Storage using `stageBlock`, `stageBlockFromURL`, and `commitBlockList` with zero client download/re-upload of source blob data.
- Ordered block planner with local byte coalescing, GNU LongLink records for names >= 100 UTF-8 bytes, GNU base-256 headers for entries >= 8 GiB, zero padding, and 1024-byte end-of-archive blocks.
- Fixed-width deterministic base64 block IDs and bounded concurrency per phase (`metadata`, `uploads`, `copies`; defaults 16/8/8). First staging failure stops new work in both upload and copy phases.
- Azure metadata resolution (`getProperties`), paged metadata for `lowMemory`, version ID capture, and ETag/contentMD5/accessTier metadata.
- Source authorization via shared-key read SAS URLs (1-hour default), `TokenCredential` Bearer `sourceAuthorization`, or public blob URLs; source version IDs pin copy URLs when available.
- Optional `blockSize` (default 256 MiB, max 4,000 MiB).
- Automatic segment blob staging under `workPrefix` (`tmp/azure-tar/`) when block plans exceed Azure's 50,000 committed-block limit, including iterative multi-level segment stitching and `lowMemory` page-by-page segment commits.
- Optional `signal: AbortSignal` cancels metadata/staging/copy/commit work. It does not trigger blob deletion; lifecycle policies handle segment expiration.
- `sourceSasTtlMs` option (default 1 hour) for shared-key source SAS lifetime; source SAS URLs and bearer tokens are cached, shared across blobs where applicable, and refreshed near expiry.
- Input size guard: archives exceeding Azure's maximum block blob bound (`50,000 × 4,000 MiB`) fail early with `FILE_TOO_LARGE`.
- Lifecycle-only cleanup: the library performs no runtime deletion of segment or target blobs; `workPrefix` segment blobs are expired by Azure lifecycle policies. Target blobs are never deleted on commit/result failures.
- Validation hardening: config rejects non-container-shaped `container`, non-boolean behavior flags, empty `workPrefix`, and invalid `sourceSasTtlMs`; blob/result metadata sanitizes invalid properties; `ErrCode` is frozen.
- Module split: `staging.js` (auth cache + phase staging), `segments.js` (segment tree), `pipeline.js` (internal orchestration), and `index.js` (clean public facade).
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
