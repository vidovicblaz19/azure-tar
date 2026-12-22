import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AnonymousCredential,
  BlobSASPermissions,
  StorageOAuthScopes,
  StorageSharedKeyCredential,
} from '@azure/storage-blob';
import { FakeContainer } from './fake-azure.js';
import {
  deleteBlobIfExists,
  getResultMeta,
  getSourceCopyAccess,
  resolveFiles,
  resolveFilesPaged,
} from '../src/azure.js';
import { TarAzureError } from '../src/errors.js';

/**
 * @param {FakeContainer} container
 * @returns {any}
 */
function asContainer(container) {
  return container;
}

describe('resolveFiles', () => {
  it('fetches metadata for strings and specs missing size in input order', async () => {
    const container = new FakeContainer();
    const contentMD5 = Uint8Array.from([1, 2, 3, 4]);
    container.setBlob('a.txt', 'hello', {
      etag: '"e-a"',
      versionId: 'v-a',
      contentMD5,
      accessTier: 'Hot',
    });
    container.setBlob('b.txt', 'xy', {
      lastModified: new Date('2026-02-03T04:05:06Z'),
    });

    const specMtime = new Date('2025-01-01T00:00:00Z');
    const files = await resolveFiles(
      asContainer(container),
      [
        'a.txt',
        { name: 'b.txt' },
        { name: 'virtual.txt', size: 42, mtime: specMtime },
      ],
      2,
    );

    assert.deepEqual(files.map((file) => file.name), [
      'a.txt',
      'b.txt',
      'virtual.txt',
    ]);

    assert.equal(files[0].size, 5);
    assert.equal(files[0].updated.getTime(), container.updated.getTime());
    assert.equal(files[0].etag, '"e-a"');
    assert.equal(files[0].versionId, 'v-a');
    assert.deepEqual(files[0].contentMD5, contentMD5);
    assert.equal(files[0].accessTier, 'Hot');

    assert.equal(files[1].size, 2);
    assert.equal(files[1].updated.toISOString(), '2026-02-03T04:05:06.000Z');

    assert.equal(files[2].size, 42);
    assert.equal(files[2].updated.getTime(), specMtime.getTime());
    assert.equal('etag' in files[2], false);
    assert.deepEqual(container.metadataCalls, ['a.txt', 'b.txt']);
  });

  it('skips metadata fetches for specs that already provide size', async () => {
    const container = new FakeContainer();
    container.setBlob('present.txt', 'ignored');

    const [info] = await resolveFiles(asContainer(container), [
      { name: 'missing.txt', size: 7, mtime: new Date(0) },
    ]);

    assert.equal(info.name, 'missing.txt');
    assert.equal(info.size, 7);
    assert.equal(info.updated.getTime(), 0);
    assert.deepEqual(container.metadataCalls, []);
  });

  it('handles missing metadata properties with safe fallbacks', async () => {
    const container = new FakeContainer();
    container.setBlob('missing-props.txt', 'abc', {
      contentLength: undefined,
      lastModified: undefined,
      etag: undefined,
      versionId: undefined,
      contentMD5: undefined,
      accessTier: undefined,
    });
    const fallback = new Date('2020-01-02T03:04:05Z');

    const [withFallback] = await resolveFiles(asContainer(container), [
      { name: 'missing-props.txt', mtime: fallback },
    ]);

    assert.equal(withFallback.size, 0);
    assert.equal(withFallback.updated.getTime(), fallback.getTime());
    assert.equal('etag' in withFallback, false);
    assert.equal('versionId' in withFallback, false);
    assert.equal('contentMD5' in withFallback, false);
    assert.equal('accessTier' in withFallback, false);

    const [withoutFallback] = await resolveFiles(asContainer(container), [
      'missing-props.txt',
    ]);
    assert.equal(withoutFallback.size, 0);
    assert.ok(withoutFallback.updated instanceof Date);
  });

  it('bounds metadata concurrency and preserves input order', async () => {
    const container = new FakeContainer();
    const names = Array.from(
      { length: 40 },
      (_, i) => `concurrent-${String(i).padStart(2, '0')}.txt`,
    );
    for (const name of names) container.setBlob(name, 'x');

    const files = await resolveFiles(asContainer(container), names, 3);

    assert.deepEqual(files.map((file) => file.name), names);
    assert.ok(container.maxInFlight.metadata <= 3);
    assert.ok(container.maxInFlight.metadata > 1);
    assert.equal(container.metadataCalls.length, names.length);
  });

  it('propagates missing blob errors and rejects invalid concurrency', async () => {
    const container = new FakeContainer();

    await assert.rejects(
      resolveFiles(asContainer(container), ['missing.txt']),
      (err) => {
        const error = /** @type {any} */ (err);
        assert.match(error.message, /Blob not found: missing\.txt/);
        assert.equal(error.code, 'BlobNotFound');
        assert.equal(error.statusCode, 404);
        return true;
      },
    );

    container.setBlob('present.txt', 'x');
    await assert.rejects(
      resolveFiles(asContainer(container), ['present.txt'], 0),
      RangeError,
    );
  });
});

