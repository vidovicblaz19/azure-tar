# azure-tar

Create tar archives from Azure Blob Storage blobs using **server-side block staging** — **zero source data transfer through the client, near-zero CPU**.

Instead of downloading source blobs and building an archive locally, `azure-tar` stages small tar headers/padding locally and copies source blob byte ranges server-side with `Put Block From URL`, then commits the ordered block list with `Put Block List`.

## Features

- **Server-side source copies** — source blob bytes are never downloaded or re-uploaded by the client.
- **Arbitrary number of blobs** — source blob ranges are copied into the destination using Azure block staging.
- **Long filenames** — names of 100+ UTF-8 bytes are preserved using GNU tar LongLink records.
- **Large files** — entries of 8 GiB or larger use GNU base-256 size encoding.
- **Segment tree for large archives** — when a plan exceeds Azure's 50,000-block commit limit, `azure-tar` materializes intermediate segment blobs and stitches them through parent levels iteratively.
- **Low-memory mode** — optionally resolves metadata and commits segments page by page.
- **Bounded concurrency** — metadata, local block uploads, and server-side source copies have independent tunable caps.
- **Integrity validation** — MD5 checks for local blocks and full-blob source copies where Azure supports them.
- **TypeScript support** — declarations are generated from source JSDoc.

## Installation

```bash
npm install azure-tar @azure/storage-blob
```

`@azure/storage-blob` (`^12.34.0`) is a peer dependency. You supply and configure your own `ContainerClient`.

Requires **Node.js 22 or newer**.

## Quick start

With a connection string (including Azurite):

```js
import { BlobServiceClient } from '@azure/storage-blob';
import { createTar } from 'azure-tar';

const service = BlobServiceClient.fromConnectionString(
  process.env.AZURE_STORAGE_CONNECTION_STRING,
);
const container = service.getContainerClient('my-container');

const result = await createTar({
  container,
  files: [
    'photos/vacation/img001.jpg',
    'documents/report.pdf',
    'data/export.csv',
  ],
  targetKey: 'archive.tar',
});

console.log(result);
// => { key: 'archive.tar', size: 15204352, etag: '"..."', lastModified: Date, versionId?: '...' }
```

With Microsoft Entra ID (`@azure/identity` is installed by the consumer):

```js
import { DefaultAzureCredential } from '@azure/identity';
import { BlobServiceClient } from '@azure/storage-blob';
import { createTar } from 'azure-tar';

const service = new BlobServiceClient(
  'https://<account>.blob.core.windows.net',
  new DefaultAzureCredential(),
);

const result = await createTar({
  container: service.getContainerClient('my-container'),
  files: ['a/file.txt', 'b/file.bin'],
  targetKey: 'archive.tar',
});
```

All source blobs and the target must be in the same container for `1.0.0`. If `targetKey` already exists, it is overwritten by the commit.

## How it works

For each input blob, `azure-tar` plans tar blocks in order:

```
┌──────────┐  ┌───────────────────────┐  ┌────────┐  … × N blobs …  ┌────────────┐
│  header  │  │ source blob ranges    │  │  pad   │                 │ end blocks │
│  512 B   │  │ (server-side ranges)  │  │ 0-511B │                 │ 2 × 512 B  │
└──────────┘  └───────────────────────┘  └────────┘                 └────────────┘
     │                  │                      │                          │
     ▼                  ▼                      ▼                          ▼
  local             stageBlockFromURL       local bytes               local bytes
  stageBlock        (source URL + range)     stageBlock                stageBlock
     └──────────────────┴──────────────────────┴──────────────────────────┘
                                  │
                                  ▼
                         commitBlockList (ordered IDs)
```

- Local tar bytes (headers, LongLink records, zero padding, end blocks) are coalesced into local blocks and uploaded with `stageBlock`.
- Source data becomes copy blocks and is copied server-side with `stageBlockFromURL`.
- Block IDs are fixed-width deterministic base64 IDs.
- The final blob is only visible once `commitBlockList` succeeds; block completion order does not affect tar order.
- Intermediate segment blobs are used only when needed; they are left for the Azure lifecycle policy configured on `workPrefix` to expire.

## Compatibility

- Node.js `>=22`
- `@azure/storage-blob` `^12.34.0` as a peer dependency
- Azurite Blob service `3.38.0` for integration tests

## API

### `createTar(opts)`

Creates a tar archive from Azure blobs and returns its metadata.

