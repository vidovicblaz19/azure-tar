# azure-tar implementation plan

Status: Draft for review — updated for `1.0.0`
Baseline: `gcs-tar` 1.5.0 architecture copied into `../azure-tar`
Target: `azure-tar@0.1.0` (initial release; current is `1.0.0`)

> **Current (1.0.0):** default `workPrefix` is `__azure_tar__/`; target keys
> equal to or under the resolved `workPrefix` or reserved `__azure_tar__` root
> are rejected with `ErrCode.INVALID_CONFIG`; lifecycle policy examples target
> `<container>/__azure_tar__/`; cleanup remains lifecycle-only with no runtime
> deletions. The 0.1.0 default was `tmp/azure-tar/`.

## 1. Goal

Build a sibling of `gcs-tar` for **Azure Blob Storage** with the same core promise:

> Create tar archives from Azure blobs using server-side block staging — **zero source data transfer through the client, near-zero CPU**.

The client uploads only:

- tar headers (512 B per entry, plus GNU LongLink records when needed)
- zero-fill padding / end-of-archive blocks
- metadata requests

Source blob bytes are copied server-side by Azure into the destination block blob using staged blocks and block-list commit. No source blob is downloaded and re-uploaded by the client.

The library should preserve the useful behavior of `gcs-tar`:

- server-side archive assembly
- arbitrary number of input blobs
- GNU LongLink support for names >= 100 UTF-8 bytes
- GNU base-256 support for entries >= 8 GiB (`largeFileSupport`)
- TypeScript declarations generated from JSDoc
- config and file-spec validation with structured errors
- bounded concurrency with tunable limits
- `lowMemory` paged metadata/segment processing
- `workPrefix` intermediate cleanup and lifecycle guidance
- optional upload/copy integrity validation
- best-effort cleanup and overwrite semantics
- emulator-backed integration tests and CI

The main architectural difference is that Azure has no `compose` API. Azure Block Blob staging is the equivalent primitive.

---

## 2. Decisions for the initial release

| Item | Decision |
|---|---|
| Package name | `azure-tar` (verify npm availability again before first publish; `azure-tar` was unclaimed when checked) |
| Initial version | `0.1.0` |
| Node.js engine | `>=22` — current `@azure/storage-blob` 12.34.0, `@azure/identity` 4.x, and Azurite 3.38.0 require Node >=22 |
| Azure SDK | peer dependency `@azure/storage-blob: ^12.34.0`; same version as devDependency |
| Required client input | `container: ContainerClient` (caller brings own `@azure/storage-blob` client) |
| Source/target location | Same container for initial release (matches GCS same-bucket rule; cross-container/account can be added later with explicit source URL/auth support) |
| Public API | `createTar({ container, files, targetKey, ... })` |
| File vocabulary | blob names instead of object keys; `TarFileSpec.name` stays the same shape |
| Work prefix default | `"__azure_tar__/"` |
| Pad prefix | **Removed** — no persistent pad objects are required on Azure; zero padding is generated locally and/or coalesced into local blocks |
| Concurrency phases | `metadata`, `uploads`, `copies` (replaces GCS `compose`; `uploads` = local `stageBlock`, `copies` = `stageBlockFromURL`) |
| Result shape | `{ key, size: number, etag: string, lastModified: Date, versionId?: string }` (Azure has no crc32c; export `TarResult` type) |
| Error class | `TarAzureError` (replaces `TarGcsError`); keep `ErrCode` values for invalid config/size/too-large |
| Emulator | Azurite Blob service, pinned Docker image, default dev account/container |
| CI Node matrix | `22`, `24`, `26` (drop Node 18/20; SDK requires >=22) |
| CI storage matrix | No GCS-style peer major matrix; one `@azure/storage-blob` 12.x baseline |

If any of these need to change, do it before Phase 2 because tests, types, and workflows depend on the names.

---

## 3. Why Azure fits the tar model

### 3.1 GCS compose vs Azure block blobs

`gcs-tar` currently does:

1. Upload a 512 B tar header object per file.
2. Reuse cached pad objects for 0–511 B padding.
3. Compose headers + source objects + pads + 1024 B end blocks with GCS `compose`.
4. Build a merge tree because compose accepts at most 32 sources per call.

Azure does this instead:

1. Create/plan an ordered block list for the destination block blob.
2. Stage local tar bytes with **`Put Block` / `BlockBlobClient.stageBlock`**:
   - header blocks
   - LongLink header/body blocks
   - padding blocks
   - end-of-archive zero blocks
3. Stage source data with **`Put Block From URL` / `BlockBlobClient.stageBlockFromURL`**:
   - source blob URL plus a byte range
   - ranges can be split into blocks up to the configured block size
4. Commit the ordered list with **`Put Block List` / `BlockBlobClient.commitBlockList`**.

The final blob is only visible once `commitBlockList` succeeds. Block completion order does not need to match final order; the block list supplied to `commitBlockList` defines the final byte order.

### 3.2 Advantages over GCS for this use case

- **No minimum block size.** Arbitrary tiny blocks are legal.
- **Different block sizes are allowed in one blob.**
- **Blocks can be staged out of order** and committed in tar order.
- **Duplicate block IDs are legal in a `Put Block List`.** Docs explicitly say the same block ID can appear more than once in the same list; this enables pad-block reuse if desired.
- **No temporary header objects required.** Header bytes can be staged directly as local blocks on the destination.
- **No persistent pad object cache or `list` permission required.** Generate zeros locally, or stage one zero block per size once per run and reference it multiple times.
- **Source snapshots/version IDs** can be embedded in source URLs when available (`versionid` / `snapshot`), which can strengthen source immutability compared with GCS compose.
- **Larger theoretical maximum blob** (~190.7 TiB with 4,000 MiB blocks × 50,000 blocks, depending on service version).

