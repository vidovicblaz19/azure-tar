import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StorageSharedKeyCredential } from '@azure/storage-blob';
import { createTar } from '../src/index.js';
import { TarAzureError, ErrCode } from '../src/errors.js';
import { FakeContainer } from './fake-azure.js';
import {
  FIXED_MTIME,
  asContainer,
  expectedArchive,
} from './helpers.js';

describe('createTar block staging', () => {
  it('commits an archive using local stages and source copies without downloading', async () => {
    const container = new FakeContainer();
    const content = Buffer.from('hello world\n');
    const mtime = new Date('2026-01-01T00:00:00Z');
    const contentMD5 = createHash('md5').update(content).digest();
    container.setBlob('source/hello.txt', content, {
      contentMD5,
      etag: '"source-etag"',
      versionId: 'v-source',
      lastModified: mtime,
    });

    const result = await createTar({
      container: asContainer(container),
      files: ['source/hello.txt'],
      targetKey: 'output.tar',
      validation: true,
    });

    assert.equal(result.key, 'output.tar');
    assert.equal(
      result.size,
      expectedArchive([{ name: 'source/hello.txt', content, mtime }]).length,
    );
    assert.equal(typeof result.etag, 'string');
    assert.ok(result.lastModified instanceof Date);

    assert.equal(container.downloadCalls.length, 0);
    assert.equal(container.commitCalls.length, 1);
    assert.equal(container.stageCalls.length, 2);
    assert.equal(container.copyCalls.length, 1);

    for (const call of container.stageCalls) {
      const options = /** @type {any} */ (call.options);
      assert.deepEqual(
        options.transactionalContentMD5,
        createHash('md5').update(call.data).digest(),
      );
    }

    const copy = container.copyCalls[0];
    assert.match(copy.sourceURL, /versionid=v-source/);
    assert.deepEqual(
      /** @type {any} */ (copy.options).sourceContentMD5,
      contentMD5,
    );

    const actual = container.blobs.get('output.tar');
    assert.ok(actual);
    assert.ok(
      actual.equals(
        expectedArchive([{ name: 'source/hello.txt', content, mtime }]),
      ),
    );
  });

  it('omits checksum options when validation is disabled', async () => {
    const container = new FakeContainer();
    const content = Buffer.from('hello');
    const contentMD5 = createHash('md5').update(content).digest();
    container.setBlob('source.txt', content, { contentMD5 });

    await createTar({
      container: asContainer(container),
      files: [{ name: 'source.txt', size: content.length, mtime: new Date(0) }],
      targetKey: 'output.tar',
      validation: false,
    });

    for (const call of container.stageCalls) {
      const options = /** @type {any} */ (call.options);
      assert.equal(options.transactionalContentMD5, undefined);
    }
    const copyOptions = /** @type {any} */ (
      container.copyCalls[0].options
    );
    assert.equal(copyOptions.sourceContentMD5, undefined);
  });

  it('passes sourceContentMD5 only for full-blob source copies', async () => {
    const container = new FakeContainer();
    const content = Buffer.from('0123456789');
    const contentMD5 = createHash('md5').update(content).digest();
    container.setBlob('split.txt', content, { contentMD5 });

    await createTar({
      container: asContainer(container),
      files: [{ name: 'split.txt', size: content.length, mtime: new Date(0) }],
      targetKey: 'split.tar',
      blockSize: 4,
      validation: true,
    });

    assert.equal(container.copyCalls.length, 3);
    for (const call of container.copyCalls) {
      const options = /** @type {any} */ (call.options);
      assert.equal(options.sourceContentMD5, undefined);
    }
  });

  it('uses SAS source URLs for shared-key clients', async () => {
    const container = new FakeContainer();
    container.credential = new StorageSharedKeyCredential(
      'devstoreaccount1',
      'dGVzdC1rZXk=',
    );
    container.setBlob('source.txt', 'payload');

    await createTar({
      container: asContainer(container),
      files: ['source.txt'],
      targetKey: 'output.tar',
    });

    assert.equal(container.sasCalls.length, 1);
    assert.match(container.copyCalls[0].sourceURL, /sig=fake-sig/);
    assert.equal(
      /** @type {any} */ (container.copyCalls[0].options).sourceAuthorization,
      undefined,
    );
  });

  it('caches bearer source authorization per source blob for TokenCredential clients', async () => {
    const container = new FakeContainer();
    let tokenCalls = 0;
    container.credential = {
      async getToken() {
        tokenCalls++;
        return {
          token: 'test-bearer-token',
          expiresOnTimestamp: Date.now() + 60_000,
        };
      },
    };
    container.setBlob('source.bin', '0123456789');

    await createTar({
      container: asContainer(container),
      files: ['source.bin'],
      targetKey: 'output.tar',
      blockSize: 4,
    });

    assert.equal(tokenCalls, 1);
    assert.equal(container.copyCalls.length, 3);
    for (const call of container.copyCalls) {
      assert.deepEqual(
        /** @type {any} */ (call.options).sourceAuthorization,
        { scheme: 'Bearer', value: 'test-bearer-token' },
      );
      assert.equal(call.sourceURL.includes('sig='), false);
    }
  });

  it('bounds metadata, upload, and copy concurrency', async () => {
    const container = new FakeContainer();
    const files = Array.from({ length: 60 }, (_, i) => `file-${i}.txt`);
    for (const name of files) container.setBlob(name, 'x');

    await createTar({
      container: asContainer(container),
      files,
      targetKey: 'output.tar',
      concurrency: { metadata: 4, uploads: 3, copies: 5 },
      validation: false,
    });

    assert.ok(container.maxInFlight.metadata <= 4);
    assert.ok(container.maxInFlight.metadata > 1);
    assert.ok(container.maxInFlight.uploads <= 3);
    assert.ok(container.maxInFlight.uploads > 1);
    assert.ok(container.maxInFlight.copies <= 5);
    assert.ok(container.maxInFlight.copies > 1);
    assert.equal(container.downloadCalls.length, 0);
  });

  it('overwrites an existing target blob on success', async () => {
    const container = new FakeContainer();
    const content = Buffer.from('new');
    container.setBlob('source.txt', content);
    container.setBlob('output.tar', 'old-archive');

    const result = await createTar({
      container: asContainer(container),
      files: [{ name: 'source.txt', size: content.length, mtime: FIXED_MTIME }],
      targetKey: 'output.tar',
      validation: false,
    });

    const actual = container.blobs.get('output.tar');
    assert.ok(actual);
    assert.ok(
      actual.equals(
        expectedArchive([{ name: 'source.txt', content, mtime: FIXED_MTIME }]),
      ),
    );
    assert.equal(result.size, actual.length);
    assert.equal(container.deleteCalls.includes('output.tar'), false);
  });
});