| Option | Type | Required | Default | Description |
|--------|------|----------|---------|-------------|
| `container` | `ContainerClient` | yes | — | Azure `ContainerClient` containing sources and target |
| `files` | `(string \| TarFileSpec)[]` | yes | — | Blob names to include, in order |
| `targetKey` | `string` | yes | — | Destination blob name for the `.tar`; must not equal or lie under `workPrefix` or the reserved `__azure_tar__` root |
| `workPrefix` | `string` | no | `"__azure_tar__/"` | Reserved prefix for intermediate segment blobs when needed |
| `lowMemory` | `boolean` | no | `false` | Resolve metadata page by page and commit page segments |
| `validation` | `boolean` | no | `true` | Enable supported MD5 checks during staging |
| `largeFileSupport` | `boolean` | no | `true` | Use GNU base-256 encoding for entries >= 8 GiB |
| `blockSize` | `number` | no | `268435456` (256 MiB) | Maximum source copy range in bytes; max 4,000 MiB |
| `sourceSasTtlMs` | `number` | no | `3600000` (1 hour) | Shared-key source copy SAS lifetime in milliseconds; refreshed near expiry |
| `signal` | `AbortSignal` | no | — | Optional cancellation signal; stops new work and propagates abort errors |
| `concurrency` | `number \| { metadata?, uploads?, copies? }` | no | `16 / 8 / 8` | Caps concurrent Azure work per phase |

**Returns** `Promise<TarResult>`:

```ts
type TarResult = {
  key: string;
  size: number;
  etag: string;
  lastModified: Date;
  versionId?: string;
};
```

### File specs

Each `files` entry is either a blob name (metadata is fetched automatically) or:

```js
{
  name: 'path/to/blob.bin',
  size: 12345,       // optional; skips metadata fetch when provided
  mtime: new Date(), // optional; defaults to now when size is provided
}
```

When `name` matches a blob with a non-ASCII path, pass the raw blob name. When `size` is omitted, metadata (`contentLength`, `lastModified`, `etag`, `versionId`, `contentMD5`) is fetched from Azure.

### Validation

Config and file specs are validated before any Azure requests:

- `container` must be a `ContainerClient`-like object with `getBlobClient` and `getBlockBlobClient` methods;
- `targetKey` must be a non-empty string and must not equal or lie under the resolved `workPrefix` or the reserved `__azure_tar__` root (including the bare `__azure_tar__` name); use path-boundary-aware matching so lookalikes such as `__azure_tar__backup/archive.tar` remain allowed;
- `files` must be an array of non-empty blob names or specs with non-empty `name`;
- `size`, when provided, must be a non-negative safe integer;
- `mtime`, when provided, must be a valid `Date`;
- `workPrefix`, when provided, must be a non-empty string; custom values must stay dedicated to `azure-tar` and have a matching lifecycle policy;
- `lowMemory`, `validation`, and `largeFileSupport`, when provided, must be booleans;
- `blockSize`, when provided, must be a positive integer no greater than 4,000 MiB;
- `sourceSasTtlMs`, when provided, must be a positive integer;
- `signal`, when provided, must be an `AbortSignal`;
- `concurrency` must be a positive integer or an object with `metadata`, `uploads`, and/or `copies` positive integers.

Invalid values throw `TarAzureError` with `ErrCode.INVALID_CONFIG` and `detail.field` naming the offending option.

#### Validation / checksums

With `validation: true` (default):

- **Local staged blocks** send `transactionalContentMD5` (MD5 of the block bytes).
- **Full-blob source copies** send `sourceContentMD5` when Azure's `Get Blob Properties` returns `contentMD5`.
- **Partial source ranges** do not send `sourceContentMD5`, because the blob-level MD5 does not represent a range.

Azure also supports CRC64 options, but `azure-tar` does not calculate CRC64. `Get Blob Properties` only returns `contentMD5` for blobs stored with one. Requests without those properties still produce valid tar bytes; set `validation: false` to omit checksum options entirely.

### Low-memory mode and segments

With `lowMemory: true`, metadata is resolved in pages of 500 entries by default. Each page is planned and committed as one or more intermediate segment blobs under `workPrefix` (default layout `__azure_tar__/<run-uuid>/seg-l0-00000`), then the final target is assembled by copying segment ranges server-side and committing the final block list.

Even without `lowMemory`, if an archive would require more than **50,000 committed blocks** (or exceed the current segment plan buffer), `azure-tar` switches to segment staging automatically and stitches segments through one or more hierarchy levels until the final block list fits within Azure limits.

### Concurrency

`concurrency` controls in-flight requests per phase:

- `metadata`: `Get Blob Properties` requests
- `uploads`: local `stageBlock` requests
- `copies`: `stageBlockFromURL` requests

