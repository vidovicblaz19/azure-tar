import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encodeHeader, encodeLongLinkHeader, pad512 } from '../src/tar.js';
import { resolveConfig, DEFAULT_BLOCK_SIZE, MAX_BLOCK_SIZE } from '../src/config.js';
import { TarAzureError, ErrCode } from '../src/errors.js';
import { DEFAULT_CONCURRENCY } from '../src/concurrency.js';

const GIB = 1024 ** 3;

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

  const octal = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
  return parseInt(octal, 8);
}

/**
 * @param {Buffer} header
 */
function assertValidChecksum(header) {
  let sum = 8 * 0x20;
  for (let i = 0; i < 148; i++) sum += header[i];
  for (let i = 156; i < 512; i++) sum += header[i];

  const cksum = header.subarray(148, 156).toString('utf8').replace(/\0.*$/, '').trim();
  assert.equal(sum, parseInt(cksum, 8));
}

describe('encodeHeader', () => {
  it('creates a 512-byte buffer', () => {
    const h = encodeHeader({ name: 'hello.txt', size: 11 });
    assert.equal(h.length, 512);
  });

  it('sets the file name', () => {
    const h = encodeHeader({ name: 'hello.txt', size: 11 });
    const name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    assert.equal(name, 'hello.txt');
  });

  it('sets the file size as octal', () => {
    const h = encodeHeader({ name: 'f', size: 11 });
    const sizeStr = h.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    assert.equal(parseInt(sizeStr, 8), 11);
  });

  it('has a valid checksum', () => {
    const h = encodeHeader({ name: 'x', size: 0, mtime: new Date(0) });
    const cksumStr = h.subarray(148, 156).toString('utf8').replace(/\0.*$/, '').trim();
    const expectedCksum = parseInt(cksumStr, 8);

    let sum = 8 * 0x20;
    for (let i = 0; i < 148; i++) sum += h[i];
    for (let i = 156; i < 512; i++) sum += h[i];
    assert.equal(sum, expectedCksum);
  });

  it('uses ustar magic', () => {
    const h = encodeHeader({ name: 'a', size: 0 });
    const magic = h.subarray(257, 263).toString('utf8');
    assert.equal(magic, 'ustar\0');
  });

  it('defaults mode to 0o644', () => {
    const h = encodeHeader({ name: 'a', size: 0 });
    const mode = h.subarray(100, 108).toString('utf8').replace(/\0.*$/, '').trim();
    assert.equal(parseInt(mode, 8), 0o644);
  });

  it('accepts custom mode', () => {
    const h = encodeHeader({ name: 'a', size: 0, mode: 0o755 });
    const mode = h.subarray(100, 108).toString('utf8').replace(/\0.*$/, '').trim();
    assert.equal(parseInt(mode, 8), 0o755);
  });
});

describe('encodeHeader large files', () => {
  it('uses octal below 8 GiB', () => {
    const h = encodeHeader({ name: 'big', size: 8 * GIB - 1, mtime: new Date(0) });

    assert.notEqual(h[124], 0x80);
    assert.equal(readSize(h), 8 * GIB - 1);
    assertValidChecksum(h);
  });

  it('uses GNU base-256 for entries of 8 GiB and above by default', () => {
    for (const size of [8 * GIB, 9 * GIB, 5 * 1024 * GIB]) {
      const h = encodeHeader({ name: 'big', size, mtime: new Date(0) });

      assert.equal(h[124], 0x80);
      assert.equal(readSize(h), size);
      assertValidChecksum(h);
    }
  });

  it('rejects large entries when largeFileSupport is disabled', () => {
    assert.doesNotThrow(() =>
      encodeHeader({ name: 'big', size: 8 * GIB - 1 }, { largeFileSupport: false }),
    );
    assert.throws(
      () => encodeHeader({ name: 'big', size: 8 * GIB }, { largeFileSupport: false }),
      (err) => err instanceof TarAzureError && err.code === ErrCode.FILE_TOO_LARGE,
    );
  });

  it('rejects invalid sizes', () => {
    for (const size of [-1, 1.5, Number.NaN]) {
      assert.throws(
        () => encodeHeader({ name: 'bad', size }),
        (err) => err instanceof TarAzureError && err.code === ErrCode.INVALID_SIZE,
      );
    }
  });
});

