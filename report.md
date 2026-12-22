# azure-tar code review: refactoring and hardening proposals

Status: analysis only — no source changes in this pass.

Scope: current `azure-tar@0.1.0` state after folding `src/archive.js` into
`src/index.js`. The review focuses on correctness under failure, Azure-specific
edge cases, public API/type hygiene, maintainability, verbosity, and test gaps.

---

## 1. Highest-priority hardening findings

### 1.1 Do not delete the target on an ambiguous commit failure

Current flow in `src/index.js`:

1. `targetExisted = targetBlob.exists()`
2. `commitBlocks(...)`
3. If `commitBlocks` throws and the target did not exist before, call
   `deleteBlobIfExists(target)`.

Risks:

- **Ambiguous network failure:** `commitBlockList` may have succeeded
  server-side while the response was lost/timeout. The catch block then deletes
  a valid, committed archive.
- **TOCTOU race:** between `exists()` and the delete, another writer can create
  the target; the cleanup deletes the other writer's blob.
- Concurrent `createTar` calls targeting the same blob have last-writer-wins
  behavior with no precondition/lease protection.

Recommendation:

- Default to **never deleting the target** on commit failure. Azure
  `Put Block List` is atomic; if it fails before commit, the old target is
  unchanged and a new target was not created.
- Or only clean up when the caller opts into it, using conditional commit
  headers (`ifNoneMatch: '*'` for create-new semantics) or an explicit lease.
- Consider exposing overwrite/conditional semantics later (`overwrite` or
  `conditions` option) rather than inferring safety from `exists()`.

### 1.2 Bound cleanup concurrency and clean segment levels progressively

`cleanupSegments()` launches one `deleteBlobIfExists` per tracked segment with
`Promise.allSettled(keys.map(...))`. For a large hierarchy (tens of thousands of
segments), this creates an unbounded burst of delete requests and can hit Azure
throttling, slowing or breaking cleanup exactly when it is most needed.

Recommendation:

- Clean up with bounded concurrency (`mapLimit` with a small dedicated cleanup
  limit, or reuse `concurrency.uploads`).
- Track all created keys in one place (currently `segmentKeys` + `leafSegments`
  + parent refs duplicate state).
- Consider deleting lower-level segment blobs as soon as their parent segment
  has been committed and copied server-side. Only the top-level segments are
  needed for the final target commit. This reduces temporary storage and makes
  cleanup proportional to live data.
- Keep the lifecycle policy as the required crash-safety net; runtime cleanup
  remains best-effort.

### 1.3 Guard against pathological sizes before allocating plans

`buildBlockPlan()` loops `for (offset = 0; offset < file.size; offset += blockSize)`
and appends a block object per range. A caller can pass a huge `size` in a file
spec (validated only as non-negative safe integer), causing millions of block
objects and a very long loop before any Azure limit error. Similar unbounded
materialization exists in:

- `buildBlockPlan(page, ...)` for a single large file/page in `lowMemory` mode;
- `buildStitchPlan(currentSegments)` building the full next-level plan;
- `leafSegments`/`segmentKeys` arrays for very large segment counts.

Recommendation:

- Early-check the projected archive size/block count against Azure's maximum
  (50,000 committed blocks × 4,000 MiB block size ≈ 190.7 TiB, plus tar
  overhead) and throw `TarAzureError` with `FILE_TOO_LARGE` before planning.
- Add a conservative maximum source entry size check in config/planner.
- **Decision:** do not convert planner/page output into a streaming descriptor
  generator. Source data is never streamed/downloaded by the client; planner
  pages remain bounded arrays and the size/block-count guards above prevent
  pathological expansion. The stitch hierarchy only yields copy descriptors
  incrementally as an internal segment-tree implementation detail.

### 1.4 Source auth token/SAS lifetime and caching

`getSourceCopyAccess()` results are cached for the entire run keyed by
`blobName + versionId`:

- For TokenCredential clients, each unique source blob triggers its own
  `getToken(StorageOAuthScopes)` call, and the returned bearer token is cached
  inside the access object. Long runs can outlive the token, and many files
  cause repeated token acquisition calls.
- Shared-key source SAS URLs default to 1 hour expiry with no public way to
  tune it; very large archives/runs can exceed that while still copying.
- Source SAS URLs/tokens are retained in `sourceAccessCache` for the run (fine
  in memory, but worth minimizing).

Recommendation:

- Cache **tokens separately from blobs** with expiry metadata; refresh before
  expiry instead of caching a fixed bearer token per blob.