describe('resolveFilesPaged', () => {
  it('yields pages in order while bounding per-page concurrency', async () => {
    const container = new FakeContainer();
    const names = Array.from({ length: 7 }, (_, i) => `page-${i}.txt`);
    for (const name of names) container.setBlob(name, 'x');

    /** @type {string[][]} */
    const pages = [];
    for await (const page of resolveFilesPaged(
      asContainer(container),
      names,
      2,
      3,
    )) {
      pages.push(page.map((file) => file.name));
    }

    assert.deepEqual(pages, [
      ['page-0.txt', 'page-1.txt', 'page-2.txt'],
      ['page-3.txt', 'page-4.txt', 'page-5.txt'],
      ['page-6.txt'],
    ]);
    assert.equal(container.metadataCalls.length, names.length);
    assert.ok(container.maxInFlight.metadata <= 2);
    assert.ok(container.maxInFlight.metadata > 1);
  });

  it('yields nothing for empty entries', async () => {
    const container = new FakeContainer();
    /** @type {string[][]} */
    const pages = [];
    for await (const page of resolveFilesPaged(
      asContainer(container),
      [],
      2,
      3,
    )) {
      pages.push(page.map((file) => file.name));
    }
    assert.deepEqual(pages, []);
    assert.equal(container.metadataCalls.length, 0);
  });

  it('rejects a non-positive pageSize', async () => {
    const container = new FakeContainer();
    await assert.rejects(async () => {
      for await (const _page of resolveFilesPaged(
        asContainer(container),
        [],
        2,
        0,
      )) {
        // unreachable
      }
    }, RangeError);
  });
});

describe('getResultMeta', () => {
  it('returns result metadata for a committed tar blob', async () => {
    const container = new FakeContainer();
    const lastModified = new Date('2026-03-04T05:06:07Z');
    container.setBlob('target.tar', 'tar-bytes', {
      etag: '"target-etag"',
      versionId: 'target-version',
      lastModified,
    });

    const result = await getResultMeta(asContainer(container), 'target.tar');

    assert.deepEqual(result, {
      key: 'target.tar',
      size: 9,
      etag: '"target-etag"',
      lastModified,
      versionId: 'target-version',
    });
  });

  it('uses safe fallbacks when result properties are missing', async () => {
    const container = new FakeContainer();
    container.setBlob('empty.tar', '', {
      contentLength: undefined,
      etag: undefined,
      lastModified: undefined,
      versionId: undefined,
    });

    const result = await getResultMeta(asContainer(container), 'empty.tar');

    assert.equal(result.key, 'empty.tar');
    assert.equal(result.size, 0);
    assert.equal(result.etag, '');
    assert.ok(result.lastModified instanceof Date);
    assert.equal('versionId' in result, false);
  });
});

