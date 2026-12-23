# Pre-release verification checklist

Release gate for promoting `azure-tar` to `1.0.0`.

Current package version: `1.0.0`.

> **Status:** `0.2.0` was validated against a real Azure Storage account and
> promoted to `1.0.0`. Complete the verification record and any unchecked items
> with recorded evidence (date, account/region, Node/SDK version, result) before
> tagging the release.

## Verification record

| Field | Value |
|---|---|
| Date verified | |
| Verified by | |
| Azure subscription / storage account (non-production) | |
| Region / redundancy | |
| `@azure/storage-blob` version | |
| Node.js version(s) | |
| Container(s) / `workPrefix` used | |
| Notes / blockers | |

---

## 1. Real Azure Storage service and API version

Azurite runs with `--skipApiVersionCheck`; this must be validated on a real
storage account.

- [ ] Create a fresh general-purpose v2 storage account and a container (or use
      an approved non-production test account).
- [ ] Run `createTar` against that account with `@azure/storage-blob@12.34.0`.
- [ ] Confirm `stageBlock`, `stageBlockFromURL`, `commitBlockList`, and
      `getProperties` succeed with the SDK's default service version.
- [ ] Record the `x-ms-version` / SDK version behavior if any account setting
      rejects the default.
- [ ] Confirm the target appears only after commit and has expected
      `size`/`etag`/`lastModified`.

## 2. Authentication paths

### 2a. Shared key / connection string

- [ ] Run `createTar` using `BlobServiceClient.fromConnectionString(...)` (or a
      `ContainerClient` created with `StorageSharedKeyCredential`).
- [ ] Confirm source SAS generation and `stageBlockFromURL` copy succeed.
- [ ] Confirm the source SAS is read-only and expires as configured by
      `sourceSasTtlMs`.
- [ ] Run a long-enough test to hit or unit-verify SAS refresh near expiry
      (or record why a shortened TTL test was used).

### 2b. Microsoft Entra ID / TokenCredential

- [ ] Run `createTar` with `DefaultAzureCredential` (or managed identity /
      service principal) against the real account.
- [ ] Confirm `getToken(StorageOAuthScopes)` and Bearer
      `sourceAuthorization` succeed for `stageBlockFromURL`.
- [ ] Confirm one cached token is shared across multiple source blobs and
      refreshes near expiry.
- [ ] Confirm no tokens or source SAS query strings are logged in output or
      surfaced in error messages.

### 2c. Public / anonymous / SAS URL behavior

- [ ] Verify behavior with a public blob or pre-authorized/SAS container URL,
      if supported in your target environment.
- [ ] Record if SAS-in-container-URL requires any special handling.

## 3. Real archive acceptance tests

- [ ] Archive an empty `files: []` input and confirm output is exactly 1024
      zero bytes.
- [ ] Archive a small set of real blobs (different sizes, including a zero-byte
      blob) and confirm tar bytes match an independently built expected archive.
- [ ] Archive a file **larger than `blockSize`** (for example 600 MB–1 GB with
      `blockSize: 268435456`) to exercise multi-range `stageBlockFromURL`.
- [ ] Archive a long name (≥100 UTF-8 bytes), a multibyte Unicode name, and a
      trailing-slash blob name where valid.
- [ ] Archive duplicate blob names with distinct mtimes and confirm headers
      differ as expected.
- [ ] Overwrite an existing target blob and confirm the commit replaces it.
- [ ] Download the target and validate with tar tooling:

```bash
tar -tf downloaded.tar
# optionally extract and compare checksums/content against sources
```

- [ ] Verify end-of-archive marker is exactly 1024 zero bytes.
- [ ] Verify source data was never downloaded by the client in the production
      path (use logging/network inspection or the existing fake-container tests
      plus Azure metrics/request logs).

## 4. Large scale, low-memory, and segment hierarchy

- [ ] Run a `lowMemory: true` archive with more than 500 files (multiple
      metadata pages) and confirm all page segments are stitched into an
      identical tar output.
- [ ] Confirm multi-segment low-memory output matches normal-mode output
      byte-for-byte.
- [ ] Exercise segment staging beyond one level using the existing fake/runtime
      injected-limit unit tests and record the result (`azure-segments-unit`
      hierarchy test).
- [ ] If feasible on a real account, run an archive large enough to trigger
      segment staging naturally (>50,000 committed blocks) or document why it
      was verified only with injected limits/fakes.
- [ ] Confirm multiple level segment blobs copy correctly via
      `stageBlockFromURL` and the final target block list fits within limits.

## 5. Source versioning / pinning

- [ ] Enable blob versioning on the test storage account.
- [ ] Upload a source blob, record its `versionId`, create an archive, and
      verify the source URL/version behavior.
- [ ] Modify the source blob after metadata resolution (if a race test is
      possible) and confirm version pinning uses the recorded `versionId` where
      Azure returns one.
- [ ] With versioning disabled, record that no version pinning is available and
      the existing source-immutability caveat applies.
- [ ] Confirm ETag is retained in metadata but not sent as a source condition
      (SDK 12.34 exposes no source `If-Match` on `stageBlockFromURL`).

## 6. Checksum / validation behavior