describe('createTar errors and edge cases', () => {
  it('rejects invalid config with TarAzureError before issuing requests', async () => {
    const container = new FakeContainer();

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files: /** @type {any} */ ('not-an-array'),
        targetKey: 'output.tar',
      }),
      (err) => {
        assert.ok(err instanceof TarAzureError);
        assert.equal(err.code, ErrCode.INVALID_CONFIG);
        assert.equal(err.detail.field, 'files');
        return true;
      },
    );
    assert.equal(container.metadataCalls.length, 0);
    assert.equal(container.stageCalls.length, 0);
    assert.equal(container.copyCalls.length, 0);
    assert.equal(container.commitCalls.length, 0);
  });

  it('passes Azure source-copy errors through unchanged', async () => {
    const container = new FakeContainer();
    container.setBlob('archived.bin', 'payload');
    const archivedError = Object.assign(
      new Error('The source blob is in the archive tier.'),
      { name: 'RestError', code: 'BlobArchived', statusCode: 409 },
    );
    container.failureHooks.stageBlockFromURL = () => archivedError;

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files: ['archived.bin'],
        targetKey: 'output.tar',
      }),
      (err) => err === archivedError && /** @type {any} */ (err).code === 'BlobArchived',
    );
    assert.equal(container.commitCalls.length, 0);
  });

  it('rejects an already-aborted run before issuing requests', async () => {
    const container = new FakeContainer();
    container.setBlob('source.txt', 'payload');
    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files: ['source.txt'],
        targetKey: 'output.tar',
        signal: controller.signal,
      }),
      (err) => err === reason,
    );

    assert.equal(container.metadataCalls.length, 0);
    assert.equal(container.stageCalls.length, 0);
    assert.equal(container.copyCalls.length, 0);
    assert.equal(container.commitCalls.length, 0);
  });

  it('stops dispatching new staging work after the first failure', async () => {
    const container = new FakeContainer();
    const files = Array.from({ length: 30 }, (_, i) => `f-${i}.txt`);
    for (const name of files) container.setBlob(name, 'x');
    const failure = new Error('first copy failed');
    let copyAttempts = 0;
    container.failureHooks.stageBlockFromURL = () => {
      copyAttempts++;
      return copyAttempts === 1 ? failure : undefined;
    };

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files,
        targetKey: 'output.tar',
        concurrency: { metadata: 30, uploads: 1, copies: 2 },
        validation: false,
      }),
      (err) => err === failure,
    );

    assert.ok(copyAttempts <= 2, `copy attempts: ${copyAttempts}`);
    assert.ok(container.copyCalls.length <= 2);
    assert.ok(container.stageCalls.length <= 2);
    assert.ok(copyAttempts + container.stageCalls.length < files.length);
    assert.equal(container.commitCalls.length, 0);
  });
});

