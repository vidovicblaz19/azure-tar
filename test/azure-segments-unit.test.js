import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeContainer } from './fake-azure.js';
import { runCreateTar } from '../src/archive.js';
import { createTar } from '../src/index.js';
import { resolveConfig } from '../src/config.js';
import { buildBlockPlan } from '../src/planner.js';
import {
  DEFAULT_BLOCK_SIZE,
  MAX_BLOCK_SIZE,
  MAX_COMMITTED_BLOCKS,
  MAX_UNCOMMITTED_BLOCKS,
} from '../src/limits.js';
import { encodeHeader, encodeLongLinkHeader, pad512 } from '../src/tar.js';
import { TarAzureError, ErrCode } from '../src/errors.js';

const FIXED_MTIME = new Date('2026-01-02T03:04:05Z');
const GIB = 1024 ** 3;

/**
 * @typedef {object} TestEntry
 * @property {string} name
 * @property {Buffer} content
 * @property {Date} [mtime]
 */

/**
 * @param {FakeContainer} container
 * @returns {any}
 */
function asContainer(container) {
  return container;
}

/**
 * @param {TestEntry[]} entries
 * @returns {Buffer}
 */
function expectedArchive(entries) {
  /** @type {Buffer[]} */
  const parts = [];
  for (const entry of entries) {
    const mtime = entry.mtime ?? FIXED_MTIME;
    const nameBytes = Buffer.byteLength(entry.name, 'utf8');
    if (nameBytes >= 100) {
      parts.push(encodeLongLinkHeader(entry.name));
      const bodyLen = pad512(nameBytes + 1);
      const body = Buffer.alloc(bodyLen);
      body.write(entry.name + '\0', 0, 'utf8');
      parts.push(body);
    }
    parts.push(
      encodeHeader({
        name: entry.name,
        size: entry.content.length,
        mtime,
      }),
    );
    parts.push(entry.content);
    const padLen = pad512(entry.content.length) - entry.content.length || 0;
    if (padLen > 0) parts.push(Buffer.alloc(padLen));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

/**
 * @param {FakeContainer} container
 * @param {TestEntry[]} entries
 */
function seed(container, entries) {
  for (const entry of entries) {
    container.setBlob(entry.name, entry.content, {
      lastModified: entry.mtime ?? FIXED_MTIME,
    });
  }
}

/**
 * @param {FakeContainer} container
 * @param {Record<string, unknown>} overrides
 */
function configFor(container, overrides) {
  return resolveConfig(
    /** @type {any} */ ({
      container: asContainer(container),
      files: [],
      targetKey: 'output.tar',
      validation: false,
      ...overrides,
    }),
  );
}

/**
 * @param {FakeContainer} container
 * @returns {string[]}
 */
function workBlobs(container) {
  return [...container.blobs.keys()].filter((name) =>
    name.startsWith('tmp/azure-tar/'),
  );
}

/**
 * @param {Buffer} header
 * @returns {number}
 */
function readSize(header) {
  if (header[124] === 0x80) {
    let size = 0;
    for (let i = 125; i < 136; i++) size = size * 256 + header[i];
    return size;
  }
  const octal = header
    .subarray(124, 136)
    .toString('utf8')
    .replace(/\0.*$/, '')
    .trim();
  return parseInt(octal, 8);
}

describe('Azure block limits', () => {
  it('exposes documented block-size and block-count limits', () => {
    assert.equal(DEFAULT_BLOCK_SIZE, 256 * 1024 * 1024);
    assert.equal(MAX_BLOCK_SIZE, 4000 * 1024 * 1024);
    assert.equal(MAX_COMMITTED_BLOCKS, 50_000);
    assert.equal(MAX_UNCOMMITTED_BLOCKS, 100_000);
  });

  it('validates injectable runtime limits', async () => {
    const container = new FakeContainer();
    const cfg = configFor(container, { files: [] });

    await assert.rejects(
      runCreateTar(cfg, { maxBlocksPerCommit: 1 }),
      RangeError,
    );
    await assert.rejects(
      runCreateTar(cfg, { maxBlocksPerCommit: MAX_COMMITTED_BLOCKS + 1 }),
      RangeError,
    );
    await assert.rejects(runCreateTar(cfg, { pageSize: 0 }), RangeError);
    await assert.rejects(
      runCreateTar(cfg, { maxLocalBlockSize: 0 }),
      RangeError,
    );
  });
});

describe('segment staging', () => {
  it('forces segment staging across the block limit and rebuilds exact bytes', async () => {
    const container = new FakeContainer();
    const entries = [
      { name: 'a.txt', content: Buffer.from('aaaa') },
      { name: 'b.txt', content: Buffer.from('bbbbbb') },
      { name: 'c.txt', content: Buffer.from('cc') },
    ];
    seed(container, entries);
    const cfg = configFor(container, {
      files: entries.map((entry) => entry.name),
      targetKey: 'output.tar',
    });

    const result = await runCreateTar(cfg, {
      maxBlocksPerCommit: 4,
      runToken: 'segtest',
    });

    const actual = container.blobs.get('output.tar');
    assert.ok(actual);
    assert.ok(actual.equals(expectedArchive(entries)));
    assert.equal(result.size, actual.length);

    const segmentCommits = container.commitCalls.filter((call) =>
      call.name.startsWith('tmp/azure-tar/segtest/seg-'),
    );
    assert.ok(segmentCommits.length >= 2);
    for (const call of segmentCommits) {
      assert.ok(container.deleteCalls.includes(call.name));
      assert.equal(container.blobs.has(call.name), false);
    }
    assert.equal(container.commitCalls.at(-1)?.name, 'output.tar');
    assert.deepEqual(workBlobs(container), []);
    assert.equal(container.downloadCalls.length, 0);
  });

  it('builds multiple hierarchy levels when segment count exceeds the limit', async () => {
    const container = new FakeContainer();
    const entries = Array.from({ length: 10 }, (_, i) => ({
      name: `file-${i}.txt`,
      content: Buffer.from('x'),
    }));
    seed(container, entries);
    const cfg = configFor(container, {
      files: entries.map((entry) => entry.name),
      targetKey: 'output.tar',
    });

    await runCreateTar(cfg, {
      maxBlocksPerCommit: 2,
      runToken: 'tree',
    });

    const actual = container.blobs.get('output.tar');
    assert.ok(actual);
    assert.ok(actual.equals(expectedArchive(entries)));

    const commitNames = container.commitCalls.map((call) => call.name);
    assert.ok(commitNames.some((name) => name.includes('/seg-l0-')));
    assert.ok(commitNames.some((name) => name.includes('/seg-l1-')));
    assert.ok(commitNames.some((name) => name.includes('/seg-l2-')));
    assert.ok(commitNames.some((name) => name.includes('/seg-l3-')));

    for (const name of commitNames) {
      if (name !== 'output.tar') {
        assert.ok(container.deleteCalls.includes(name));
        assert.equal(container.blobs.has(name), false);
      }
    }
    assert.deepEqual(workBlobs(container), []);
  });

  it('splits copies at blockSize across segmented staging', async () => {
    const container = new FakeContainer();
    const entries = [
      { name: 'split.bin', content: Buffer.from('0123456789') },
    ];
    seed(container, entries);
    const cfg = configFor(container, {
      files: ['split.bin'],
      targetKey: 'output.tar',
      blockSize: 4,
    });

    await runCreateTar(cfg, {
      maxBlocksPerCommit: 2,
      runToken: 'split',
    });

    const actual = container.blobs.get('output.tar');
    assert.ok(actual);
    assert.ok(actual.equals(expectedArchive(entries)));
    assert.deepEqual(workBlobs(container), []);
  });

  it('uses GNU base-256 headers for entries >= 8 GiB and rejects them when disabled', () => {
    const file = {
      name: 'huge.bin',
      size: 8 * GIB,
      updated: FIXED_MTIME,
    };
    const plan = buildBlockPlan([file], {
      blockSize: 512 * 1024 * 1024,
    });
    const header = plan.find((block) => block.kind === 'local');
    assert.ok(header && header.kind === 'local');
    if (header && header.kind === 'local') {
      assert.equal(header.bytes[124], 0x80);
      assert.equal(readSize(header.bytes), 8 * GIB);
    }
    const copies = plan.filter((block) => block.kind === 'copy');
    assert.equal(copies.length, 16);
    assert.equal(copies[0].offset, 0);
    assert.equal(copies[0].count, 512 * 1024 * 1024);
    assert.equal(copies[15].offset, 15 * 512 * 1024 * 1024);

    assert.throws(
      () => buildBlockPlan([file], { largeFileSupport: false }),
      (err) => err instanceof TarAzureError && err.code === ErrCode.FILE_TOO_LARGE,
    );
  });
});

describe('lowMemory paging and cleanup', () => {
  it('produces bytes identical to the normal path and cleans segment blobs', async () => {
    const entries = [
      { name: 'a.txt', content: Buffer.from('alpha') },
      { name: 'b'.repeat(120), content: Buffer.from('long-name') },
      { name: 'empty.bin', content: Buffer.alloc(0) },
      { name: 'utf8/é'.repeat(20), content: Buffer.from('multibyte') },
      { name: 'c.txt', content: Buffer.alloc(700, 'C') },
      { name: 'd.txt', content: Buffer.from('delta') },
      { name: 'e.txt', content: Buffer.from('epsilon') },
    ];
    const expected = expectedArchive(entries);

    const normalContainer = new FakeContainer();
    seed(normalContainer, entries);
    await createTar({
      container: asContainer(normalContainer),
      files: entries.map((entry) => entry.name),
      targetKey: 'output.tar',
      validation: false,
    });
    const normalBytes = normalContainer.blobs.get('output.tar');
    assert.ok(normalBytes);
    assert.ok(normalBytes.equals(expected));

    const pagedContainer = new FakeContainer();
    seed(pagedContainer, entries);
    const cfg = configFor(pagedContainer, {
      files: entries.map((entry) => entry.name),
      targetKey: 'output.tar',
      lowMemory: true,
    });
    await runCreateTar(cfg, { pageSize: 2, runToken: 'paged' });

    const pagedBytes = pagedContainer.blobs.get('output.tar');
    assert.ok(pagedBytes);
    assert.ok(pagedBytes.equals(expected));
    assert.equal(
      pagedContainer.metadataCalls.filter((name) => name !== 'output.tar')
        .length,
      entries.length,
    );
    assert.ok(
      pagedContainer.commitCalls.some((call) =>
        call.name.startsWith('tmp/azure-tar/paged/seg-l0-'),
      ),
    );
    for (const call of pagedContainer.commitCalls) {
      if (call.name !== 'output.tar') {
        assert.ok(pagedContainer.deleteCalls.includes(call.name));
        assert.equal(pagedContainer.blobs.has(call.name), false);
      }
    }
    assert.deepEqual(workBlobs(pagedContainer), []);
    assert.equal(pagedContainer.downloadCalls.length, 0);
  });

  it('cleans created segments and preserves the target when a segment commit fails in lowMemory mode', async () => {
    const container = new FakeContainer();
    seed(container, [
      { name: 'a.txt', content: Buffer.from('alpha') },
      { name: 'b.txt', content: Buffer.from('beta') },
    ]);
    container.setBlob('old.tar', 'old-archive');
    container.failureHooks.commitBlockList = (name) =>
      name.includes('seg-l0-00001') ? new Error('segment commit failed') : undefined;

    const cfg = configFor(container, {
      files: ['a.txt', 'b.txt'],
      targetKey: 'old.tar',
      lowMemory: true,
    });

    await assert.rejects(
      runCreateTar(cfg, { pageSize: 1, runToken: 'fail' }),
      /segment commit failed/,
    );

    assert.equal(container.blobs.get('old.tar')?.toString(), 'old-archive');
    assert.equal(container.deleteCalls.includes('old.tar'), false);
    assert.ok(
      container.deleteCalls.some((name) => name.includes('seg-l0-00000')),
    );
    assert.ok(
      container.deleteCalls.some((name) => name.includes('seg-l0-00001')),
    );
    assert.deepEqual(workBlobs(container), []);
    assert.equal(container.downloadCalls.length, 0);
  });

  it('cleans segment blobs when final target commit fails', async () => {
    const container = new FakeContainer();
    const entries = [
      { name: 'a.txt', content: Buffer.from('aaaa') },
      { name: 'b.txt', content: Buffer.from('bbbbbb') },
    ];
    seed(container, entries);
    container.failureHooks.commitBlockList = (name) =>
      name === 'output.tar' ? new Error('target commit failed') : undefined;

    const cfg = configFor(container, {
      files: entries.map((entry) => entry.name),
      targetKey: 'output.tar',
    });

    await assert.rejects(
      runCreateTar(cfg, { maxBlocksPerCommit: 2, runToken: 'tgtfail' }),
      /target commit failed/,
    );

    assert.equal(container.blobs.has('output.tar'), false);
    for (const call of container.commitCalls) {
      assert.ok(container.deleteCalls.includes(call.name));
    }
    assert.deepEqual(workBlobs(container), []);
    assert.equal(container.downloadCalls.length, 0);
  });
});