- [ ] Run an archive with `validation: true` (default) on real Azure and confirm
      local `transactionalContentMD5` succeeds.
- [ ] Confirm `sourceContentMD5` is sent only for full-blob copies when
      `contentMD5` is available; verify behavior when Azure omits it.
- [ ] Verify a deliberately mismatched checksum fails (unit/Azurite coverage
      exists; confirm real-service error shape).
- [ ] Record that CRC64 is not calculated and remains deferred.
- [ ] Run with `validation: false` and confirm checksum options are omitted.

## 7. Lifecycle policy / cleanup ownership

Runtime deletion is intentionally absent; lifecycle management is the only
segment cleanup mechanism.

- [ ] Apply `examples/azure-lifecycle-policy.json` (updating `prefixMatch` to
      the real container and `workPrefix`, e.g. `my-container/__azure_tar__/`)
      using `az storage account management-policy create`.
- [ ] Confirm an existing management policy was merged rather than replaced
      unexpectedly.
- [ ] Run an archive that creates segment blobs and confirm they appear under
      `workPrefix`.
- [ ] Confirm the library rejects `targetKey` values inside `workPrefix` or the
      reserved `__azure_tar__` root, and performs **no** delete/list requests
      during success or failure (check activity logs or fake `deleteCalls` tests).
- [ ] Confirm the lifecycle rule expires segment blobs after the configured
      retention window (or document Azure's policy evaluation delay if tested
      with a short rule).
- [ ] Confirm the target blob is not matched by the work-prefix rule and is
      never deleted by the library on failure.
- [ ] Confirm uncommitted blocks from a failed stage/commit are handled by
      Azure's eventual garbage collection and do not leave visible blob content.

## 8. Permissions and RBAC

Run with the minimum production identity/permissions.

- [ ] Runtime identity has read on source blobs and write/create on destination
      container (e.g. appropriate `Storage Blob Data Contributor` scope).
- [ ] Verify the runtime succeeds with **no** blob-list permission and **no**
      blob-delete permission for segment cleanup.
- [ ] Verify SharedKey/SAS source authorization only grants read.
- [ ] Verify Entra identity has read on sources and write on destination.
- [ ] Confirm lifecycle policy management is performed by a separate
      management-plane identity/role and documented separately from runtime
      RBAC.

## 9. Error and operational edge cases

- [ ] Missing source blob: error propagates unwrapped; target is not created.
- [ ] Missing target container: Azure error propagates unwrapped (`404`).
- [ ] Archive-tier source blob: `stageBlockFromURL` fails with Azure's error
      until the blob is rehydrated; confirm no target is created and the error
      passes through.
- [ ] Lease/immutability/overwrite conflict: SDK error propagates unchanged.
- [ ] Already-aborted `AbortSignal`: no Azure requests are issued; error/reason
      propagates.
- [ ] Mid-run abort: in-flight work settles, no new staging is dispatched,
      target is not deleted, segment blobs are left to lifecycle policy.
- [ ] `getResultMeta` failure after commit: target remains intact; no runtime
      deletion occurs.
- [ ] Invalid config/specs: `TarAzureError` with `ErrCode.INVALID_CONFIG` before
      any requests.

## 10. CI, compatibility, and packaging

- [ ] CI workflow parses and runs on Node `22`, `24`, and `26` unit matrix.
- [ ] Integration workflow runs against pinned Azurite `3.38.0`, waits for the
      port, runs `npm run test:integration`, and always tears down.
- [ ] `npm ci` succeeds from clean checkout.
- [ ] `npm run typecheck` passes.
- [ ] `npm run test:unit` passes.
- [ ] `npm run test:integration` passes.
- [ ] `npm run build` passes.
- [ ] `npm run test:types` passes.
- [ ] `npm pack --dry-run` includes only intended files (`dist/`, README,
      LICENSE, package.json; verify `examples/` inclusion policy).
- [ ] Install the packed tarball into a temporary project and compile
      `test/types/smoke.ts` against the packed declarations.
- [ ] Re-check npm package name `azure-tar` availability.
- [x] Bump `package.json` version and `CHANGELOG.md` heading for `1.0.0`.
- [ ] Confirm repository/bugs URLs match the new repository.
- [ ] Confirm no untracked/unintended artifacts (`.tgz`, credentials, node_modules)
      remain before commit/tag.

## 11. Release mechanics

- [ ] Run the full local verification and commit updated `dist/` and docs.
- [ ] Verify `git diff --exit-code -- dist/` passes after committing generated
      files.
- [ ] Create/publish via the approved workflow/tag process only after the
      checklist above is complete.
- [ ] Verify staged npm publish UI/summary, 2FA approval, and package metadata
      post-publish.
- [ ] Tag the reviewed release version (`v1.0.0`) according to the release
      decision.

## Already covered locally (for reference)

- Unit suite: 104 tests.
- Integration suite: 26 tests against Azurite 3.38.0.
- `npm run typecheck`, `npm run build`, `npm run test:types` pass.
- Packed declarations/package contents checked.
- Lifecycle policy example: `examples/azure-lifecycle-policy.json`.
- Comparison reference: `comparison.html`.