### 3.3 Azure limits and constraints to design around

These are hard constraints that must be reflected in code, tests, and README:

| Constraint | Implication |
|---|---|
| Max **50,000 committed blocks** per blob | Each listed block occurrence counts. Plan block-list size and commit intermediate segment blobs when needed. |
| Max **100,000 uncommitted blocks** per blob | Avoid staging more than 100k blocks without committing. |
| Max block size via `Put Block` / `Put Block From URL` | **4,000 MiB** on service version `2020-04-08`+; older versions limit URL-copied blocks to 100 MiB and blob size to ~4.75 TiB. Use a safe default block size (e.g. 256 MiB) and pass a modern `x-ms-version`. |
| Block IDs | Base64 string <= 64 bytes **before encoding**; all block IDs for a blob must have the **same byte length**; duplicate block IDs allowed in `Put Block List`. |
| Max block blob size | ~190.7 TiB with 4,000 MiB blocks / 50,000 blocks. Document actual supported cap and limits by API version. |
| `Put Block From URL` source authorization | Source blob must be public, or accessible with SAS in source URL, or authorized with Entra bearer via `x-ms-copy-source-authorization` (service version `2020-10-02`+). Shared Key on destination does not automatically authorize the source URL; provide a SAS strategy or source authorization strategy. |
| Source tier | `Put Block From URL` fails against an `archive`-tier source blob; source must be rehydrated/online. |
| Cross-account/region | Same container/account is simplest. Cross-account source requires source auth; cross-region copies can incur egress; do not promise same-region automatic optimization. |
| Uncommitted blocks | Garbage collected eventually (about a week after last successful Put Block/Put Block List activity if uncommitted); no visibility as committed blob content. On failed runs, best-effort cleanup of newly-created partial blobs; cannot always remove uncommitted blocks immediately. |
| Existing blob overwrite | `Put Block List` replaces the committed block list; requires write authorization. Overwriting an `archive` blob fails. |
| Tier/cost | `Put Block From URL` charges destination write transactions + source read transactions; cross-region egress; temporary/intermediate segment blobs and uncommitted blocks have storage/transaction costs. |
| Source mutability | Do not modify/delete sources during creation. Pin version/snapshot where available; otherwise document same caveat as GCS. |
| Block ID size/reuse | Use fixed-width IDs so all blocks share one encoded length. Keep IDs unique for local blocks; pad block IDs may repeat only if explicitly designed and tested. |

### 3.4 What is intentionally not carried over from gcs-tar

- GCS `compose` merge tree over source object keys -> replaced by Azure block list planning + optional intermediate segment tree.
- `padPrefix`, `ensureBasePads`, `ensurePad`, pad object existence/compose checks -> **remove**. Pad bytes are generated locally and/or represented by reusable staged zero blocks.
- `crc32c` result -> replaced by Azure `etag`/`lastModified`/optional `versionId`.
- GCS-specific headers/auth/permissions (`@google-cloud/storage`, GCS storage classes, fake-gcs-server, GCS publish package references).
- Node 18/20 and GCS peer-major CI matrix.

---

## 4. Required repository changes by area

### 4.1 Package / metadata

- `package.json`
  - `name`: `azure-tar`
  - `version`: `0.1.0`
  - `description`: Azure Blob Storage tar archives via server-side block staging
  - `engines.node`: `>=22`
  - `peerDependencies`: `"@azure/storage-blob": "^12.34.0"`
  - `devDependencies`: remove `@google-cloud/storage`; add `@azure/storage-blob` (same range)
  - keywords: add `azure`, `azure-blob-storage`, `block-blob`, `blob-storage`; remove `gcs`/`google-cloud-storage`
  - repository/bugs URLs: update to new Azure repo when created
  - scripts: keep `build`, `build:types`, `typecheck`, `test:unit`, `test:integration`, `pretest:types`, `test:types`; consider `test:all` or keep current convention
  - `files`: keep `dist/`
  - `exports`: keep root ESM/types export pointing at `dist/index.*`
- `package-lock.json`: regenerate; remove GCS dependency tree
- `.nvmrc`: keep v24.11.1 (or update to current Node 24 LTS; CI covers 22/24/26)
- `.gitignore`: replace `sandbox/service-account.json` with appropriate sandbox secret file, e.g. `sandbox/.env` / `sandbox/local.settings.json`; keep node_modules and sandbox ignored secrets
- `LICENSE`: keep MIT

### 4.2 Source files