Defaults are `16`, `8`, and `8`. A positive integer applies the same limit to all phases. After the first staging failure, neither local uploads nor source copies dispatch new work; in-flight requests settle before the error is thrown.

### Large files and Azure block limits

Tar's octal size field supports entries up to 8 GiB minus 1 byte. With `largeFileSupport: true` (default), larger entries use GNU base-256 encoding, supported by GNU tar and bsdtar but not all legacy readers. Set it to `false` to reject entries >= 8 GiB with `ErrCode.FILE_TOO_LARGE`.

Azure block limits enforced/documented by this library:

| Limit | Value |
|-------|-------|
| Max committed blocks per blob | 50,000 |
| Max uncommitted blocks per blob | 100,000 |
| Max block size | 4,000 MiB on current service versions |
| Default copy block size | 256 MiB (`blockSize`) |
| Max block blob size | ~190.7 TiB with 4,000 MiB blocks × 50,000 blocks |

## Errors

`TarAzureError` is thrown for invalid configuration, invalid tar sizes, archive/block-limit failures, and internal auth token errors. It extends `Error` and exposes:

| Property | Type | Description |
|----------|------|-------------|
| `name` | `string` | Always `"TarAzureError"` |
| `code` | `ErrCodeValue` | One of the codes below |
| `detail` | `Record<string, unknown>` | Structured context about the failure |

| Code | `ErrCode` property | When it is thrown |
|------|--------------------|-------------------|
| `ERR_INVALID_CONFIG` | `INVALID_CONFIG` | Missing or invalid config or file specs; `detail.field` names the option |
| `ERR_INVALID_SIZE` | `INVALID_SIZE` | An entry size is negative or not a safe integer |
| `ERR_FILE_TOO_LARGE` | `FILE_TOO_LARGE` | An entry exceeds the octal size limit with `largeFileSupport: false`, or an archive exceeds block limits |

Azure SDK/API errors (auth, permissions, missing containers/blobs, archive-tier source rejection, lease/immutability conflicts, network failures) propagate **unwrapped** so callers can inspect `code`, `statusCode`, `details`, and other SDK fields.

On failure, `azure-tar` does not delete segment blobs or target blobs:

- segment blobs under `workPrefix` are left for the Azure lifecycle policy (see [Cleanup](#cleanup));
- the target blob is never deleted: Azure block-list commit is atomic, and an ambiguous commit failure or concurrent writer is safer handled by leaving the target intact;
- if result metadata retrieval fails after commit, the committed target is kept;
- uncommitted blocks are left to Azure's eventual garbage collection (typically about a week after last block activity).

## Operational limits and permissions

- **Same container:** all sources and the target must be in the same container in `1.0.0`. Cross-container/account source URL/auth support is not exposed yet.
- **Source auth for `Put Block From URL`:** `azure-tar` derives source access from the `ContainerClient` credential:
  - Shared-key/connection-string clients: generates a short-lived read SAS URL per source (default 1 hour; configurable via `sourceSasTtlMs` and refreshed near expiry during long runs).
  - `TokenCredential` clients: acquires one storage token with `https://storage.azure.com/.default`, shares it across source blobs, sends Bearer `sourceAuthorization`, and refreshes it near expiry.
  - Public/anonymous clients: uses the blob URL as-is.
- **Source versioning:** when `Get Blob Properties` returns a `versionId`, copy blocks pin that version in the source URL. Azure SDK `12.34` does not expose source `If-Match` conditions on `stageBlockFromURL`, so ETags are retained in metadata but not sent as copy conditions. Do not modify/delete sources during a run when versioning is disabled.
- **Archive tier:** `Put Block From URL` fails for source blobs in the `archive` tier; rehydrate sources first. The Azure error is passed through.
- **Cross-region/cross-account copies:** not specially optimized; server-side copies can incur egress/transaction charges. Only same-container sources are supported initially.
- **Costs:** staging/copying charges destination write transactions and source read transactions; intermediate segment blobs and uncommitted blocks add storage/transaction costs until the lifecycle policy expires segment blobs and Azure garbage-collects uncommitted blocks.
- **Leases/conditions:** no lease or conditional-header options are exposed in `1.0.0`; Azure lease/immutability failures surface as SDK errors.
- **Permissions:** the caller needs read access to source blobs plus write/create access to the destination container (for example `Storage Blob Data Contributor`, which grants read/write). The library performs no blob listing or blob deletion, so `list`/`delete` data-plane permissions are not needed by `createTar`. For SharedKey/SAS source copies, the source SAS needs read permission; for Entra, the identity needs read on sources and write on destination. Lifecycle management is an account management-plane policy separate from the caller identity.

## Cleanup

`createTar` only writes temporary intermediate segment blobs under `workPrefix` (default `__azure_tar__/`, laid out as `__azure_tar__/<run-uuid>/seg-l<level>-<index>`), and only when segment staging is required. No persistent pad objects are created.

### Lifecycle-only cleanup

`azure-tar` intentionally performs **no runtime deletion** of segment blobs. All segment cleanup is delegated to an Azure Blob Storage lifecycle-management policy matching `workPrefix` (by default `__azure_tar__/`). This avoids delete permissions and client-side cleanup races while covering success, failure, process crashes, force-kills, and host loss uniformly.

An optional `AbortSignal` cancels metadata/staging/copy/commit work, but still does not delete segment blobs; the lifecycle policy cleans them.

### Required lifecycle policy

Configure an Azure Blob Storage lifecycle-management policy for the container + `workPrefix` so segment blobs are removed on success, failure, crash, or lost host. Example policy:

```json
{
  "rules": [
    {
      "enabled": true,
      "name": "azure-tar-work-cleanup",
      "type": "Lifecycle",
      "definition": {
        "filters": {
          "blobTypes": ["blockBlob"],
          "prefixMatch": ["my-container/__azure_tar__/"]
        },
        "actions": {
          "baseBlob": {
            "delete": {
              "daysAfterModificationGreaterThan": 1
            }
          }
        }
      }
    }
  ]
}
```

Apply it with Azure CLI (a copy of this example policy is available at `examples/azure-lifecycle-policy.json`):

```bash
# If the account already has a management policy, merge this rule into its
# "rules" array first; `create` replaces the whole policy.
az storage account management-policy create \
  --account-name <account> \
  --resource-group <resource-group> \
  --policy @examples/azure-lifecycle-policy.json
```

Important details:

- `prefixMatch` entries include the container name. For multiple containers or a custom `workPrefix`, add one entry per `<container>/<workPrefix>` with the trailing slash, e.g. `my-container/__azure_tar__/` or `my-container/custom-work/`.
- `targetKey` is rejected if it equals or lies under the resolved `workPrefix` or the reserved `__azure_tar__` root; target blobs are never matched by the reserved work prefix and are never deleted by the library.
- Keep `workPrefix` dedicated to `azure-tar` segment blobs so the lifecycle rule never deletes unrelated data.
- **Migrating from `tmp/azure-tar/` (0.1.x):** update existing lifecycle policy `prefixMatch` entries from `<container>/tmp/azure-tar/` to `<container>/__azure_tar__/`, and delete any legacy `tmp/azure-tar/` segment blobs separately if desired. Callers needing a staged rollout can pass `workPrefix: "tmp/azure-tar/"` explicitly until their policy is updated.
- Azure evaluates lifecycle rules asynchronously (typically about once per day); use a short retention such as 1 day for temporary segments.
- The lifecycle policy covers committed segment blobs only. Uncommitted blocks are governed by Azure's eventual garbage collection, and the final target blob is not matched by the work prefix.
- To inspect or update an existing policy: `az storage account management-policy show --account-name <account> --resource-group <resource-group>`.

## TypeScript

Declarations are generated from source JSDoc and published with the package (`types` / `exports.types`). Public exports include:

- `createTar`
- `TarAzureError`
- `ErrCode`
- types: `TarAzureConfig`, `TarFileSpec`, `TarConcurrency`, `TarResult`, `ResolvedConfig`, `AzureContainer`, `AzureBlobInfo`, `ErrCodeValue`

## Development and testing

```bash
npm ci
npm run typecheck
npm run test:unit        # node --test unit suites only
npm run build
npm run test:types
```

`npm test` runs the unit suite. `npm run test:all` runs every test file including
integration tests, which require Azurite to be running.

Integration tests use Azurite:

```bash
docker compose up -d azurite
# wait until port 10000 is accepting connections
npm run test:integration
docker compose down -v
```

### Sandbox

The `sandbox/` directory contains a small example script. Set:

- `AZURE_STORAGE_CONNECTION_STRING` for a connection string (including local Azurite), or
- `AZURE_STORAGE_ACCOUNT_URL` with `DefaultAzureCredential` for Entra ID,
- `TAR_AZURE_CONTAINER` for the container name,
- `TAR_AZURE_TARGET` for the target tar name (optional),
- `TAR_AZURE_FILES` as a comma-separated list of blob names (or edit `FILES` in `sandbox/test.js`).

## License

MIT