describe('createTar failure behavior', () => {
  it('propagates source copy failures and leaves a pre-existing target untouched', async () => {
    const container = new FakeContainer();
    container.setBlob('source.txt', 'payload');
    container.setBlob('existing.tar', 'old-archive');
    const failure = new Error('copy failed');
    container.failureHooks.stageBlockFromURL = () => failure;

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files: ['source.txt'],
        targetKey: 'existing.tar',
      }),
      (err) => err === failure,
    );

    assert.equal(container.blobs.get('existing.tar')?.toString(), 'old-archive');
    assert.equal(container.commitCalls.length, 0);
    assert.equal(container.deleteCalls.includes('existing.tar'), false);
  });

  it('does not create a new target on source copy failure', async () => {
    const container = new FakeContainer();
    container.setBlob('source.txt', 'payload');
    container.failureHooks.stageBlockFromURL = () => new Error('copy failed');

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files: ['source.txt'],
        targetKey: 'new.tar',
      }),
      /copy failed/,
    );

    assert.equal(container.blobs.has('new.tar'), false);
    assert.equal(container.commitCalls.length, 0);
  });

  it('preserves a pre-existing target on commit failure', async () => {
    const container = new FakeContainer();
    container.setBlob('source.txt', 'payload');
    container.setBlob('existing.tar', 'old-archive');
    const failure = new Error('commit failed');
    container.failureHooks.commitBlockList = () => failure;

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files: ['source.txt'],
        targetKey: 'existing.tar',
      }),
      (err) => err === failure,
    );

    assert.equal(container.blobs.get('existing.tar')?.toString(), 'old-archive');
    assert.equal(container.deleteCalls.includes('existing.tar'), false);
  });

  it('does not delete a new target on commit failure', async () => {
    const container = new FakeContainer();
    container.setBlob('source.txt', 'payload');
    container.failureHooks.commitBlockList = () => new Error('commit failed');

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files: ['source.txt'],
        targetKey: 'new.tar',
      }),
      /commit failed/,
    );

    assert.equal(container.blobs.has('new.tar'), false);
    assert.equal(container.deleteCalls.includes('new.tar'), false);
  });

  it('keeps a target even when commit reports failure after commit', async () => {
    const container = new FakeContainer();
    container.setBlob('source.txt', 'payload');
    container.failureHooks.commitBlockList = (name) => {
      if (name !== 'ambiguous.tar') return undefined;
      container.setBlob('ambiguous.tar', 'committed-archive');
      return new Error('response lost after commit');
    };

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files: ['source.txt'],
        targetKey: 'ambiguous.tar',
      }),
      /response lost after commit/,
    );

    assert.equal(
      container.blobs.get('ambiguous.tar')?.toString(),
      'committed-archive',
    );
    assert.equal(container.deleteCalls.includes('ambiguous.tar'), false);
  });

  it('keeps the target and leaves segments for lifecycle cleanup when result metadata fails', async () => {
    const container = new FakeContainer();
    const entries = [
      { name: 'a.txt', content: Buffer.from('aaaa') },
      { name: 'b.txt', content: Buffer.from('bbbbbb') },
    ];
    for (const entry of entries) container.setBlob(entry.name, entry.content);
    container.failureHooks.getProperties = (name) =>
      name === 'output.tar' ? new Error('metadata failed') : undefined;

    await assert.rejects(
      createTar({
        container: asContainer(container),
        files: entries.map((entry) => entry.name),
        targetKey: 'output.tar',
        validation: false,
        lowMemory: true,
      }),
      /metadata failed/,
    );

    assert.ok(container.blobs.has('output.tar'));
    const leftovers = [...container.blobs.keys()].filter((name) =>
      name.startsWith('__azure_tar__/'),
    );
    assert.ok(leftovers.length > 0);
    assert.equal(container.deleteCalls.length, 0);
  });
});