| Current file | Action |
|---|---|
| `src/tar.js` | Keep tar encoding algorithms (headers, LongLink, base-256, `pad512`) and swap error class/name to Azure. Remove/stop using `PAD_SIZES`/`decomposeBits` if Azure pad references are removed. Update unit tests accordingly. |
| `src/concurrency.js` | Keep `mapLimit`; rename phase comments/constants from GCS compose to Azure staging/copies. Export defaults for `metadata` 16, `uploads` 8, `copies` 8 (or document final names). |
| `src/errors.js` | Rename `TarGcsError` -> `TarAzureError`; update `name` and messages; remove GCS wording. Keep `ErrCode` (`INVALID_CONFIG`, `INVALID_SIZE`, `FILE_TOO_LARGE`); add Azure-specific code only if needed (e.g. block/range limit if not handled by segmentation). |
| `src/config.js` | Replace `GcsBucket`/`TarGcsConfig` with `AzureContainer`/`TarAzureConfig`; required `container`, `files`, `targetKey`; `workPrefix` default `__azure_tar__/`; reject targets inside `workPrefix` or reserved `__azure_tar__` root; remove `padPrefix`; maybe add `blockSize` option or internal default; rename `concurrency.compose` -> `concurrency.copies`; update validation messages from GCS/object keys to Azure/container/blobs. |
| `src/gcs.js` | Replace with `src/azure.js` (or rewrite and delete `src/gcs.js`). Implement Azure client operations, metadata resolution, source URL/auth helper, stage local blocks, stage source ranges, segment planning/commit, cleanup. |
| `src/pad.js` | Delete. Replace pad behavior with local zero-buffer generation/coalescing or staged zero block IDs in block planner. Update imports/tests. |
| `src/index.js` | Rewrite orchestration for Azure block staging: resolve config, resolve files, build ordered block plan, stage blocks with bounded concurrency, commit target, handle lowMemory/segments/cleanup/result metadata. Rename internal types/functions; remove GCS-specific `resultMeta` fields (`crc32c`). |
| `src/azure.js` (new) | Azure adapters: `resolveFiles`, `resolveFilesPaged`, `getBlobInfo` (`getProperties`), `buildSourceUrl` / auth/SAS support, `stageLocalBlock`, `stageSourceRange`, `commitBlocks`, `deleteBlobIfExists`. Keep Azure SDK errors unwrapped. |
| `dist/*` | Regenerate via `npm run build` after JSDoc/source updates; remove old `dist/pad.d.ts`, `dist/gcs.d.ts`, add `dist/azure.d.ts` as generated; commit generated output if workflow continues to check it. |

### 4.3 Tests

- `test/setup.js`
  - Replace `@google-cloud/storage` with `@azure/storage-blob`.
  - Build `BlobServiceClient` from Azurite connection string or `AZURE_STORAGE_CONNECTION_STRING`; use container `test-container` (or create per run).
  - Helpers: `createContainer`, `uploadBlob(name, content)`, `downloadBlob(name)`, `deleteBlob`, cleanup container/blob prefixes.
  - Confirm URL-copy auth works against Azurite (same instance); provide source URL/SAS helper as needed.
- `test/create-tar.test.js`
  - Rename GCS variables (`bucket` -> `container`, `upload`, `download`) to Azure equivalents.
  - Keep behavioral cases: empty archive, single file, two different sizes, metadata result, direct container instance, 100 small files (block-list/segment behavior), 5 MB file, long names (80/99/100/200), multibyte UTF-8 byte length, very long name near Azure blob name limit, duplicate names.
  - Add block-list/tar extraction validation appropriate to Azure (`tar` bytes / `tar -tf` if available).
  - Remember Azurite max blob size is about 2 GiB; keep emulator tests small; large-file >8 GiB is covered by unit/planner tests with fakes, not Azurite.
- `test/low-memory-unit.test.js`
  - Replace `FakeBucket` with `FakeContainer` / `FakeBlobClient` that records `stageBlock`, `stageBlockFromURL`, `commitBlockList`, `getProperties`, `deleteIfExists`.
  - Reuse/rewrite orchestration tests: pages, block ordering, pad/zero behavior, block limit segmentation, cleanup force/delete semantics, lowMemory equivalence.
  - Remove GCS pad cache tests; replace with Azure block reuse/coalescing/segment tests.
- `test/tar-unit.test.js`
  - Update imports/error names; keep `encodeHeader`, LongLink, base-256, `pad512` tests.
  - Update config validation tests: `container`, `targetKey`, `files`, `workPrefix`, no `padPrefix`, `concurrency` fields `metadata/uploads/copies`, optional `blockSize`.
  - Update cleanup `force` equivalent: Azure cleanup uses `deleteIfExists`/explicit delete; assert no list requirement.
- `test/concurrency-unit.test.js`
  - Rename config phase expectations (`copies`), test bounds for `stageBlock`/`stageBlockFromURL`/metadata and ordering.
- `test/types/smoke.ts`
  - Import from `azure-tar`; use `ContainerClient` from `@azure/storage-blob`.
  - Exercise `TarAzureConfig`, `TarFileSpec`, `TarConcurrency`, `TarResult`, `TarAzureError`, `ErrCode`, `ErrCodeValue`.
- Optional new `test/azure-planner-unit.test.js`
  - Block ID fixed-width/base64 length, duplicate pad block IDs if using them, local block coalescing, source range splitting at `blockSize`, max 50,000 committed / 100,000 uncommitted boundary, segment tree > block limit, cleanup on failure.

### 4.4 Docker / local emulator

Replace `docker-compose.yml` completely:

```yaml
services:
  azurite:
    image: mcr.microsoft.com/azure-storage/azurite:3.38.0
    command:
      - azurite-blob
      - --blobHost
      - 0.0.0.0
      - --blobPort
      - "10000"
      - --location
      - /data
      - --loose
      - --skipApiVersionCheck
    ports:
      - "10000:10000"
    tmpfs:
      - /data
```

Implementation notes:
- Confirm exact flags against chosen Azurite version; `--loose` and `--skipApiVersionCheck` should be verified with the SDK version. If not supported, remove and rely on defaults.
- Default Azurite dev account: `devstoreaccount1`; blob endpoint `http://127.0.0.1:10000/devstoreaccount1`.
- Use a well-known dev key/connection string from Azurite docs in test setup or env.
- Healthcheck/CI wait: poll the blob endpoint with `curl -s -o /dev/null` (HTTP error still proves port is listening) or a small Node TCP/HTTP probe; do not use `curl -f` because unauthenticated list may return 4xx.
- Ensure integration tests delete created blobs/containers and do not depend on host-persisted Azurite data.