- For shared-key clients, consider generating one container-scoped read SAS for
  the run (with version scoping per blob URL) or at least make SAS expiry
  configurable/longer and document it.
- Make cache entries invalidatable on auth errors and avoid storing secrets in
  any surfaced error context.
- Add tests for token expiry/refresh, duplicate SDK copies (already added shape
  detection), and SAS container URLs.

### 1.5 Run token entropy

`defaultRunToken()` uses `Math.random()` plus timestamp. Segment keys and
cleanup rely on uniqueness of the run token; a collision could cause two runs
to share segment keys and one run's cleanup could delete another run's blobs.

Recommendation:

- Use `crypto.randomUUID()` or `crypto.randomBytes(16).toString('hex')`.
- Keep the token short enough for readable blob names if desired, but
  cryptographically unpredictable.

### 1.6 Cancellation, retries, and lifecycle ownership

- No `AbortSignal` option; long metadata/staging/copy/commit operations cannot
  be cancelled gracefully. Adding an optional `signal` to the public API would
  let callers abort, stop dispatching, and run cleanup.
- No explicit retry/backoff policy beyond SDK defaults; retries for
  `commitBlockList`/`stageBlock` interaction should be understood (commit in
  particular can be retried idempotently in Azure but the client-side target
  cleanup logic must not assume failure means no commit).
- No first-class cleanup-by-lifecycle helper/script; the README now documents
  the required policy, but a sample policy file / CLI script in the repo would
  reduce deployment mistakes.

---

## 2. Clean refactor proposal for the orchestration (formerly `archive.js`)

Current `src/index.js` is ~470 lines and holds all orchestration, staging,
segment-tree state, cleanup, runtime-option validation, and public types inside
one function with nested closures. It works and tests are green, but the
responsibility boundaries are hard to see and the public declaration file
leaks internal types (`RuntimeOptions`, `SegmentRef`, `PlannedBlock`,
`LocalBlock`, `CopyBlock`, `PlanOptions`, `SourceCopyAccess`).

### Proposed module boundaries

Keep the public facade small but put substantive engine pieces in explicit
modules:

1. **`src/config.js`** — user config validation only.
   - Keep `resolveConfig` pure.
   - Add optional boolean checks and prefix checks here.

2. **`src/planner.js`** — pure tar/block planning.
   - Extract block ordering/coalescing helpers.
   - Add type guards `isLocalBlock`, `isCopyBlock`.
   - Keep array-based planning per page; source data is never streamed.

3. **`src/staging.js`** (new) — staging one plan on one blob.
   - `stagePlanBlocks({ container, cfg, blocks, targetKey, sourceAccess })`.
   - Owns local/copy phase `mapLimit` wiring and shared failure guard.
   - Owns source access cache/provider (see §1.4).

4. **`src/segments.js`** (new) — segment state and hierarchy.
   - `SegmentWriter` / `SegmentTree` class with injected:
     - `stage(blocks, targetKey)`,
     - `commit(targetKey, blocks)`,
     - `makeSegmentKey(level, index)`,
     - `deleteSegment(key)`.
   - Methods: `append(blocks)`, `flushPending()`, `finalizeTarget()`,
     `snapshotKeys()`, `cleanup()`.
   - Holds `pendingBlocks`, `leafSegments`, level counters, and cleanup list.
   - Makes hierarchy rules independently testable without a fake container.

5. **`src/pipeline.js`** (or keep `archive.js` as internal engine) —
   orchestration:
   - Resolve metadata (normal vs paged low-memory).
   - Feed planner output into `SegmentWriter`.
   - Commit target and read result metadata.
   - Run bounded cleanup in `finally`.
   - Takes an internal runtime config; export a testable
     `runPipeline(cfg, runtime)` from an internal module that is not the
     package root entry.

6. **`src/index.js`** — public API only:
   - `createTar(opts)` calls `resolveConfig(opts)` and the pipeline.
   - Exports `TarAzureError`, `ErrCode`, and only intended public types.
   - Do not expose `RuntimeOptions` or internal planner types in
     `dist/index.d.ts`; tests should call the internal pipeline module or a
     small injected factory instead of adding a second public parameter to
     `createTar`.

This keeps the useful testability of the internal runtime limits without
polluting the public API, and reverses the current state where `createTar`
signature exposes an internal test hook in declarations.

### Smaller refactors inside the pipeline

- Remove nested closure state by making a small `ArchiveRun`/context object
  holding `cfg`, `container`, `runtime`, counters, caches.
- Replace repeated `block.kind === 'local'` / `else` branches with type guards.
- Extract `commitTarget(plan)` and `commitSegment(plan, level)` helpers; the
  try/catch target cleanup logic can then be fixed in one place.
