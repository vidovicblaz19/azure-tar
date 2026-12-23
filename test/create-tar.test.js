import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  container,
  storage,
  createContainer,
  deleteBlob,
  deleteBlobsWithPrefix,
  downloadBlob,
  uploadBlob,
} from './setup.js';
import { createTar } from '../src/index.js';
import { pad512 } from '../src/tar.js';

/**
 * @param {Buffer} header
 */
function assertValidChecksum(header) {
  let sum = 8 * 0x20;
  for (let i = 0; i < 148; i++) sum += header[i];
  for (let i = 156; i < 512; i++) sum += header[i];
  const cksum = header
    .subarray(148, 156)
    .toString('utf8')
    .replace(/\0.*$/, '')
    .trim();
  assert.equal(sum, parseInt(cksum, 8));
}

/**
 * @param {Buffer} buf
 * @param {number} off
 * @returns {string}
 */
function readName(buf, off) {
  return buf
    .subarray(off, off + 100)
    .toString('utf8')
    .replace(/\0.*$/, '');
}

/**
 * @param {string[]} prefixes
 */
async function cleanupPrefixes(prefixes) {
  for (const prefix of prefixes) {
    await deleteBlobsWithPrefix(prefix);
  }
}

describe('createTar (integration)', () => {
  before(async () => {
    await createContainer();
    await cleanupPrefixes(['sub/', 'hello', '__azure_tar__/', 'output']);
  });

  after(async () => {
    await cleanupPrefixes(['sub/', 'hello', '__azure_tar__/', 'output']);
  });

  it('creates an empty tar when files array is empty', async () => {
    const result = await createTar({
      container,
      files: [],
      targetKey: 'output-empty.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-empty.tar');
    assert.equal(buf.length, 1024);
    for (let i = 0; i < buf.length; i++) assert.equal(buf[i], 0);
    assert.equal(result.key, 'output-empty.tar');
    assert.equal(result.size, 1024);
  });

  it('creates a tar from a single file with validation enabled', async () => {
    const key = 'hello.txt';
    await uploadBlob(key, 'hello world\n');

    await createTar({
      container,
      files: [key],
      targetKey: 'output-hello.tar',
    });

    const buf = await downloadBlob('output-hello.tar');
    assert.equal(buf.length, 2048);

    assertValidChecksum(buf);
    assert.equal(readName(buf, 0), 'hello.txt');
    assert.equal(
      buf.subarray(512, 512 + 12).toString('utf8'),
      'hello world\n',
    );
    assert.ok(buf.subarray(2048 - 1024).every((byte) => byte === 0));
  });

  it('creates a tar from two files with different sizes', async () => {
    const keys = ['hello.txt', 'hello-small.txt'];
    await uploadBlob(keys[0], 'hello world\n');
    await uploadBlob(keys[1], 'x');

    await createTar({
      container,
      files: keys,
      targetKey: 'output-multi.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-multi.tar');
    assert.equal(buf.length, 3072);

    assert.equal(readName(buf, 0), 'hello.txt');
    assert.equal(
      buf.subarray(512, 512 + 12).toString('utf8'),
      'hello world\n',
    );

    assert.equal(readName(buf, 1024), 'hello-small.txt');
    assert.equal(buf[1536], 'x'.charCodeAt(0));
    assert.ok(buf.subarray(3072 - 1024).every((byte) => byte === 0));
  });

  it('returns metadata for the committed tar', async () => {
    await uploadBlob('hello.txt', 'hello world\n');

    const result = await createTar({
      container,
      files: ['hello.txt'],
      targetKey: 'output-meta.tar',
      validation: false,
    });

    assert.equal(result.key, 'output-meta.tar');
    assert.equal(typeof result.size, 'number');
    assert.equal(result.size, 2048);
    assert.equal(typeof result.etag, 'string');
    assert.ok(result.etag.length > 0);
    assert.ok(result.lastModified instanceof Date);
  });

  it('accepts a ContainerClient instance directly', async () => {
    await uploadBlob('hello.txt', 'hello world\n');

    const result = await createTar({
      container,
      files: ['hello.txt'],
      targetKey: 'output-container.tar',
      validation: false,
    });

    assert.equal(result.key, 'output-container.tar');
    assert.ok(result.size > 0);

    const buf = await downloadBlob('output-container.tar');
    assert.equal(readName(buf, 0), 'hello.txt');
  });

  it('handles many small files (100 files)', { timeout: 120000 }, async () => {
    const count = 100;
    const keys = [];
    const content = Buffer.from('x');

    for (let i = 0; i < count; i++) {
      const key = `sub/many/file-${String(i).padStart(3, '0')}.txt`;
      keys.push(key);
      await uploadBlob(key, content);
    }

    await createTar({
      container,
      files: keys,
      targetKey: 'output-many.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-many.tar');
    const expectedLen = count * 1024 + 1024;
    assert.equal(buf.length, expectedLen);

    for (let i = 0; i < count; i += 11) {
      const off = i * 1024;
      assert.equal(readName(buf, off), keys[i]);
    }
    assert.ok(buf.subarray(expectedLen - 1024).every((byte) => byte === 0));
  });

  it('handles large files (5MB)', { timeout: 60000 }, async () => {
    const size = 5 * 1024 * 1024;
    const content = Buffer.alloc(size, 'A');
    const key = 'sub/big/large-5mb.bin';
    await uploadBlob(key, content);

    await createTar({
      container,
      files: [key],
      targetKey: 'output-big.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-big.tar');
    const expectedLen = 512 + size + 1024;
    assert.equal(buf.length, expectedLen);
    assert.equal(readName(buf, 0), 'sub/big/large-5mb.bin');
    assert.equal(buf[512], 'A'.charCodeAt(0));
    assert.equal(buf[512 + size - 1], 'A'.charCodeAt(0));
    assert.ok(buf.subarray(expectedLen - 1024).every((byte) => byte === 0));
  });

  it('handles long filenames (80, 99, and 100 chars)', async () => {
    const prefix = 'sub/long/';
    const ext = '.txt';
    /**
     * @param {number} totalLen
     */
    const makeName = (totalLen) =>
      prefix + 'a'.repeat(totalLen - prefix.length - ext.length) + ext;

    const name80 = makeName(80);
    const name99 = makeName(99);
    const name100 = makeName(100);
    const content = Buffer.from('long-name-test');

    await uploadBlob(name80, content);
    await uploadBlob(name99, content);
    await uploadBlob(name100, content);

    await createTar({
      container,
      files: [name80, name99, name100],
      targetKey: 'output-long.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-long.tar');

    assert.equal(readName(buf, 0), name80);
    assert.equal(readName(buf, 1024), name99);

    const llBodyOff = 2048 + 512;
    assert.equal(
      buf.subarray(llBodyOff, llBodyOff + name100.length).toString('utf8'),
      name100,
    );
    assert.equal(readName(buf, 3072), name100.substring(0, 100));

    const expectedLen = 2 * 1024 + 2048 + 1024;
    assert.equal(buf.length, expectedLen);
    assert.ok(buf.subarray(expectedLen - 1024).every((byte) => byte === 0));
  });

  it('handles very long filenames (200 chars)', async () => {
    const prefix = 'sub/';
    const name200 = prefix + 'z'.repeat(200 - prefix.length);
    const content = Buffer.from('deep-path-content');
    await uploadBlob(name200, content);

    await createTar({
      container,
      files: [name200],
      targetKey: 'output-verylong.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-verylong.tar');

    assert.equal(
      buf.subarray(512, 512 + name200.length).toString('utf8'),
      name200,
    );
    assert.equal(buf[512 + name200.length], 0);
    assert.equal(readName(buf, 1024), name200.substring(0, 100));
    assert.equal(
      buf.subarray(1536, 1536 + content.length).toString('utf8'),
      'deep-path-content',
    );

    const expectedLen = 4 * 512 + 1024;
    assert.equal(buf.length, expectedLen);
    assert.ok(buf.subarray(expectedLen - 1024).every((byte) => byte === 0));
  });

  it('handles multibyte filenames by UTF-8 byte length', async () => {
    const prefix = 'sub/multibyte/';
    const name = `${prefix}${'é'.repeat(60)}.txt`;
    const nameBytes = Buffer.byteLength(name, 'utf8');
    const content = Buffer.from('multibyte-name');
    assert.ok(nameBytes > 100);

    await uploadBlob(name, content);

    await createTar({
      container,
      files: [name],
      targetKey: 'output-multibyte.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-multibyte.tar');
    assert.equal(
      buf.subarray(512, 512 + nameBytes).toString('utf8'),
      name,
    );
    assert.equal(buf[512 + nameBytes], 0);

    const truncated = readName(buf, 1024);
    assert.ok(name.startsWith(truncated));
    assert.ok(Buffer.byteLength(truncated, 'utf8') <= 100);
    assert.equal(
      buf.subarray(1536, 1536 + content.length).toString('utf8'),
      'multibyte-name',
    );
    assert.equal(buf.length, 4 * 512 + 1024);
  });

  it('handles very long filenames near the Azure blob name limit', async () => {
    const prefix = 'sub/';
    const name = prefix + 'q'.repeat(1000 - prefix.length);
    const content = Buffer.from('limit-name');
    assert.equal(Buffer.byteLength(name, 'utf8'), 1000);

    await uploadBlob(name, content);

    await createTar({
      container,
      files: [name],
      targetKey: 'output-name-limit.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-name-limit.tar');
    assert.equal(buf.subarray(512, 512 + 1000).toString('utf8'), name);
    assert.equal(buf[512 + 1000], 0);

    const llBodyLen = pad512(1000 + 1);
    const fileHeaderOff = 512 + llBodyLen;
    assert.equal(
      buf
        .subarray(fileHeaderOff + 512, fileHeaderOff + 512 + content.length)
        .toString('utf8'),
      'limit-name',
    );
    assert.equal(buf.length, 512 + llBodyLen + 512 + 512 + 1024);
  });

  it('keeps distinct headers for duplicate names', async () => {
    const key = 'hello-duplicate.txt';
    const content = Buffer.from('duplicate');
    const firstMtime = new Date('2001-01-01T00:00:00Z');
    const secondMtime = new Date('2002-01-01T00:00:00Z');
    await uploadBlob(key, content);

    await createTar({
      container,
      files: [
        { name: key, size: content.length, mtime: firstMtime },
        { name: key, size: content.length, mtime: secondMtime },
      ],
      targetKey: 'output-duplicate.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-duplicate.tar');
    /**
     * @param {number} off
     * @returns {number}
     */
    const readMtime = (off) => {
      const raw = buf
        .subarray(off + 136, off + 148)
        .toString('utf8')
        .replace(/\0.*$/, '')
        .trim();
      return parseInt(raw, 8);
    };

    assert.equal(readMtime(0), Math.floor(firstMtime.getTime() / 1000));
    assert.equal(readMtime(1024), Math.floor(secondMtime.getTime() / 1000));
    assert.equal(buf.length, 3 * 1024);
  });

  it('creates no segment blobs for a direct archive', async () => {
    await uploadBlob('hello.txt', 'hello world\n');

    await createTar({
      container,
      files: ['hello.txt'],
      targetKey: 'output-direct.tar',
      validation: false,
    });

    const leftovers = [];
    for await (const blob of container.listBlobsFlat({
      prefix: '__azure_tar__/',
    })) {
      leftovers.push(blob.name);
    }
    assert.deepEqual(leftovers, []);
  });

  it('handles zero-byte source blobs', async () => {
    const key = 'sub/empty-zero.bin';
    await uploadBlob(key, Buffer.alloc(0));

    await createTar({
      container,
      files: [key],
      targetKey: 'output-zero.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-zero.tar');
    assert.equal(buf.length, 512 + 1024);
    assert.equal(readName(buf, 0), key);
    assert.ok(buf.subarray(512).every((byte) => byte === 0));
  });

  it('handles trailing slash blob names when valid', async () => {
    const key = 'sub/trailing/';
    const content = Buffer.from('trailing');
    await uploadBlob(key, content);

    await createTar({
      container,
      files: [key],
      targetKey: 'output-trailing.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-trailing.tar');
    assert.equal(buf.length, 2048);
    assert.equal(readName(buf, 0), key);
    assert.equal(
      buf.subarray(512, 512 + content.length).toString('utf8'),
      'trailing',
    );
  });

  it('overwrites an existing target blob', async () => {
    await uploadBlob('hello.txt', 'hello world\n');
    await uploadBlob('output-overwrite.tar', 'old-target-content');

    const result = await createTar({
      container,
      files: ['hello.txt'],
      targetKey: 'output-overwrite.tar',
      validation: false,
    });

    const buf = await downloadBlob('output-overwrite.tar');
    assert.equal(buf.length, 2048);
    assert.equal(readName(buf, 0), 'hello.txt');
    assert.equal(result.size, 2048);
  });

  it('preserves an existing target when source copy fails', async () => {
    const target = 'output-existing-fail.tar';
    await uploadBlob(target, 'old-target-content');

    await assert.rejects(
      createTar({
        container,
        files: [{ name: 'sub/missing/existing.bin', size: 4 }],
        targetKey: target,
        validation: false,
      }),
      (err) => err instanceof Error,
    );

    const buf = await downloadBlob(target);
    assert.equal(buf.toString('utf8'), 'old-target-content');
  });

  it('propagates Azure errors for a missing target container', async () => {
    const missingContainer = storage.getContainerClient(
      `missing-container-${Date.now()}`,
    );

    await assert.rejects(
      createTar({
        container: missingContainer,
        files: [],
        targetKey: 'output-missing-container.tar',
        validation: false,
      }),
      (err) => {
        const error = /** @type {any} */ (err);
        assert.equal(error.statusCode, 404);
        return true;
      },
    );
  });

  it('produces identical tar bytes in lowMemory mode and leaves segments for lifecycle cleanup', async () => {
    await uploadBlob('hello.txt', 'hello world\n');
    await uploadBlob('hello-small.txt', 'x');

    await createTar({
      container,
      files: ['hello.txt', 'hello-small.txt'],
      targetKey: 'output-normal-low.tar',
      validation: false,
    });
    await createTar({
      container,
      files: ['hello.txt', 'hello-small.txt'],
      targetKey: 'output-lowmem.tar',
      validation: false,
      lowMemory: true,
    });

    const normal = await downloadBlob('output-normal-low.tar');
    const lowMemory = await downloadBlob('output-lowmem.tar');
    assert.ok(normal.equals(lowMemory));

    const leftovers = [];
    for await (const blob of container.listBlobsFlat({
      prefix: '__azure_tar__/',
    })) {
      leftovers.push(blob.name);
    }
    assert.ok(leftovers.length > 0);
    assert.ok(leftovers.every((name) => name.startsWith('__azure_tar__/')));
    // Test-side cleanup emulating the configured lifecycle policy.
    await deleteBlobsWithPrefix('__azure_tar__/');
  });

  it('fails source copy for a missing blob without creating the target', async () => {
    const target = 'output-missing-source.tar';
    await deleteBlob(target);

    await assert.rejects(
      createTar({
        container,
        files: [{ name: 'sub/missing/source.bin', size: 4 }],
        targetKey: target,
        validation: false,
      }),
      (err) => err instanceof Error,
    );

    assert.equal(await container.getBlobClient(target).exists(), false);

    const leftovers = [];
    for await (const blob of container.listBlobsFlat({
      prefix: '__azure_tar__/',
    })) {
      leftovers.push(blob.name);
    }
    assert.deepEqual(leftovers, []);
  });
});