### 4.5 CI and publish workflows

`.github/workflows/ci.yml`:
- Remove `@google-cloud/storage` peer matrix jobs and version verification.
- Unit/test matrix: Node `22`, `24`, `26`.
- Typecheck job on `.nvmrc` Node.
- Build job: `npm ci`, `npm run build`, `npm run test:types`, `git diff --exit-code -- dist/`.
- Integration job: Node likely `24` (at least one; optionally 22/24); start Azurite with pinned image, wait for port, run `npm run test:integration`, stop container in `if: always()`.
- Keep `permissions: contents: read` and concurrency group.

`.github/workflows/publish.yml`:
- Remove GCS peer/storage matrix; run unit tests on Node 22/24/26, typecheck, build/type tests/dist check.
- Integration job uses Azurite instead of fake-gcs-server.
- Update npm stage publish summary/package name from `gcs-tar` to `azure-tar`.
- Keep OIDC trusted publishing, staged publishing, tag/version check, prerelease `next` tag behavior.
- Update failure/approval text and package URL to `azure-tar`.

### 4.6 Sandbox

`sandbox/package.json`:
- `dependencies`: `@azure/storage-blob` `^12.34.0`, `azure-tar: "file:.."`; optionally `@azure/identity` if sandbox demonstrates DefaultAzureCredential.

`sandbox/test.js`:
- Replace GCS setup with Azure:
  - `AZURE_STORAGE_CONNECTION_STRING` for shared-key/emulator/local usage, or `AZURE_STORAGE_ACCOUNT_URL` + `DefaultAzureCredential`.
  - `TAR_AZURE_CONTAINER` (default placeholder)
  - `TAR_AZURE_TARGET` (default timestamped tar name)
  - `FILES` list of blob names.
- Use `BlobServiceClient.fromConnectionString(...)` / `new BlobServiceClient(accountUrl, new DefaultAzureCredential())`, get `container.getContainerClient?`/`serviceClient.getContainerClient(containerName)` and call `createTar({ container, files, targetKey })`.
- Update output/delete instruction (`az storage blob delete ...` / portal / CLI), output result fields (`etag`, `size`, `lastModified`).

### 4.7 Documentation

`README.md` full rewrite (not a search/replace):
- Title/description: azure-tar + Azure Blob Storage + server-side block staging + zero transfer.
- Install: `npm install azure-tar @azure/storage-blob`
- Quick start with `BlobServiceClient`/`ContainerClient`.
- How it works diagram: `[header block | source blob range blocks | pad block] × N + end blocks`, staged and committed via `Put Block List`; note no client download/upload of source bytes.
- Compatibility/engines: Node >=22; `@azure/storage-blob` ^12.34.0; Azurite integration.
- API table:
  - `container`, `files`, `targetKey`, `workPrefix`, `lowMemory`, `validation`, `largeFileSupport`, `concurrency`, optional `blockSize` if exposed.
- File specs + validation section.
- Low-memory / segment staging explanation.
- Concurrency phase names (`metadata`/`uploads`/`copies`).
- Large files + Azure block limits.
- Errors section (`TarAzureError`, `ErrCode`, `AggregateError` if applicable, Azure SDK errors pass through unwrapped).
- Operational limits: Azure block blob limits, 50k blocks/100k uncommitted, block max, max blob size, source auth/SAS/Entra, archive-tier rehydration, cross-region egress, tier/cost, source immutability, version pinning.
- Permissions: Azure RBAC (`Storage Blob Data Contributor`/read/write/delete; list not needed unless discovery used; permissions for source read + destination write, SAS/Entra specifics).
- Cleanup: `workPrefix` intermediate segment blobs only; lifecycle rule; uncommitted-block auto-GC caveat; failed target cleanup note; no padPrefix.
- TypeScript exports list.
- Development/testing commands and Azurite instructions; sandbox env vars.

`CHANGELOG.md`:
- Reset or start new history with `## 0.1.0` initial release entry. Do not keep `gcs-tar` 1.5.0 history as if it were azure-tar history; optionally mention “based on gcs-tar 1.5.0 architecture” in intro.
- Add `1.5.0`-derived fixes/changes only as implemented in Azure phases (validation, concurrency, paging, etc. already in baseline should be summarized under 0.1.0).

`plan.md`: keep checklist/phase progress updated as work proceeds.

---

## 5. Azure implementation design details

### 5.1 Block plan model

Build an ordered plan first, then execute:

```text
type PlanSegment =
  | { kind: 'local', bytes: Buffer }
  | { kind: 'copy', blobName: string, offset: number, count: number, ... }
```

For each file entry in input order:

1. Header bytes:
   - if UTF-8 byte length >= 100: LongLink header (`512 B`) + LongLink body (`pad512(byteLength + 1)`)
   - normal tar header (`512 B`)
2. Source data plan:
   - if `size > 0`: one or more `copy` segments split by `sourceBlockSize` (e.g. 256 MiB default)
   - if `size === 0`: no source copy block needed (header + padding/next local bytes)
3. Pad bytes:
   - `padLen = (pad512(size) - size) || 0`; zeros appended as local bytes (0–511 B)
4. End of archive: two 512 B zero blocks (`1024 B` total).

Coalesce consecutive `local` segments into one or more local blocks up to a configured local block cap; this automatically combines:
- LongLink header + body
- padding after previous file + next LongLink/header
- consecutive zero-size entries
- tail padding + end blocks

Typical block count per non-empty file ≈ `1 local block + ceil(size / copyBlockSize)` data blocks. Empty archive can be a single 1024 B local block or direct single `Put Blob`.