- Derive `segmentKeys` from `leafSegments`/parent refs instead of maintaining
  parallel arrays; pass the set to bounded cleanup.
- Move runtime validation (`maxBlocksPerCommit`, `pageSize`, `maxLocalBlockSize`)
  into a `resolveRuntime()` helper with `RangeError`/internal error clarity.
- Freeze exported `ErrCode` (`Object.freeze`) for consistency with
  `DEFAULT_CONCURRENCY`.
- Use `crypto.randomUUID()` for run tokens.

---

## 3. Cleanup and crash-safety follow-ups

The README now documents the Azure lifecycle policy requirement, but code-side
hardening can still improve:

- Bound cleanup deletes and possibly delete intermediate levels eagerly.
- Do not infer target creation from a separate `exists()` call (see §1.1).
- Add an optional cleanup helper or deployment example:
  - `examples/azure-lifecycle-policy.json` with placeholder prefix;
  - a documented `az storage account management-policy` example is currently
    only a README Markdown block. A repo file avoids copy/paste drift.
- **Decision:** no opt-in stale-work sweeper. Azure lifecycle-management
  policies are the correct crash-safe cleanup mechanism; a list-based sweeper
  would require extra list permissions, add race risk, and is not planned.
- Add cleanup metrics/result info? The public result shape is fixed; an
  optional debug callback or internal instrumentation could report deleted
  segments without changing `TarResult`.
- Test `cleanupSegments` with many keys to assert bounded concurrency.
- Add test for `getResultMeta()` failure after successful commit: target must
  remain and segment cleanup must still run.

---

## 4. Azure/API edge-case and validation improvements

- **Optional boolean validation:** `lowMemory`, `validation`,
  `largeFileSupport` are accepted without type checks; strings/numbers are
  truthy. Validate as booleans when provided, or explicitly coerce/document.
- **`workPrefix` validation:** empty string currently normalizes to `/`.
  Require non-empty and document that it must be dedicated to azure-tar because
  lifecycle rules match the prefix and delete blobs.
- **`container` validation:** currently accepts any non-array object (tests
  use `{}`), but rejects primitives. Consider duck-typing required methods
  (`getBlobClient`, `getBlockBlobClient`, `credential`) and updating test
  stubs accordingly; otherwise a plain object fails later with a raw
  `TypeError`.
- **Name/overlap checks:** document or validate the case where `targetKey` is
  also in `files`, and consider rejecting or warning; source blob could be
  overwritten at commit.
- **Size metadata sanitization:** `getBlobInfo` accepts any numeric
  `contentLength`; validate finite non-negative safe integers and normalize
  invalid/missing values deliberately. `lastModified` should also guard
  invalid dates.
- **Result fallback semantics:** `getResultMeta` returns `size: 0`, `etag: ''`,
  `lastModified: new Date()` when Azure omits properties. Consider throwing or
  attaching a warning/detail rather than silently presenting misleading
  metadata; at minimum document the fallback.
- **SAS/container URL behavior:** verify with an actual `ContainerClient`
  constructed from a SAS URL that `getBlobClient(...).url` preserves the SAS
  query for the public/anonymous source path. Add an integration test.
- **Version pinning:** integration tests currently use Azurite without blob
  versioning. Add a unit/provider test with a real `BlobClient` that verifies
  `withVersion(versionId)` + `generateSasUrl` produces a correctly pinned
  source URL (or explains platform limitations).
- **Archive tier and lease/immutability failures:** fake test covers error
  passthrough; document that real Azure lease/immutability errors surface as
  SDK errors and add a real-Azure-only or mock-error test for no cleanup
  regression.
- **Cancellation:** add optional `signal` and thread it through metadata,
  staging, source copies, commit, and cleanup. Ensure abort still cleans known
  segments best-effort and preserves target safety.

---

## 5. Validation/checksum and limits observations

- Local validation sends `transactionalContentMD5`; source validation sends
  `sourceContentMD5` only for full-blob copies. This is documented correctly.
- Azure CRC64 (`transactionalContentCrc64` / `sourceContentCrc64`) is not
  computed. **Decision:** CRC64 support is deferred to a later release; keep
  MD5-only behavior documented.
- `MAX_UNCOMMITTED_BLOCKS` is only used in runtime validation arithmetic; the
  planner/segment writer never stages more than `maxBlocks` per blob, so the
  100,000 uncommitted limit is implicitly respected. Document this invariant
  in code comments/tests so future changes don't stage concurrently without
  commit.