describe('encodeLongLinkHeader', () => {
  it('uses the UTF-8 byte length for the body size', () => {
    const path = 'é'.repeat(60);
    const h = encodeLongLinkHeader(path);

    assert.equal(h[156], 'L'.charCodeAt(0));
    assert.equal(readSize(h), Buffer.byteLength(path, 'utf8') + 1);
    assertValidChecksum(h);
  });
});

describe('resolveConfig defaults', () => {
  it('defaults workPrefix, blockSize, validation, and largeFileSupport', () => {
    const cfg = resolveConfig(
      /** @type {any} */ ({ container: {}, files: [], targetKey: 'archive.tar' }),
    );

    assert.equal(cfg.workPrefix, 'tmp/azure-tar/');
    assert.equal(cfg.blockSize, DEFAULT_BLOCK_SIZE);
    assert.equal(cfg.blockSize, 256 * 1024 * 1024);
    assert.equal(cfg.lowMemory, false);
    assert.equal(cfg.validation, true);
    assert.equal(cfg.largeFileSupport, true);
    assert.equal('padPrefix' in cfg, false);
  });

  it('defaults and overrides largeFileSupport', () => {
    const cfg = resolveConfig(
      /** @type {any} */ ({ container: {}, files: [], targetKey: 'archive.tar' }),
    );
    assert.equal(cfg.largeFileSupport, true);

    const disabled = resolveConfig(
      /** @type {any} */ ({
        container: {},
        files: [],
        targetKey: 'archive.tar',
        largeFileSupport: false,
      }),
    );
    assert.equal(disabled.largeFileSupport, false);
  });
});