### 5.2 Block IDs

- All block IDs for one blob must share the same byte length / encoded length.
- Generate fixed-width base64 IDs, e.g. 12-byte binary counter/kind prefix -> 16-char base64; or 8-byte/12-byte IDs with kind + index.
- Keep IDs deterministic within a run for debugging.
- If using pad block reuse, reserve one fixed-width ID namespace for pad sizes and verify duplicate IDs are accepted by Azurite and real Azure; otherwise coalesce/upload local zero bytes per file. **Start with coalescing local bytes** (simpler, fewer block list entries); add cached pad block IDs only if request-count rationale is proven. Document the final choice.

### 5.3 Block limits and intermediate segments

- Count all entries in a target block list; max **50,000 committed blocks**.
- If plan would exceed 50,000 blocks:
  - commit one or more intermediate block blobs under `workPrefix` + run token (each <=50,000 blocks),
  - final target block list references each intermediate segment via `stageBlockFromURL` source range blocks (split any segment larger than max block size),
  - iteratively merge segments through parent levels if needed (same concept as GCS merge tree, but materialized segment blobs).
- `lowMemory: true`: resolve metadata in pages (500 entries like GCS) and commit per-page intermediate segments, then stitch final target; keeps block IDs/metadata bounded.
- `workPrefix` only stores intermediate segment blobs when needed; no header/pad objects. Cleanup known segment keys via `deleteIfExists` (best effort); if cleanup uses prefix listing, document `storage blob list`/`list` permission requirement. Prefer known keys to avoid requiring list permission.

### 5.4 Auth/source URL strategy (spike in Phase 4)

`stageBlockFromURL` needs a source URL that Azure can read. Design a `buildSourceUrl(blobName, blobInfo)` helper with documented behavior:

- **Same account + SharedKey credential:** generate short-lived read SAS query params for the source blob (using `StorageSharedKeyCredential` key/account; keep expiry safely longer than run); append to source URL.
- **Entra/TokenCredential:** use source authorization bearer header (`x-ms-copy-source-authorization` equivalent supported by SDK) or a SAS URL callback; verify SDK option names during Phase 4.
- **Public/SAS source URLs:** allow caller to provide `sourceUrl`/`getSourceUrl` callback if cross-account or custom auth is needed (future extension; same-container initial).
- **Azurite:** verify same-container URL from `blobClient.url` + SAS/no-auth works; document any emulator difference.
- Never log SAS tokens/keys.

### 5.5 Metadata and result

`resolveFiles`:
- `BlobClient.getProperties()` returns `contentLength`, `lastModified`, `etag`, `versionId?`, `contentMD5?`, `accessTier?`.
- `size`/`mtime` from spec skip metadata fetch where possible (match gcs-tar semantics); otherwise fetch properties.
- Validate/record `etag` and version/snapshot for source pinning if supported.
- Result after commit: `target.getProperties()` -> `{ key: targetKey, size: contentLength, etag, lastModified, versionId? }`.

### 5.6 Validation and failures

- `validation` default true: compute MD5 for local staged blocks (`transactionalContentMD5` if supported) and/or pass source MD5/CRC64 when metadata provides them. Document exactly what is validated and what Azure may not expose.
- Azure SDK auth/network/API errors pass through unwrapped; internal config/limits errors use `TarAzureError`.
- On staging/commit failure: best-effort delete intermediate segments created by this run; attempt clean target only if this run created it (avoid deleting a pre-existing target blob); uncommitted blocks expire/garbage-collect per Azure behavior.
- Bounded concurrency should preserve plan order; `mapLimit` stops dispatching after first failure and waits for in-flight work.
- Empty input: commit 1024 zero bytes via local block (or direct upload if valid), return metadata.

---

## 6. Implementation phases

Each phase should be reviewable and leave the repo in a testable state. Do not start the next phase until its review gate passes.

### Phase 0 — Confirm plan and decisions (review gate)

- [x] Confirm package name `azure-tar`, version `0.1.0`, Node `>=22`, and API option names (`container`, `targetKey`, `concurrency.copies`, result shape).
- [x] Confirm same-container scope for initial implementation and auth strategy expectations.
- [x] Confirm `padPrefix` removal and local coalesced block strategy.
- [x] Confirm Azurite image pin `3.38.0`.

**Gate:** decisions accepted; no code changes yet.

---

### Phase 1 — Repository identity and package baseline

- [x] Rename `package.json`: `azure-tar`, version `0.1.0`, description, engines `>=22`, keywords, repository/bugs URLs.
- [x] Replace dependencies: remove `@google-cloud/storage`; add `@azure/storage-blob` `^12.34.0` to peer + dev; regenerate `package-lock.json`.
- [x] Update `.nvmrc` decision/Node version; update `.gitignore` for Azure sandbox secret file.
- [x] Reset `CHANGELOG.md` to `azure-tar` 0.1.0 skeleton.
- [x] Remove no-longer-applicable GCS scripts/jobs references in package metadata.
- [x] Ensure `npm install` succeeds from clean state.

**Gate:** `npm ci` works; package metadata has no `gcs-tar`/Google references; lockfile clean.

---

### Phase 2 — Azurite test infrastructure and Docker Compose

- [x] Replace `docker-compose.yml` with pinned Azurite Blob service (port 10000, ephemeral data/tmpfs, healthcheck/wait guidance).
- [x] Rewrite `test/setup.js` to export Azure service/container test helpers using `@azure/storage-blob`:
  - connection-string/shared-key client for Azurite,
  - create/delete container and blobs,
  - upload/download helpers,
  - cleanup helpers.
