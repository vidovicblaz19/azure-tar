import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeContainer } from './fake-azure.js';
import {
  buildBlockPlan,
  makeBlockId,
  MAX_LOCAL_BLOCK_SIZE,
} from '../src/planner.js';
import {
  commitBlocks,
  stageLocalBlock,
  stageSourceRange,
} from '../src/azure.js';
import { encodeHeader, encodeLongLinkHeader, pad512 } from '../src/tar.js';
import { mapLimit } from '../src/concurrency.js';

const FIXED_MTIME = new Date('2026-01-02T03:04:05Z');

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
 * @param {FakeContainer} container
 * @param {TestEntry[]} entries
 * @returns {import('../src/azure.js').AzureBlobInfo[]}
 */
function entriesToFiles(container, entries) {
  return entries.map((entry) => {
    container.setBlob(entry.name, entry.content);
    return {
      name: entry.name,
      size: entry.content.length,
      updated: entry.mtime ?? FIXED_MTIME,
    };
  });
}

/**
 * Independently assemble the expected tar archive bytes.
 *
 * @param {TestEntry[]} entries
 * @returns {Buffer}
 */
function expectedArchive(entries) {
  /** @type {Buffer[]} */
  const parts = [];

  for (const entry of entries) {
    const updated = entry.mtime ?? FIXED_MTIME;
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
        mtime: updated,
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
 * @param {import('../src/azure.js').AzureBlobInfo[]} files
 * @param {string} targetKey
 * @param {{
 *   blockSize?: number,
 *   largeFileSupport?: boolean,
 *   maxLocalBlockSize?: number,
 *   validation?: boolean
 * }} [opts]
 */
async function runPlan(container, files, targetKey, opts = {}) {
  const plan = buildBlockPlan(files, opts);
  for (const block of plan) {
    if (block.kind === 'local') {
      await stageLocalBlock(
        asContainer(container),
        targetKey,
        block.blockId,
        block.bytes,
        { validation: opts.validation ?? true },
      );
    } else {
      const sourceUrl = container.getBlobClient(block.blobName).url;
      await stageSourceRange(
        asContainer(container),
        targetKey,
        block.blockId,
        sourceUrl,
        block.offset,
        block.count,
      );
    }
  }
  await commitBlocks(
    asContainer(container),
    targetKey,
    plan.map((block) => block.blockId),
  );
  return plan;
}

/**
 * @param {TestEntry[]} entries
 * @param {{
 *   blockSize?: number,
 *   largeFileSupport?: boolean,
 *   maxLocalBlockSize?: number,
 *   validation?: boolean
 * }} [opts]
 */
async function assertArchive(entries, opts = {}) {
  const container = new FakeContainer();
  const files = entriesToFiles(container, entries);
  const plan = await runPlan(container, files, 'output.tar', opts);
  const actual = await container.getBlockBlobClient('output.tar').downloadToBuffer();
  const expected = expectedArchive(entries);

  assert.equal(
    actual.equals(expected),
    true,
    `archive bytes mismatch (actual ${actual.length}, expected ${expected.length})`,
  );

  return { container, files, plan, actual, expected };
}

describe('buildBlockPlan', () => {
  it('creates an empty archive as one 1024-byte local block', async () => {
    const { plan, actual } = await assertArchive([]);

    assert.equal(plan.length, 1);
    assert.equal(plan[0].kind, 'local');
    assert.equal(plan[0].bytes.length, 1024);
    assert.equal(actual.length, 1024);
    assert.ok(actual.every((byte) => byte === 0));
  });

  it('reconstructs exact tar bytes for a single file', async () => {
    const { plan } = await assertArchive([
      { name: 'hello.txt', content: Buffer.from('hello world\n') },
    ]);

    assert.deepEqual(plan.map((block) => block.kind), [
      'local',
      'copy',
      'local',
    ]);
    const copy = plan[1];
    assert.equal(copy.kind, 'copy');
    if (copy.kind === 'copy') {
      assert.equal(copy.blobName, 'hello.txt');
      assert.equal(copy.offset, 0);
      assert.equal(copy.count, 12);
    }
    assert.equal(plan[0].kind, 'local');
    if (plan[0].kind === 'local') assert.equal(plan[0].bytes.length, 512);
    assert.equal(plan[2].kind, 'local');
    if (plan[2].kind === 'local') {
      assert.equal(plan[2].bytes.length, 500 + 1024);
    }
  });

  it('reconstructs exact tar bytes for files of different sizes and zero bytes', async () => {
    const { plan } = await assertArchive([
      { name: 'large.txt', content: Buffer.alloc(600, 'A') },
      { name: 'empty.txt', content: Buffer.alloc(0) },
      { name: 'small.bin', content: Buffer.from('xyz') },
    ]);

    const copies = plan.filter((block) => block.kind === 'copy');
    assert.deepEqual(
      copies.map((block) => [block.blobName, block.offset, block.count]),
      [
        ['large.txt', 0, 600],
        ['small.bin', 0, 3],
      ],
    );
  });

  it('reconstructs exact tar bytes for long and multibyte names', async () => {
    const entries = [
      { name: 'a'.repeat(80), content: Buffer.from('80') },
      { name: 'b'.repeat(99), content: Buffer.from('99') },
      { name: 'c'.repeat(100), content: Buffer.from('100') },
      { name: 'd'.repeat(200), content: Buffer.from('200') },
      { name: `${'é'.repeat(60)}.txt`, content: Buffer.from('multibyte') },
    ];

    await assertArchive(entries);
  });

  it('reconstructs exact tar bytes for duplicate names with distinct headers', async () => {
    const content = Buffer.from('duplicate');
    const firstMtime = new Date('2001-01-01T00:00:00Z');
    const secondMtime = new Date('2002-01-01T00:00:00Z');

    const { plan } = await assertArchive([
      { name: 'dup.txt', content, mtime: firstMtime },
      { name: 'dup.txt', content, mtime: secondMtime },
    ]);

    assert.equal(plan.filter((block) => block.kind === 'copy').length, 2);
  });

  it('splits local bytes at the local block cap', async () => {
    const entries = [
      { name: 'a.txt', content: Buffer.from('x') },
      { name: 'b.txt', content: Buffer.from('y') },
    ];

    const { plan } = await assertArchive(entries, {
      maxLocalBlockSize: 1024,
    });
    const localBlocks = plan.filter((block) => block.kind === 'local');
    assert.ok(localBlocks.length > 3);
    for (const block of localBlocks) {
      assert.ok(block.bytes.length <= 1024);
    }
    assert.equal(MAX_LOCAL_BLOCK_SIZE, 4 * 1024 * 1024);
  });

  it('splits source copies at blockSize', async () => {
    const content = Buffer.from('0123456789');
    const { plan } = await assertArchive(
      [{ name: 'split.bin', content }],
      { blockSize: 4 },
    );

    const copies = plan.filter((block) => block.kind === 'copy');
    assert.deepEqual(
      copies.map((block) => [block.offset, block.count]),
      [
        [0, 4],
        [4, 4],
        [8, 2],
      ],
    );
  });

  it('carries source etag and versionId onto copy blocks', () => {
    const plan = buildBlockPlan([
      {
        name: 'pinned.bin',
        size: 5,
        updated: FIXED_MTIME,
        etag: '"e1"',
        versionId: 'v1',
      },
    ]);

    const copy = plan.find((block) => block.kind === 'copy');
    assert.ok(copy);
    if (copy && copy.kind === 'copy') {
      assert.equal(copy.etag, '"e1"');
      assert.equal(copy.versionId, 'v1');
    }
  });

  it('validates blockSize and maxLocalBlockSize', () => {
    assert.throws(() => buildBlockPlan([], { blockSize: 0 }), RangeError);
    assert.throws(() => buildBlockPlan([], { blockSize: 1.5 }), RangeError);
    assert.throws(
      () => buildBlockPlan([], { maxLocalBlockSize: 0 }),
      RangeError,
    );
  });
});

describe('block IDs', () => {
  it('allocates fixed-width base64 IDs deterministically', () => {
    const files = [
      { name: 'a.txt', size: 1, updated: FIXED_MTIME },
      { name: 'b'.repeat(100), size: 5, updated: FIXED_MTIME },
    ];
    const plan = buildBlockPlan(files, { blockSize: 2 });
    const ids = plan.map((block) => block.blockId);

    assert.ok(ids.length > 3);
    assert.equal(new Set(ids).size, ids.length);

    for (const id of ids) {
      assert.equal(id.length, 16);
      assert.match(id, /^[A-Za-z0-9+/]{16}$/);
      const raw = Buffer.from(id, 'base64');
      assert.equal(raw.length, 12);
      assert.equal(raw.toString('base64'), id);
    }

    const again = buildBlockPlan(files, { blockSize: 2 }).map(
      (block) => block.blockId,
    );
    assert.deepEqual(again, ids);

    const localRaw = Buffer.from(makeBlockId(7, 'local'), 'base64');
    const copyRaw = Buffer.from(makeBlockId(7, 'copy'), 'base64');
    assert.equal(localRaw[0], 1);
    assert.equal(copyRaw[0], 2);
    assert.throws(() => makeBlockId(-1, 'local'), RangeError);
  });
});

describe('staging and commit order', () => {
  it('commits blocks in plan order even when staging completes out of order', async () => {
    const container = new FakeContainer();
    const entries = [
      { name: 'one.bin', content: Buffer.from('1111') },
      { name: 'two.bin', content: Buffer.from('2222') },
    ];
    const files = entriesToFiles(container, entries);
    const plan = buildBlockPlan(files, { blockSize: 2 });
    const localBlocks = plan.filter((block) => block.kind === 'local');
    assert.ok(localBlocks.length >= 2);

    // Delay the first block so other local blocks finish staging first.
    container.blockDelays.set(localBlocks[0].blockId, 25);

    await mapLimit(plan, plan.length, async (block) => {
      if (block.kind === 'local') {
        await stageLocalBlock(
          asContainer(container),
          'out.tar',
          block.blockId,
          block.bytes,
          { validation: false },
        );
      } else {
        await stageSourceRange(
          asContainer(container),
          'out.tar',
          block.blockId,
          container.getBlobClient(block.blobName).url,
          block.offset,
          block.count,
        );
      }
    });

    await commitBlocks(
      asContainer(container),
      'out.tar',
      plan.map((block) => block.blockId),
    );

    const plannedLocalIds = localBlocks.map((block) => block.blockId);
    const completedLocalIds = container.stageCalls.map((call) => call.blockId);
    assert.notDeepEqual(completedLocalIds, plannedLocalIds);
    assert.deepEqual(
      container.commitCalls[0].blockIds,
      plan.map((block) => block.blockId),
    );

    const actual = await container
      .getBlockBlobClient('out.tar')
      .downloadToBuffer();
    assert.ok(actual.equals(expectedArchive(entries)));
  });

  it('sends transactionalContentMD5 for local blocks when validation is enabled', async () => {
    const container = new FakeContainer();
    const bytes = Buffer.from('local block bytes');

    await stageLocalBlock(
      asContainer(container),
      'out.tar',
      'block-a',
      bytes,
    );

    const call = container.stageCalls[0];
    assert.equal(call.blockId, 'block-a');
    assert.equal(call.contentLength, bytes.length);
    const options = /** @type {any} */ (call.options);
    assert.deepEqual(
      options.transactionalContentMD5,
      createHash('md5').update(bytes).digest(),
    );
  });

  it('omits transactionalContentMD5 when validation is disabled', async () => {
    const container = new FakeContainer();
    const bytes = Buffer.from('local block bytes');

    await stageLocalBlock(
      asContainer(container),
      'out.tar',
      'block-a',
      bytes,
      { validation: false },
    );

    const call = container.stageCalls[0];
    const options = /** @type {any} */ (call.options);
    assert.equal(options.transactionalContentMD5, undefined);
    assert.deepEqual(options, {});
  });
});
