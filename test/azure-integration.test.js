import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  container,
  createContainer,
  deleteBlob,
  deleteBlobsWithPrefix,
  downloadBlob,
  uploadBlob,
} from './setup.js';
import {
  deleteBlobIfExists,
  getResultMeta,
  getSourceCopyAccess,
  resolveFiles,
  resolveFilesPaged,
  stageSourceRange,
} from '../src/azure.js';

describe('Azure adapter integration (Azurite)', () => {
  before(async () => {
    await createContainer();
    await deleteBlobsWithPrefix('azure/');
  });

  after(async () => {
    await deleteBlobsWithPrefix('azure/');
  });

  it('resolves blob metadata and pages against Azurite', async () => {
    const a = 'azure/meta/a.txt';
    const b = 'azure/meta/b.txt';
    const specName = 'azure/meta/spec-only.txt';
    const specMtime = new Date('2025-01-01T00:00:00Z');

    await uploadBlob(a, 'hello');
    await uploadBlob(b, 'hi');
    const entries = [
      a,
      { name: b },
      { name: specName, size: 9, mtime: specMtime },
    ];

    const files = await resolveFiles(container, entries, 2);
    assert.deepEqual(files.map((file) => file.name), [a, b, specName]);
    assert.equal(files[0].size, 5);
    assert.equal(files[1].size, 2);
    assert.ok(files[0].updated instanceof Date);
    assert.equal(typeof files[0].etag, 'string');
    assert.equal(files[2].size, 9);
    assert.equal(files[2].updated.getTime(), specMtime.getTime());

    /** @type {string[][]} */
    const pages = [];
    for await (const page of resolveFilesPaged(container, entries, 2, 2)) {
      pages.push(page.map((file) => file.name));
    }
    assert.deepEqual(pages, [[a, b], [specName]]);
  });

  it('reads result metadata from an Azurite blob', async () => {
    const target = 'azure/meta/result.tar';
    const content = Buffer.from('result-bytes');
    await uploadBlob(target, content);

    const result = await getResultMeta(container, target);

    assert.equal(result.key, target);
    assert.equal(result.size, content.length);
    assert.equal(typeof result.etag, 'string');
    assert.ok(result.etag.length > 0);
    assert.ok(result.lastModified instanceof Date);
  });

  it('builds a source SAS URL that stageBlockFromURL can use in Azurite', async () => {
    const source = 'azure/copy/source.bin';
    const dest = 'azure/copy/dest.bin';
    const content = Buffer.from('server side copy through azurite');
    await uploadBlob(source, content);

    const access = await getSourceCopyAccess(container, source, {
      expiresOn: new Date(Date.now() + 5 * 60 * 1000),
    });
    assert.match(access.sourceUrl, /sig=/);

    const destClient = container.getBlockBlobClient(dest);
    const blockId = Buffer.from('azure-tar-block-0001').toString('base64');
    await destClient.stageBlockFromURL(
      blockId,
      access.sourceUrl,
      0,
      content.length,
      access.sourceAuthorization
        ? { sourceAuthorization: access.sourceAuthorization }
        : undefined,
    );
    await destClient.commitBlockList([blockId]);

    assert.deepEqual(await downloadBlob(dest), content);
  });

  it('enforces local and source checksum validation in Azurite', async () => {
    const data = Buffer.from('local checksum content');
    const localClient = container.getBlockBlobClient(
      'azure/checksum/local.bin',
    );
    const localBlockId = Buffer.from('local-checksum-0001').toString('base64');

    await assert.rejects(
      localClient.stageBlock(localBlockId, data, data.length, {
        transactionalContentMD5: new Uint8Array(16),
      }),
      (err) => err instanceof Error,
    );
    await localClient.stageBlock(localBlockId, data, data.length, {
      transactionalContentMD5: createHash('md5').update(data).digest(),
    });
    await localClient.commitBlockList([localBlockId]);
    assert.deepEqual(
      await downloadBlob('azure/checksum/local.bin'),
      data,
    );

    const source = 'azure/checksum/source.bin';
    const dest = 'azure/checksum/dest.bin';
    const content = Buffer.from('source checksum content');
    await uploadBlob(source, content);
    const access = await getSourceCopyAccess(container, source, {
      expiresOn: new Date(Date.now() + 5 * 60 * 1000),
    });

    const badBlockId = Buffer.from('source-bad-0001').toString('base64');
    await assert.rejects(
      stageSourceRange(
        container,
        dest,
        badBlockId,
        access.sourceUrl,
        0,
        content.length,
        { sourceContentMD5: new Uint8Array(16) },
      ),
      (err) => err instanceof Error,
    );

    const goodBlockId = Buffer.from('source-good-0001').toString('base64');
    await stageSourceRange(
      container,
      dest,
      goodBlockId,
      access.sourceUrl,
      0,
      content.length,
      { sourceContentMD5: createHash('md5').update(content).digest() },
    );
    await container.getBlockBlobClient(dest).commitBlockList([goodBlockId]);
    assert.deepEqual(await downloadBlob(dest), content);
  });

  it('deletes blobs with deleteIfExists against Azurite', async () => {
    const name = 'azure/delete/me.txt';
    await uploadBlob(name, 'x');

    assert.equal(await deleteBlobIfExists(container, name), true);
    assert.equal(await deleteBlobIfExists(container, name), false);
    await deleteBlob(name);
  });
});