- [x] Add an infrastructure smoke test (or adapt a temporary test) proving upload/download/list/container creation works against Azurite.
- [x] Update `.github/workflows/ci.yml` integration job and `.github/workflows/publish.yml` integration job to start/wait/stop Azurite instead of fake-gcs-server; remove GCS peer matrix/version install steps; update Node matrices to 22/24/26.
- [x] Verify Azurite starts locally via `docker compose up -d` and wait loop succeeds.

**Gate:** local + CI-style Azurite startup works; a test can create container, upload/download a blob via test setup. No Azure implementation yet.

---

### Phase 3 — Rename core config/errors/types and remove GCS concepts

- [x] Rename `TarGcsError` -> `TarAzureError`; update messages/naming.
- [x] Rename `TarGcsConfig` -> `TarAzureConfig`; replace `bucket` with `container`; remove `padPrefix`; default `workPrefix: "__azure_tar__/"` (0.2.0; 0.1.0 initially shipped `tmp/azure-tar/`); rename concurrency phase `compose` -> `copies` (update validation + types).
- [x] Decide optional `blockSize` config value (exposed, default 256 MiB, max 4,000 MiB) and validate as positive integer; document internal default.
- [x] Update `src/tar.js`, `src/concurrency.js`, `src/config.js`, `src/errors.js`, `src/index.js`, JSDoc typedefs, and `dist` source references to Azure naming; remove GCS-specific files/imports.
- [x] Rewrite `test/tar-unit.test.js` validation/config tests and `test/concurrency-unit.test.js` for Azure names; keep tar encoding/LongLink/large-file-size tests.
- [x] Delete `src/pad.js` and remove its imports; preserve no references to GCS/padPrefix.

**Gate:** `npm run typecheck`, `npm run test:unit` (core tests) pass with no GCS strings in `src/`; config validation tests cover all invalid inputs.

---

### Phase 4 — Azure client adapter, metadata resolution, source auth spike

- [x] Replace `src/gcs.js` with `src/azure.js` (or rewrite it) wrapping `ContainerClient`/`BlobClient`/`BlockBlobClient`.
- [x] Implement `resolveFiles` and `resolveFilesPaged` with `getProperties()`, bounded metadata concurrency, `size`/`mtime` spec semantics, ETag/version info.
- [x] Implement source URL/auth strategy helper and test against Azurite:
  - same-container SharedKey/SAS flow; verify `stageBlockFromURL` works in Azurite,
  - test Entra/TokenCredential path or explicitly document/implement source SAS callback for later,
  - ensure no secrets in errors/logs.
- [x] Create `FakeContainer` / `FakeBlob` unit test doubles supporting `getBlockBlobClient`, `getBlobClient`, `getProperties`, `stageBlock`, `stageBlockFromURL`, `commitBlockList`, `deleteIfExists`.
- [x] Add unit tests for metadata resolution, paging, concurrency, validation errors, missing blob properties, and result metadata extraction helper.

**Gate:** unit tests pass with fake Azure client; metadata integration test passes against Azurite. Auth/source URL behavior is documented and proven in emulator.

**Auth spike findings:** `ContainerClient.credential` is public. Shared-key clients generate a short-lived read SAS via `BlobClient.generateSasUrl` (1 hour default); `stageBlockFromURL` + `commitBlockList` with that URL is proven against Azurite. TokenCredential clients acquire a storage token with `StorageOAuthScopes` and pass it as Bearer `sourceAuthorization` (unit-tested; Azurite has no Entra auth). Public/anonymous clients use the blob URL unchanged. SDK errors observed in the spike do not include the source SAS in their message or request URL, and this module never logs tokens/URLs. No callback option is needed for same-container auth in 0.1.0; cross-account source URL/auth remains a future extension.

---

### Phase 5 — Block planner and local block staging

- [x] Implement plan segment model (`local` vs `copy`), tar header/LongLink/pad/end-block generation, local byte coalescing, fixed-width block ID allocation.
- [x] Implement `stageBlock` for local blocks and `commitBlockList` for the assembled ordered block list with transactional checksum option when `validation` enabled.
- [x] Implement empty archive path and 1024 byte end-block behavior.
- [x] Remove GCS `ensureBasePads`/pad objects logic; use local zeros/coalescing (or staged pad block reuse if chosen and tested).
- [x] Unit tests on fake container:
  - exact expected tar bytes for single file, two sizes, empty, long names (80/99/100/200), multibyte names, duplicate names/entries;
  - block IDs same length/base64; commit order preserved despite concurrent stage completion;
  - validation/MD5 options called appropriately.

**Gate:** fake-container tests reconstruct exact expected tar bytes for all small cases; `test:unit` green.

---

### Phase 6 — Server-side source range staging and integration parity

- [x] Implement `stageBlockFromURL` source copy blocks with range splitting at configured block size, source URL/auth, source ETag/version pinning where available.
- [x] Wire `processPage`/`createTar` end-to-end: metadata -> plan -> stage locals + copies bounded by `concurrency.uploads`/`copies` -> commit target -> get result metadata.
- [x] Rewrite `test/create-tar.test.js` for Azure and verify parity cases:
  - empty archive
  - single file
  - two files different sizes
  - metadata result (`etag`, `size`, `lastModified`, `key`)
  - many small files (e.g. 100 files)
  - 5 MB file
  - long/multibyte/very-long/duplicate names
  - cleanup after run
- [x] Ensure integration tests read back target and verify bytes (tar header checksum/content/end blocks) and optionally run `tar -tf` if available.
- [x] Add failure case tests: source copy failure, commit failure, cleanup behavior.