describe('getSourceCopyAccess', () => {
  it('generates a read SAS URL for shared-key clients', async () => {
    const container = new FakeContainer();
    container.credential = new StorageSharedKeyCredential(
      'devstoreaccount1',
      'dGVzdC1rZXk=',
    );
    container.setBlob('source/file.txt', 'payload');
    const expiresOn = new Date('2030-01-01T00:00:00Z');

    const access = await getSourceCopyAccess(
      asContainer(container),
      'source/file.txt',
      { expiresOn, versionId: 'v-1' },
    );

    assert.equal(access.sourceAuthorization, undefined);
    assert.match(access.sourceUrl, /versionid=v-1/);
    assert.match(access.sourceUrl, /sv=fake/);
    assert.match(access.sourceUrl, /sig=fake-sig/);

    assert.equal(container.sasCalls.length, 1);
    const call = container.sasCalls[0];
    assert.equal(call.name, 'source/file.txt');
    assert.equal(call.versionId, 'v-1');
    const options = /** @type {any} */ (call.options);
    assert.equal(options.expiresOn.getTime(), expiresOn.getTime());
    assert.ok(options.permissions instanceof BlobSASPermissions);
    assert.equal(options.permissions.toString(), 'r');
  });

  it('recognizes shared-key credentials structurally across SDK copies', async () => {
    const container = new FakeContainer();
    container.credential = /** @type {any} */ ({
      accountName: 'devstoreaccount1',
      computeHMACSHA256: () => 'signature',
    });
    container.setBlob('source.txt', 'payload');

    const access = await getSourceCopyAccess(
      asContainer(container),
      'source.txt',
    );

    assert.match(access.sourceUrl, /sig=fake-sig/);
    assert.equal(container.sasCalls.length, 1);
  });

  it('uses a one-hour default SAS expiry for shared-key clients', async () => {
    const container = new FakeContainer();
    container.credential = new StorageSharedKeyCredential(
      'devstoreaccount1',
      'dGVzdC1rZXk=',
    );
    container.setBlob('source.txt', 'payload');

    const before = Date.now();
    await getSourceCopyAccess(asContainer(container), 'source.txt');
    const after = Date.now();

    const options = /** @type {any} */ (container.sasCalls[0].options);
    const expiry = options.expiresOn.getTime();
    const hour = 60 * 60 * 1000;
    assert.ok(expiry >= before + hour - 1000);
    assert.ok(expiry <= after + hour + 1000);
  });

  it('uses bearer source authorization for TokenCredential clients', async () => {
    const container = new FakeContainer();
    /** @type {string | string[] | undefined} */
    let receivedScope;
    container.credential = {
      /** @param {string | string[]} scope */
      async getToken(scope) {
        receivedScope = scope;
        return {
          token: 'test-bearer-token',
          expiresOnTimestamp: Date.now() + 60_000,
        };
      },
    };
    container.setBlob('source.txt', 'payload');

    const access = await getSourceCopyAccess(
      asContainer(container),
      'source.txt',
    );

    assert.deepEqual(receivedScope, StorageOAuthScopes);
    assert.equal(
      access.sourceUrl,
      'https://fake.blob.core.windows.net/test-container/source.txt',
    );
    assert.deepEqual(access.sourceAuthorization, {
      scheme: 'Bearer',
      value: 'test-bearer-token',
    });
    assert.equal(container.sasCalls.length, 0);
  });

  it('rejects when the token credential returns no token', async () => {
    const container = new FakeContainer();
    container.credential = {
      async getToken() {
        return null;
      },
    };
    container.setBlob('source.txt', 'payload');

    await assert.rejects(
      getSourceCopyAccess(asContainer(container), 'source.txt'),
      (err) =>
        err instanceof TarAzureError &&
        /Failed to acquire an access token/.test(err.message),
    );
  });

  it('passes through token acquisition errors', async () => {
    const container = new FakeContainer();
    const failure = new Error('credential failure');
    container.credential = {
      async getToken() {
        throw failure;
      },
    };
    container.setBlob('source.txt', 'payload');

    await assert.rejects(
      getSourceCopyAccess(asContainer(container), 'source.txt'),
      (err) => err === failure,
    );
  });

  it('returns the plain blob URL for public / anonymous clients', async () => {
    const container = new FakeContainer();
    container.credential = new AnonymousCredential();
    container.setBlob('public.txt', 'payload');

    const access = await getSourceCopyAccess(
      asContainer(container),
      'public.txt',
    );

    assert.equal(
      access.sourceUrl,
      'https://fake.blob.core.windows.net/test-container/public.txt',
    );
    assert.equal(access.sourceAuthorization, undefined);
    assert.equal(container.sasCalls.length, 0);
  });
});

describe('deleteBlobIfExists', () => {
  it('deletes existing blobs and reports whether one existed', async () => {
    const container = new FakeContainer();
    container.setBlob('delete-me.txt', 'x');

    assert.equal(
      await deleteBlobIfExists(asContainer(container), 'delete-me.txt'),
      true,
    );
    assert.equal(container.blobs.has('delete-me.txt'), false);
    assert.equal(
      await deleteBlobIfExists(asContainer(container), 'delete-me.txt'),
      false,
    );
    assert.deepEqual(container.deleteCalls, ['delete-me.txt', 'delete-me.txt']);
  });
});