- `blockSize` allows values as low as 1 byte via public config. That can
  explode block counts/request counts; consider a practical minimum or a
  warning/documentation. Default 256 MiB is safe.
- `MAX_LOCAL_BLOCK_SIZE` is 4 MiB; planner should also validate
  `maxLocalBlockSize <= MAX_BLOCK_SIZE` when called directly (runtime validates
  it, direct planner does not).
- Source `versionId`/ETag: version ID is pinned in URL when Azure returns it;
  SDK 12.34 exposes no source `If-Match` condition for `stageBlockFromURL`.
  Keep this documented; consider rechecking newer SDK versions later.

---

## 6. Test and CI improvements

### Add tests

- bounded cleanup concurrency with many segment keys;
- target safety on ambiguous commit failure/race (fake commit hook throws after
  staging while a target exists/created concurrently);
- cleanup when `getResultMeta` fails;
- token expiry/refresh and one-token-per-run behavior;
- SAS/container URL preservation;
- version pinning with real `BlobClient`/SAS URL;
- cancellation/abort behavior;
- invalid boolean/workPrefix/container shapes;
- huge file/entry early rejection and memory-bounded planner;
- integration `lowMemory` with multiple pages/segments (currently mostly unit
  test via injectable runtime limit);
- `npm test` behavior (decide whether it should run unit only or document that
  it needs Azurite).

### Test helper cleanup

Deduplication of `expectedArchive`, `FIXED_MTIME`, `asContainer`, seeding
helpers, and tar size reading is implemented in `test/helpers.js`.
Consider splitting giant integration test cases into smaller describe blocks
by feature (names/Unicode, cleanup, failure, low-memory) for easier failure
triage (not yet done).

### CI/package

- Consider adding sandbox smoke to a workflow job or release checklist.
- Consider adding `npm pack --dry-run` to the build job (publish workflow has
  it, CI build job does not).
- Resolve the dev-only moderate `fast-xml-parser` advisory (`npm audit` shows
  0 production vulnerabilities, 1 moderate in the dev/transitive tree) or at
  least track it.
- Consider `types` test against the packed tarball in CI, not only source
  self-reference (currently verified as a local one-off in Phase 9).

---

## 7. Verbosity and simplification opportunities

- `src/index.js` has nested closures and repeated state transitions; moving
  segment state to a small class and staging helper reduces both nesting and
  accidental coupling. This is the main code-size simplification.
- Shared type/helper duplication in tests (see §6) can remove several dozen
  repeated lines.
- Keep JSDoc for generated declarations, but avoid putting internal typedefs at
  the root module top level where TypeScript publishes them in `dist/index.d.ts`.
  Use module-local/internal type modules and reference types via imports from
  those modules.
- README is long but information-dense; avoid duplicating the same limits in
  both “Operational limits” and the API section. Keep one canonical limits
  table and cross-reference it.
- `src/config.js` has several repeated inline validation blocks; small helpers
  (`assertBooleanOption`, `assertPositiveInteger`) would shrink it and make
  error fields consistent.
- `plan.md` is a working document (~570 lines) and carries a lot of historical
  phase detail; consider archiving it or moving release-facing content to
  maintainer docs before publishing.

---

## 8. Suggested priority order

| Priority | Item | Why |
|----------|------|-----|
| P0 | Stop deleting target on ambiguous commit failure; guard concurrent target writes | Avoid data loss/race |
| P0 | Reject impossible archive sizes/block counts before planning | Prevent memory/CPU exhaustion |
| P0 | Bound cleanup concurrency; fix run-token entropy | Operational stability |
| P1 | Split index orchestration into staging/segment/pipeline modules; remove public internal types/runtime param | Maintainability and stable public API |
| P1 | Token/SAS refresh and caching strategy; optional SAS expiry config | Large/long-lived runs |
| P1 | Incremental segment-hierarchy stitching plus eager lower-level segment cleanup (page planning stays array-based) | Temporary-storage costs |
| P1 | Add cancellation/AbortSignal and config validation gaps | Robust API behavior |
| P2 | Lifecycle policy example file/script, test helper dedupe, CI pack/type checks, audit advisory | Release and DX polish |

### Bottom line

The core block-staging design and error/cleanup tests are solid, but the two
largest hardening opportunities are **target-commit failure safety** and
**memory/request bounding for pathological or very large inputs/cleanup**.
After those, the highest-value refactor is to keep `src/index.js` as the public
facade and extract the segment/staging state machine into small, independently
testable modules, while removing internal test-only concepts from the public
type surface.