**Gate:** all GCS-parity integration cases pass against Azurite; source data is never downloaded by the client in production code path (assert via fake tests/API calls).

**Implementation note:** Source copies pin `versionId` in the source URL when Azure returns it; `@azure/storage-blob` 12.34 does not expose source `If-Match` conditions on `stageBlockFromURL`, so ETag is retained in metadata but not sent as a copy condition. `sourceContentMD5` is sent only when the copy block covers the whole blob. The `lowMemory` paged/segment path is implemented in Phase 7.

---

### Phase 7 — Block limits, large files, segments, and lowMemory

- [x] Enforce block count/size limits with clear internal constants and validation:
  - target max 50,000 committed blocks; max 100,000 uncommitted; block max 4,000 MiB current service version; safe default copy block size (e.g. 256 MiB).
- [x] Implement intermediate segment blob tree under `workPrefix` when block count exceeds target; final commit references segment ranges.
- [x] Implement `lowMemory` paged metadata + segment commit/stitch path; ensure normal and lowMemory produce identical tar bytes.
- [x] Implement cleanup of all segment blobs (known keys, best-effort; no list permission assumption) and document uncommitted block GC/partial target behavior.
- [x] Unit/planner tests with injectable small limits/fake blocks:
  - crossing 50,000 committed block boundary forces segment staging;
  - >50k segments/hierarchy;
  - source blob > copy block size splits ranges;
  - large entry size (`largeFileSupport` true/false) header encoding;
  - cleanup on failure/lowMemory.
- [x] Keep Azurite integration sizes under emulator limits (~2 GiB); large >8 GiB covered by unit/planner fakes.

**Gate:** forced-limit fake tests reconstruct exact tar bytes across segment boundaries; unit tests cover large files and cleanup; no unbounded block-list memory growth.

**Cleanup / uncommitted-block behavior:** All segment blob keys are tracked as they are created and deleted best-effort with `deleteIfExists` on success and failure (no blob-list permission needed). Uncommitted blocks from a failed stage/commit are left to Azure's eventual garbage collection; the target blob is untouched until `commitBlockList` succeeds. If commit fails and the target did not exist beforehand, the target is best-effort deleted; a pre-existing target is never deleted.

---

### Phase 8 — Concurrency, validation, errors, and edge-case hardening

- [x] Finalize `mapLimit` phase wiring: metadata, uploads (local stageBlock), copies (stageBlockFromURL), commit; verify max in-flight counts with fakes.
- [x] Implement `validation` details and document exactly which checksums Azure supports/returns; test failure on checksum mismatch where possible.
- [x] Ensure error taxonomy: `TarAzureError` for invalid config/size/too-large/internal; Azure SDK errors propagate unwrapped; staged/commit failures cleanup best effort; messages Azure-specific.
- [x] Verify overwrite behavior (existing target), existing target failure cleanup safety, lease/conditional headers if relevant, archive-tier source error passthrough.
- [x] Test edge cases: zero-byte source, duplicate blob names in `files`, source names with Unicode, trailing slash names if valid, missing target container, invalid config combinations.
- [x] Review no leftover GCS names (`Gcs`, `bucket`, `padPrefix`, `compose`, `fake-gcs`, `gcs-tar`) in source/tests/README metadata (historical note in CHANGELOG allowed only if intentionally stated).

**Gate:** all unit + integration tests green; code review checklist for error/cleanup/concurrency behavior complete.

**Phase 8 notes:**
- Concurrency is bounded per phase (`metadata`, `uploads`, `copies`); local and copy staging share a first-failure flag so neither phase dispatches new blocks after the first staging failure, while in-flight requests settle before rejection.
- `validation: true` sends `transactionalContentMD5` for local staged blocks and `sourceContentMD5` for full-blob source copies when Azure exposes `contentMD5`. Partial source ranges cannot use the blob-level MD5. Azure supports CRC64 options (`transactionalContentCrc64`/`sourceContentCrc64`) but the library does not calculate CRC64. `Get Blob Properties` only returns `contentMD5` when the blob was stored with one; checksum enforcement for mismatches was verified against Azurite.
- `TarAzureError` covers config/size/too-large/internal/auth-token errors; Azure SDK `RestError`s propagate by identity after best-effort cleanup. Lease/conditional headers are not exposed in 0.1.0; overwrite/lease failures surface as SDK errors.
- Source and test directories contain no GCS/pad/compose terminology; README/sandbox rewrite remains in Phase 9.

---

### Phase 9 — TypeScript declarations, README, CHANGELOG, sandbox polish

- [x] Build `dist/` with updated JSDoc; verify `dist/index.d.ts`, `dist/config.d.ts`, `dist/azure.d.ts`, `dist/errors.d.ts`, `dist/tar.d.ts`, `dist/concurrency.d.ts`.
- [x] Rewrite `test/types/smoke.ts` for `azure-tar` + `@azure/storage-blob` (`ContainerClient`) + `TarResult`, `TarAzureConfig`, `TarConcurrency`, `TarAzureError`, `ErrCode`.
- [x] Full README rewrite per section 4.7: install, quick start, diagram, API options, file specs/validation, low-memory, concurrency, large files, errors, Azure operational limits/permissions/cleanup, TypeScript, development/Azurite, sandbox env.
- [x] Write `CHANGELOG.md` `0.1.0` entry summarizing all implemented Azure features, limits, and changes from GCS baseline.
- [x] Update `sandbox/package.json` and `sandbox/test.js` for Azure SDK/connection string/DefaultAzureCredential and Azure output/delete instructions.
- [x] Verify `npm pack --dry-run` contents only include intended package files.
- [x] Review `plan.md` checked items/status.

