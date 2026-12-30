# Changelog

## 1.0.4

### Changed

- Updated dev tooling to TypeScript 7.1, esbuild 0.28.2, and `@types/node` 26, and regenerated `dist/` declarations for the TypeScript 7 emitter.
- Added explicit Node type configuration to TypeScript configs for TypeScript 7 compatibility.
- Dependabot now groups only minor/patch updates and ignores major updates for build tooling and runtime type dependencies to keep committed declarations stable.

## 1.0.3

### Changed

- Added Dependabot configuration for npm dependencies and GitHub Actions.

## 1.0.2

### Changed

- README now links to the companion [`gcs-tar`](https://www.npmjs.com/package/gcs-tar) package for Google Cloud Storage users.

## 1.0.1

### Fixed

- `getBlobInfo` now ignores malformed `contentMD5` metadata instead of exposing invalid values.
- `SourceAccessProvider` shares in-flight source access lookups per blob/version, avoiding duplicate SAS generation for concurrent blocks of the same blob.

### Changed

- Internal cleanup: removed unused `sasExpiryMs` option, a redundant module export, and duplicated abort/token/`maxBlocks` validation helpers; `getBlobInfo` is now internal.
- Corrected `TarFileSpec.mtime` JSDoc to describe its fallback behavior when blob metadata lacks `lastModified`.
- Published package contents now include only `dist/index.js` and the public declaration chain (`index`, `config`, `azure`, `errors`), excluding internal declaration files.

## 1.0.0

Initial release of `azure-tar`.

### Added

- `createTar({ container, files, targetKey, ... })` creates tar archives in Azure Blob Storage using `stageBlock`, `stageBlockFromURL`, and `commitBlockList` with zero client download/re-upload of source blob data.
- Ordered block planner with local byte coalescing, GNU LongLink records for names >= 100 UTF-8 bytes, GNU base-256 headers for entries >= 8 GiB, zero padding, and 1024-byte end-of-archive blocks.
- Automatic segment blob staging under the reserved `__azure_tar__/` default `workPrefix` when block plans exceed Azure's 50,000 committed-block limit, including iterative multi-level stitching and `lowMemory` page-by-page segments with keys `__azure_tar__/<run-uuid>/seg-l<level>-<index>`.
- Target protection: `targetKey` values equal to or under the configured `workPrefix` or reserved `__azure_tar__` root (including the bare `__azure_tar__` name) are rejected with `TarAzureError`, `ErrCode.INVALID_CONFIG`, and `detail.field = "targetKey"`.
- Lifecycle-only cleanup: the library performs no runtime deletion of segment or target blobs; Azure lifecycle-management policies on `workPrefix` expire segment blobs, with the required policy documented in `README.md` and `examples/azure-lifecycle-policy.json`.
- Metadata resolution via `getProperties`, paged metadata for `lowMemory`, version ID capture, and ETag/contentMD5/accessTier metadata.
- Source authorization for `Put Block From URL` via shared-key read SAS URLs (1-hour default, configurable and refreshed near expiry), `TokenCredential` Bearer `sourceAuthorization` with shared token refresh, or public blob URLs; source version IDs pin copy URLs when available.
- Optional `blockSize` (default 256 MiB, max 4,000 MiB), `sourceSasTtlMs`, and `signal: AbortSignal` cancellation.
- Bounded concurrency per phase (`metadata`, `uploads`, `copies`; defaults 16/8/8) with fail-fast dispatch after the first staging failure.
- MD5 validation: `transactionalContentMD5` for local staged blocks and `sourceContentMD5` for full-blob source copies when available; configurable via `validation`.
- Input size guard: archives exceeding Azure's maximum block blob bound fail early with `ErrCode.FILE_TOO_LARGE`; invalid config and file specs throw `TarAzureError` with structured `detail`.
- Exported `createTar`, `TarAzureError`, `ErrCode`, `TarResult`, and TypeScript declarations for config, file specs, concurrency, Azure adapters, and error codes.
- Azurite 3.38.0 integration setup, unit and fake-container tests, and a `sandbox/` example supporting connection strings and `DefaultAzureCredential`.