describe('resolveConfig validation', () => {
  /**
   * @param {Record<string, unknown>} overrides
   * @param {string} [field]
   */
  function expectInvalid(overrides, field) {
    const opts = {
      container: {},
      files: [],
      targetKey: 'archive.tar',
      ...overrides,
    };

    assert.throws(
      () => resolveConfig(/** @type {any} */ (opts)),
      (err) => {
        assert.ok(err instanceof TarAzureError, 'expected a TarAzureError');
        assert.equal(err.code, ErrCode.INVALID_CONFIG);
        if (field !== undefined) assert.equal(err.detail.field, field);
        return true;
      },
    );
  }

  it('reports all missing required fields', () => {
    assert.throws(
      () => resolveConfig(/** @type {any} */ ({})),
      (err) => {
        assert.ok(err instanceof TarAzureError);
        assert.equal(err.code, ErrCode.INVALID_CONFIG);
        assert.deepEqual(err.detail.missing, ['container', 'files', 'targetKey']);
        return true;
      },
    );
  });

  it('rejects a non-string or empty targetKey', () => {
    expectInvalid({ targetKey: '' }, 'targetKey');
    expectInvalid({ targetKey: 42 }, 'targetKey');
    expectInvalid({ targetKey: null }, 'targetKey');
  });

  it('rejects a non-array files value', () => {
    expectInvalid({ files: 'file.txt' }, 'files');
  });

  it('rejects non-string workPrefix', () => {
    expectInvalid({ workPrefix: 1 }, 'workPrefix');
    expectInvalid({ workPrefix: null }, 'workPrefix');
  });

  it('omits removed padPrefix from the resolved config', () => {
    const cfg = resolveConfig(
      /** @type {any} */ ({
        container: {},
        files: [],
        targetKey: 'archive.tar',
        padPrefix: 'pads/',
      }),
    );
    assert.equal('padPrefix' in cfg, false);
  });

  it('accepts valid blockSize values', () => {
    for (const blockSize of [1, 1024 * 1024, DEFAULT_BLOCK_SIZE, MAX_BLOCK_SIZE]) {
      const cfg = resolveConfig(
        /** @type {any} */ ({ container: {}, files: [], targetKey: 'archive.tar', blockSize }),
      );
      assert.equal(cfg.blockSize, blockSize);
    }
  });

  it('rejects invalid blockSize values', () => {
    for (const blockSize of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '1',
      null,
      MAX_BLOCK_SIZE + 1,
    ]) {
      expectInvalid({ blockSize }, 'blockSize');
    }
  });

  it('rejects invalid file entries', () => {
    expectInvalid({ files: [''] }, 'files[0]');
    expectInvalid({ files: [42] }, 'files[0]');
    expectInvalid({ files: [null] }, 'files[0]');
    expectInvalid({ files: [['nested']] }, 'files[0]');
  });

  it('rejects entries without a non-empty name', () => {
    expectInvalid({ files: [{ size: 1 }] }, 'files[0].name');
    expectInvalid({ files: [{ name: '' }] }, 'files[0].name');
    expectInvalid({ files: [{ name: 3 }] }, 'files[0].name');
  });

  it('rejects invalid sizes', () => {
    for (const size of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '1',
    ]) {
      expectInvalid({ files: [{ name: 'a', size }] }, 'files[0].size');
    }
  });

  it('rejects invalid mtimes', () => {
    expectInvalid({ files: [{ name: 'a', mtime: new Date('not-a-date') }] }, 'files[0].mtime');
    expectInvalid({ files: [{ name: 'a', mtime: '2026-01-01' }] }, 'files[0].mtime');
  });

  it('accepts valid file specs and prefixes', () => {
    const files = ['a.txt', { name: 'b.txt', size: 0, mtime: new Date(0) }];
    const cfg = resolveConfig(
      /** @type {any} */ ({
        container: {},
        files,
        targetKey: 'archive.tar',
        workPrefix: 'work',
      }),
    );

    assert.equal(cfg.targetKey, 'archive.tar');
    assert.deepEqual(cfg.files, files);
    assert.equal(cfg.workPrefix, 'work/');
  });

  it('resolves concurrency defaults, scalar, and per-phase values', () => {
    const base = { container: {}, files: [], targetKey: 'archive.tar' };

    assert.deepEqual(
      resolveConfig(/** @type {any} */ (base)).concurrency,
      { ...DEFAULT_CONCURRENCY },
    );
    assert.deepEqual(
      resolveConfig(/** @type {any} */ ({ ...base, concurrency: 4 })).concurrency,
      { metadata: 4, uploads: 4, copies: 4 },
    );
    assert.deepEqual(
      resolveConfig(
        /** @type {any} */ ({ ...base, concurrency: { metadata: 32, copies: 2 } }),
      ).concurrency,
      { metadata: 32, uploads: DEFAULT_CONCURRENCY.uploads, copies: 2 },
    );
  });

  it('rejects invalid concurrency values', () => {
    for (const concurrency of [0, -1, 1.5, '4', null, []]) {
      expectInvalid({ concurrency }, 'concurrency');
    }

    expectInvalid({ concurrency: { uploads: 0 } }, 'concurrency.uploads');
    expectInvalid({ concurrency: { metadata: -2 } }, 'concurrency.metadata');
    expectInvalid({ concurrency: { copies: 2.5 } }, 'concurrency.copies');
    expectInvalid({ concurrency: { metadata: '4' } }, 'concurrency.metadata');
    expectInvalid({ concurrency: { compose: 2 } }, 'concurrency.compose');
    expectInvalid({ concurrency: { parallel: 4 } }, 'concurrency.parallel');
  });
});

describe('pad512', () => {
  it('returns same number if already aligned', () => {
    assert.equal(pad512(512), 512);
    assert.equal(pad512(1024), 1024);
    assert.equal(pad512(0), 0);
  });

  it('rounds up to next 512 boundary', () => {
    assert.equal(pad512(1), 512);
    assert.equal(pad512(500), 512);
    assert.equal(pad512(513), 1024);
    assert.equal(pad512(1000), 1024);
  });

  it('handles sizes above the 32-bit boundary', () => {
    const gib = 1024 ** 3;

    assert.equal(pad512(2 * gib - 1), 2 * gib);
    assert.equal(pad512(2 * gib), 2 * gib);
    assert.equal(pad512(2 * gib + 1), 2 * gib + 512);
    assert.equal(pad512(3 * gib), 3 * gib);
    assert.equal(pad512(4 * gib), 4 * gib);
    assert.equal(pad512(5 * 1024 * gib), 5 * 1024 * gib);
  });
});