**Gate:** `npm run build`, `npm run test:types`, `npm pack --dry-run` pass; README and sandbox contain no stale GCS instructions; types smoke test compiles against packed declarations.

---

### Phase 10 — CI/publish verification, final release hardening, and tag

- [x] Update `.github/workflows/ci.yml`:
  - unit matrix Node 22/24/26
  - typecheck
  - build + types + committed `dist` diff check
  - integration with pinned Azurite, wait/cleanup
  - no GCS peer matrix
- [x] Update `.github/workflows/publish.yml`:
  - remove GCS peer jobs/matrix
  - integration with Azurite
  - verify tag matches `azure-tar` version, npm stage publish summary/URL updated
  - prerelease `next` dist-tag still works
- [x] Run full local verification equivalent:
  - `npm run typecheck`
  - `npm run test:unit`
  - `npm run test:integration` with Azurite
  - `npm run build`
  - `npm run test:types`
  - `git diff --exit-code -- dist/` (verified build output stable; CI check passes once updated `dist/` is committed)
- [x] Confirm docker-compose local flow and sandbox smoke test work.
- [x] Review `git status`, README, CHANGELOG, package/lock versions, and workflows.
- [ ] Tag/release `v0.1.0` after review (separate release action).

**Gate:** all CI-equivalent checks green locally; workflow YAML parses; no untracked/unintended GCS artifacts; release checklist complete.

**Phase 10 hardening note:** Sandbox smoke testing surfaced that `instanceof StorageSharedKeyCredential` fails when a consumer resolves a duplicate copy of `@azure/storage-blob` (as with `file:` links), causing source SAS generation to be skipped. Shared-key detection now also checks the credential shape (`accountName` + `computeHMACSHA256`) so SAS URLs are generated across SDK copies; covered by a unit test and verified via the sandbox smoke test. The redundant `src/archive.js` layer was folded directly into the public orchestration in `src/index.js`. README/sandbox now document and template the Azure lifecycle-management policy required for crash-safe cleanup of orphaned segment blobs (runtime `finally` cleanup is best-effort only).

**Post-release hardening implemented from report:** target blobs are never deleted on commit failure; segment cleanup was removed from runtime entirely — Azure lifecycle-management policies on `workPrefix` are the sole cleanup mechanism, so the library performs no deletion; archive size is checked before block expansion; run tokens use `crypto.randomUUID()`; source auth tokens/SAS URLs are cached, shared and refreshed near expiry (`sourceSasTtlMs` added); optional `AbortSignal` cancellation (`signal`) is threaded through metadata, staging, copy, commit and metadata result calls; config validates container shape, booleans, non-empty `workPrefix`, `sourceSasTtlMs`, and signal; internal orchestration now lives in `pipeline.js` + `staging.js` + `segments.js`, keeping `index.js` public declarations clean.

---

## 7. Test and acceptance matrix (summary)

| Area | Unit/fake | Azurite integration |
|---|---|---|
| Config/error validation | all invalid `container`/`targetKey`/`files`/`workPrefix`/`concurrency`/`blockSize` cases | config smoke |
| Tar encoding | header checksum, LongLink 80/99/100/200, multibyte, base-256, >8 GiB, empty | long/multibyte cases |
| Metadata | `getProperties` mocking, specs with/without size/mtime, paged lowMemory, concurrency cap | container/blob metadata |
| Local staging | ordered local blocks, coalescing, pad zeros, MD5/validation, fixed block IDs | header/pad commit bytes |
| Source copy | URL/auth helper, range splitting, ordering, source pinning, 0-byte | single, multi, 5MB, 100 small files |
| Block limits | >50k committed blocks -> segments, hierarchy, cleanup | small-sized behavior |
| Concurrency/errors | max in-flight metadata/uploads/copies, failure stop+settle, AggregateError where applicable | API errors passthrough |
| Cleanup | force/deleteIfExists known keys, no list requirement, failure cleanup safety | temp segment cleanup |
| Types/build | generated `.d.ts` smoke import/compile, package pack check | n/a |

**Definition of Done for 0.1.0:**
- No source/runtime references to GCS/Google Cloud.
- All checks in Phase 10 pass.
- README accurately documents Azure limits, permissions, cleanup, and source-auth constraints.
- Tar output is byte-correct under standard tar readers and matches `gcs-tar` behavior for headers/LongLink/large files.
- Source blob bytes are never downloaded by `azure-tar`; only server-side block copy APIs are used.
- Emulator tests run deterministically and clean up their blobs/containers.

## 8. Open risks / items to resolve in early phases

1. **Azurite `stageBlockFromURL` behavior/auth** — confirm exact source URL/auth needed for same-container copy in Azurite; fall back to a test-only wrapper or documented limitation, while keeping real Azure support correct.
2. **`@azure/storage-blob` source authorization API** — confirm option names for SAS URL vs Entra bearer (`sourceAuthorization`/`x-ms-copy-source-authorization`) during Phase 4 spike; document exact supported auth modes for 0.1.0.
3. **Block size / API version** — confirm modern `x-ms-version` behavior in SDK/Azurite (4,000 MiB vs older 100 MiB URL-copy limit); choose safe default and document service-version requirements.
4. **Segment strategy threshold** — validate overhead of segment blobs and choose default local/copy block sizes so typical archives stay under 50k blocks; test forced-limit path thoroughly.
5. **Checksum/validation semantics** — confirm which Azure properties are always present (Content-MD5 is optional; CRC64 availability depends on service version) and document `validation: true` exact behavior.
6. **Package/repository URL** — update npm repository/bugs fields once the new GitHub repository is created; verify `azure-tar` name at publish time.
