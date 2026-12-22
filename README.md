# gcs-tar

Create tar archives from Google Cloud Storage objects using [server-side compose](https://cloud.google.com/storage/docs/composite-objects) — **zero data transfer, near-zero CPU**.

Instead of downloading objects and building an archive locally, `gcs-tar` uploads small 512-byte tar headers and composes them with the original source objects entirely inside GCS. Source data is referenced in place, so object size does not matter (up to GCS's 5 TiB object limit).

## Features

- **Server-side composition** — no object data is downloaded or re-uploaded.
- **Any number of files** — sources are combined with a parallel merge tree that respects GCS's 32-source compose limit.
- **Long filenames** — names of 100+ UTF-8 bytes are preserved using GNU tar LongLink records.
- **Large files** — entries of 8 GiB or larger are supported via GNU base-256 size encoding.
- **Reusable padding** — zero-fill padding is assembled from cached power-of-two objects and shared across runs.
- **Low-memory mode** — optionally resolves and composes large file lists page by page.
- **Bounded concurrency** — metadata, upload, and compose work run with tunable request caps.
- **TypeScript support** — type declarations are generated from the source JSDoc.

## Installation

```bash
npm install gcs-tar @google-cloud/storage
```

`@google-cloud/storage` is a peer dependency; you provide and configure your own `Storage` instance.

## Quick start

```js
import { Storage } from '@google-cloud/storage';
import { createTar } from 'gcs-tar';

const bucket = new Storage().bucket('my-bucket');

const result = await createTar({
  bucket,
  files: [
    'photos/vacation/img001.jpg',
    'documents/report.pdf',
    'data/export.csv',
  ],
  targetKey: 'archive.tar',
});

console.log(result);
// => { key: 'archive.tar', size: '15204352', crc32c: 'abc123==' }
```

All source objects must be in the same bucket as the target. The target object is overwritten if it already exists.

## How it works

For each input object, `gcs-tar` uploads a 512-byte tar header. Padding (0–511 bytes) is assembled from cached zero-byte building blocks, and the archive ends with two 512-byte zero blocks. All parts are then composed server-side:

```
┌──────────┐  ┌──────────────┐  ┌────────┐
│  header  │  │  source file │  │  pad   │  …  × N files  …  end-blocks
│  512 B   │  │   (in-place) │  │ 0-511B │
└──────────┘  └──────────────┘  └────────┘
     ▲              ▲               ▲
  uploaded      already in        cached
  as object     source bucket     zero-fill
```

If the resulting part list exceeds 32 entries, `gcs-tar` composes it in parallel batches at each level of a merge tree until a single object remains. Intermediate compose objects and headers are removed on a best-effort basis when the call finishes.

Pad lookups are cached for the duration of a run, so each distinct padding size is resolved with a single existence check (and compose, if needed) no matter how many files share it. Metadata lookups, header uploads, and compose batches run with bounded internal concurrency (tunable via the `concurrency` option), so large archives neither flood the API with simultaneous requests nor upload parts strictly one at a time.

## Compatibility

gcs-tar requires Node.js 18 or newer and supports `@google-cloud/storage` v7, v8, and v9.

- `@google-cloud/storage` v8 and v9 require Node.js 22 or newer. On Node.js 18 and 20, use v7 (`npm install @google-cloud/storage@^7`).

CI runs unit tests on Node.js 18, 20, 22, 24, and 26, and runs the integration suite against `@google-cloud/storage` v7, v8, and v9.

## API

### `createTar(opts)`

Creates a tar archive from GCS objects and returns its metadata.

| Option | Type | Required | Default | Description |
|--------|------|----------|---------|-------------|
| `bucket` | `Bucket` | yes | — | GCS `Bucket` instance containing all sources and the target |
| `files` | `(string \| TarFileSpec)[]` | yes | — | Objects to include in the archive, in order |
| `targetKey` | `string` | yes | — | Destination key for the `.tar` object |
| `workPrefix` | `string` | no | `"tmp/gcs-tar/"` | Prefix for temporary headers and intermediate compose objects |
| `padPrefix` | `string` | no | `"tmp/gcs-tar-pad/"` | Prefix for cached zero-fill pad objects; derived from `workPrefix` |
| `validation` | `boolean` | no | `true` | Enable CRC32C integrity validation on uploaded objects |
| `lowMemory` | `boolean` | no | `false` | Resolve and compose files page by page |
| `largeFileSupport` | `boolean` | no | `true` | Use GNU base-256 encoding for entries of 8 GiB or larger |
| `concurrency` | `number \| { metadata?, uploads?, compose? }` | no | `16 / 8 / 8` | Caps concurrent GCS requests per phase |

If `padPrefix` is not set, it defaults to `<workPrefix without trailing slash>-pad/`.

**Returns** `Promise<{ key: string, size: string, crc32c: string }>` — the target key and its GCS metadata. `size` is returned as a decimal string; `crc32c` is the object's base64 CRC32C checksum.

#### File specs

Each entry in `files` is either a GCS object key (metadata is fetched automatically) or a spec object:

```js
{
  name: 'path/to/file',
  size: 12345,           // optional
  mtime: new Date(),     // optional
}
```

- When `size` is omitted, `size` and `updated` time are read from GCS metadata (an explicit `mtime` is used only as a fallback for the timestamp).
- When `size` is provided, no metadata request is made, and `mtime` defaults to the current time.

#### Validation

Config and file specs are validated before any GCS requests are made. Each entry must be a non-empty string or an object with a non-empty `name`; `size`, when provided, must be a non-negative safe integer; `mtime`, when provided, must be a valid `Date`; `targetKey` must be a non-empty string; `workPrefix` and `padPrefix`, when provided, must be strings; and `concurrency`, when provided, must be a positive integer or an object of positive integers. Invalid values throw `TarGcsError` with `ErrCode.INVALID_CONFIG` and a `detail.field` naming the offending option.

#### Low-memory mode

With `lowMemory: true`, `files` is processed in pages of 500 entries. Each page is composed into an intermediate segment using the same merge tree, and the segments are stitched into the final archive. This bounds metadata memory usage and keeps every compose request within GCS's 32-source limit.

#### Concurrency

`concurrency` controls how many GCS requests run at once. A positive integer applies the same cap to all three phases; an object tunes them separately (`metadata` lookups, header/part `uploads`, and `compose` batches). Defaults are `16`, `8`, and `8`. Raise them to speed up very large archives, or lower them to reduce load on the project.

#### Large files

Tar's classic octal size field supports up to 8,589,934,591 bytes (just under 8 GiB) per entry. With `largeFileSupport: true` (default), larger entries use GNU base-256 encoding, supported by GNU tar and bsdtar but not by some strict or legacy tar readers. Set `largeFileSupport: false` to reject such entries with `ErrCode.FILE_TOO_LARGE` instead. This limit applies per entry; the total archive is bounded by GCS's 5 TiB object limit.

## Errors

`TarGcsError` is thrown for invalid configuration and invalid tar metadata. It extends `Error` and exposes:

| Property | Type | Description |
|----------|------|-------------|
| `name` | `string` | Always `"TarGcsError"` |
| `code` | `ErrCodeValue` | One of the codes below |
| `detail` | `Record<string, unknown>` | Structured context about the failure |

| Code | `ErrCode` property | When it is thrown |
|------|--------------------|-------------------|
| `ERR_INVALID_CONFIG` | `INVALID_CONFIG` | Missing or invalid config or file specs; `detail.field` names the offending option |
| `ERR_INVALID_SIZE` | `INVALID_SIZE` | An entry size is negative or not a safe integer |
| `ERR_FILE_TOO_LARGE` | `FILE_TOO_LARGE` | An entry exceeds the octal size limit with `largeFileSupport: false` |

Batched compose failures throw an `AggregateError` whose `errors` array contains each underlying GCS error; single-batch compose failures and all other GCS API errors propagate unchanged.

## Operational limits

`createTar` relies on the GCS compose API, which imposes constraints beyond this library:

- **Same bucket:** all source objects and the target must live in the bucket passed as `bucket`.
- **Same storage class:** all source objects must share one storage class; GCS compose rejects mixed classes. Temporary headers and pads are uploaded using the bucket's default storage class, so sources using a different class will fail to compose. Use a bucket whose default class matches the sources, or keep sources in the bucket's default class.
- **Non-Standard classes:** composing Nearline, Coldline, or Archive objects can incur retrieval and early-deletion charges, and temporary objects inherit the same class. GCS recommends Standard storage for compose operations.
- **Maximum size:** the final tar is limited to 5 TiB, GCS's maximum object size.
- **Source immutability:** do not overwrite or delete source objects while `createTar` is running. Headers are built from metadata fetched before compose and source generations are not pinned, so modifying a source can produce an invalid archive.
- **Versioning and soft delete:** cleanup is best-effort. With Object Versioning or soft delete enabled, deleted temporary objects may become noncurrent or soft-deleted and continue to incur storage costs. Configure lifecycle rules on `workPrefix` and `padPrefix` (see [Cleanup](#cleanup)).

### Permissions

The caller needs the following IAM permissions:

| Permission | Required for |
|------------|--------------|
| `storage.objects.get` | Reading source object metadata |
| `storage.objects.create` | Uploading headers, pads, and the target |
| `storage.objects.delete` | Cleaning up temporary objects and overwriting an existing target |
| `storage.objects.list` | Discovering existing pad objects |

A role such as `roles/storage.objectUser` grants all of these permissions.

## Cleanup

`createTar` creates temporary objects under `workPrefix` (default `tmp/gcs-tar/`) — headers and intermediate merges — and cached zero-fill objects under `padPrefix` (default `tmp/gcs-tar-pad/`, including the `sz/` cache). Work objects are cleaned up on a best-effort basis; cached pad objects are intentionally kept for reuse across runs. Neither is guaranteed to be removed automatically.

Configure a **lifecycle rule** on the bucket to delete both prefixes after 24 hours:

| Prefix | Rule |
|--------|------|
| `tmp/gcs-tar/` | Delete objects older than 24 hours |
| `tmp/gcs-tar-pad/` | Delete objects older than 24 hours |

If you customize `workPrefix` or `padPrefix`, apply the same rules to your custom prefixes.

## TypeScript

TypeScript declarations are generated from the source JSDoc and published with the package (`types` and `exports.types`), so both TypeScript and JavaScript consumers get autocomplete and type checking. The package exports `createTar`, `TarGcsError`, `ErrCode`, and the types `TarGcsConfig`, `TarFileSpec`, `TarConcurrency`, and `ErrCodeValue`.

## License

MIT
