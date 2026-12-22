/**
 * @typedef {object} FakeBlobMetadata
 * @property {number}     [contentLength]
 * @property {Date}       [lastModified]
 * @property {string}     [etag]
 * @property {Uint8Array} [contentMD5]
 * @property {string}     [versionId]
 * @property {string}     [accessTier]
 */

/**
 * @typedef {FakeBlobMetadata & {
 *   contentLength: number,
 *   lastModified: Date,
 *   etag: string
 * }} FakeBlobProperties
 */

/**
 * @typedef {{ kind: 'local', data: Buffer }} FakeLocalBlock
 * @typedef {{ kind: 'copy', sourceURL: string, offset: number, count: number | undefined }} FakeCopyBlock
 * @typedef {FakeLocalBlock | FakeCopyBlock} FakeStagedBlock
 */

/** @typedef {'metadata' | 'uploads' | 'copies'} FakePhase */

/**
 * @typedef {object} FakeFailureHooks
 * @property {(blobName: string) => Error | undefined} [getProperties]
 * @property {(blobName: string, blockId: string) => Error | undefined} [stageBlock]
 * @property {(blobName: string, blockId: string, sourceURL: string) => Error | undefined} [stageBlockFromURL]
 * @property {(blobName: string) => Error | undefined} [commitBlockList]
 */

/** @type {FakePhase[]} */
const PHASES = ['metadata', 'uploads', 'copies'];

export class FakeBlobClient {
  /**
   * @param {FakeContainer} container
   * @param {string} name
   */
  constructor(container, name) {
    this.container = container;
    this.name = name;
    this.url = `${container.url}/${name
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`;
    /** @type {string | undefined} */
    this.versionId = undefined;
  }

  /**
   * @param {string} versionId
   * @returns {FakeBlobClient}
   */
  withVersion(versionId) {
    const client = new FakeBlobClient(this.container, this.name);
    client.versionId = versionId;
    const sep = this.url.includes('?') ? '&' : '?';
    client.url = `${this.url}${sep}versionid=${encodeURIComponent(versionId)}`;
    return client;
  }

  async getProperties() {
    return this.container.track('metadata', async () => {
      const failure = this.container.failureHooks.getProperties?.(this.name);
      if (failure) throw failure;
      this.container.metadataCalls.push(this.name);
      const entry = this.container.blobs.get(this.name);
      if (!entry) {
        const err = /** @type {Error & { code?: string, statusCode?: number }} */ (
          new Error(`Blob not found: ${this.name}`)
        );
        err.code = 'BlobNotFound';
        err.statusCode = 404;
        throw err;
      }
      return this.container.propertiesFor(this.name, entry);
    });
  }

  /**
   * @param {Record<string, unknown>} options
   * @returns {Promise<string>}
   */
  async generateSasUrl(options) {
    this.container.sasCalls.push({
      name: this.name,
      options,
      versionId: this.versionId,
    });
    const sep = this.url.includes('?') ? '&' : '?';
    return `${this.url}${sep}sv=fake&sig=fake-sig`;
  }

  /**
   * @param {string} blockId
   * @param {string | Buffer | Uint8Array} body
   * @param {number} contentLength
   * @param {unknown} [options]
   */
  async stageBlock(blockId, body, contentLength, options) {
    return this.container.track('uploads', async () => {
      await this.container.waitForBlock(blockId);
      const failure = this.container.failureHooks.stageBlock?.(
        this.name,
        blockId,
      );
      if (failure) throw failure;
      const data =
        typeof body === 'string'
          ? Buffer.from(body)
          : Buffer.isBuffer(body)
            ? Buffer.from(body)
            : Buffer.from(body);
      this.container.stageCalls.push({
        name: this.name,
        blockId,
        data,
        contentLength,
        options,
      });
      this.container.stagedBlocksFor(this.name).set(blockId, {
        kind: 'local',
        data,
      });
      return { blockId };
    });
  }

  /**
   * @param {string} blockId
   * @param {string} sourceURL
   * @param {number} [offset]
   * @param {number} [count]
   * @param {unknown} [options]
   */
  async stageBlockFromURL(blockId, sourceURL, offset = 0, count, options) {
    return this.container.track('copies', async () => {
      await this.container.waitForBlock(blockId);
      const failure = this.container.failureHooks.stageBlockFromURL?.(
        this.name,
        blockId,
        sourceURL,
      );
      if (failure) throw failure;
      this.container.copyCalls.push({
        name: this.name,
        blockId,
        sourceURL,
        offset,
        count,
        options,
      });
      this.container.stagedBlocksFor(this.name).set(blockId, {
        kind: 'copy',
        sourceURL,
        offset,
        count,
      });
      return { blockId };
    });
  }

  /**
   * @param {string[]} blockIds
   * @param {unknown} [options]
   */
  async commitBlockList(blockIds, options) {
    const failure = this.container.failureHooks.commitBlockList?.(this.name);
    if (failure) throw failure;
    const staged = this.container.stagedBlocks.get(this.name);
    if (!staged) {
      throw new Error(`No staged blocks for ${this.name}`);
    }

    const parts = blockIds.map((blockId) => {
      const block = staged.get(blockId);
      if (!block) {
        throw new Error(`Missing staged block ${blockId} for ${this.name}`);
      }
      if (block.kind === 'local') {
        return block.data;
      }

      const sourceName = this.container.blobNameFromURL(block.sourceURL);
      const sourceData = this.container.blobs.get(sourceName);
      if (!sourceData) {
        throw new Error(`Missing copy source: ${sourceName}`);
      }
      const offset = block.offset;
      const end =
        block.count === undefined ? sourceData.length : offset + block.count;
      if (offset < 0 || end > sourceData.length || end < offset) {
        throw new RangeError(
          `Invalid copy range ${offset}..${end} for ${sourceName} (${sourceData.length} bytes)`,
        );
      }
      return sourceData.subarray(offset, end);
    });

    const data = Buffer.concat(parts);
    this.container.blobs.set(this.name, data);
    this.container.properties.delete(this.name);
    this.container.stagedBlocks.delete(this.name);
    this.container.commitCalls.push({
      name: this.name,
      blockIds: [...blockIds],
      options,
    });

    return {
      etag: '"fake-etag"',
      lastModified: this.container.updated,
    };
  }

  /**
   * @param {string | Buffer | Uint8Array} data
   * @param {unknown} [options]
   */
  async uploadData(data, options) {
    const buf =
      typeof data === 'string'
        ? Buffer.from(data)
        : Buffer.isBuffer(data)
          ? Buffer.from(data)
          : Buffer.from(data);
    this.container.blobs.set(this.name, buf);
    this.container.properties.delete(this.name);
    this.container.uploadCalls.push({ name: this.name, options });
    return { etag: '"fake-etag"' };
  }

  async downloadToBuffer() {
    this.container.downloadCalls.push(this.name);
    const data = this.container.blobs.get(this.name);
    if (!data) throw new Error(`Blob not found: ${this.name}`);
    return Buffer.from(data);
  }

  async exists() {
    return this.container.blobs.has(this.name);
  }

  async deleteIfExists() {
    this.container.deleteInFlight++;
    this.container.maxDeleteInFlight = Math.max(
      this.container.maxDeleteInFlight,
      this.container.deleteInFlight,
    );
    await new Promise((resolve) => setImmediate(resolve));
    try {
      const existedBlob = this.container.blobs.delete(this.name);
      const existedStaged = this.container.stagedBlocks.delete(this.name);
      this.container.properties.delete(this.name);
      this.container.deleteCalls.push(this.name);
      return { succeeded: existedBlob || existedStaged };
    } finally {
      this.container.deleteInFlight--;
    }
  }
}

export class FakeContainer {
  constructor() {
    this.name = 'test-container';
    this.url = `https://fake.blob.core.windows.net/${this.name}`;
    /** @type {Map<string, Buffer>} */
    this.blobs = new Map();
    /** @type {Map<string, FakeBlobMetadata>} */
    this.properties = new Map();
    /** @type {Map<string, Map<string, FakeStagedBlock>>} */
    this.stagedBlocks = new Map();
    /** @type {Array<{ name: string, blockId: string, data: Buffer, contentLength: number, options: unknown }>} */
    this.stageCalls = [];
    /** @type {Array<{ name: string, blockId: string, sourceURL: string, offset: number, count: number | undefined, options: unknown }>} */
    this.copyCalls = [];
    /** @type {Array<{ name: string, blockIds: string[], options: unknown }>} */
    this.commitCalls = [];
    /** @type {Array<{ name: string, options: unknown }>} */
    this.uploadCalls = [];
    /** @type {Array<{ name: string, options: Record<string, unknown>, versionId: string | undefined }>} */
    this.sasCalls = [];
    /** @type {string[]} */
    this.deleteCalls = [];
    /** @type {string[]} */
    this.downloadCalls = [];
    /** @type {string[]} */
    this.metadataCalls = [];
    /** @type {Map<string, number>} */
    this.blockDelays = new Map();
    /** @type {FakeFailureHooks} */
    this.failureHooks = {};
    this.deleteInFlight = 0;
    this.maxDeleteInFlight = 0;
    this.updated = new Date('2026-01-01T00:00:00Z');
    /** @type {Record<FakePhase, number>} */
    this.inFlight = { metadata: 0, uploads: 0, copies: 0 };
    /** @type {Record<FakePhase, number>} */
    this.maxInFlight = { metadata: 0, uploads: 0, copies: 0 };
    /** @type {import('@azure/storage-blob').StorageSharedKeyCredential | import('@azure/storage-blob').AnonymousCredential | import('@azure/core-auth').TokenCredential | undefined} */
    this.credential = undefined;
  }

  /**
   * @param {string} name
   * @param {string | Buffer} content
   * @param {FakeBlobMetadata} [props]
   */
  setBlob(name, content, props = {}) {
    const data =
      typeof content === 'string' ? Buffer.from(content) : Buffer.from(content);
    this.blobs.set(name, data);
    this.properties.set(name, { ...props });
  }

  /**
   * @param {string} name
   * @param {FakeBlobMetadata} props
   */
  setBlobProperties(name, props) {
    this.properties.set(name, {
      ...(this.properties.get(name) ?? {}),
      ...props,
    });
  }

  /**
   * @param {string} name
   * @param {Buffer} data
   * @returns {FakeBlobProperties}
   */
  propertiesFor(name, data) {
    const overrides = this.properties.get(name) ?? {};
    return /** @type {FakeBlobProperties} */ ({
      contentLength: data.length,
      lastModified: this.updated,
      etag: '"fake-etag"',
      ...overrides,
    });
  }

  /**
   * @param {string} name
   * @returns {FakeBlobClient}
   */
  getBlobClient(name) {
    return new FakeBlobClient(this, name);
  }

  /**
   * @param {string} name
   * @returns {FakeBlobClient}
   */
  getBlockBlobClient(name) {
    return new FakeBlobClient(this, name);
  }

  /**
   * @param {string} name
   * @returns {Map<string, FakeStagedBlock>}
   */
  stagedBlocksFor(name) {
    let blocks = this.stagedBlocks.get(name);
    if (!blocks) {
      blocks = new Map();
      this.stagedBlocks.set(name, blocks);
    }
    return blocks;
  }

  /**
   * @param {string} sourceURL
   * @returns {string}
   */
  blobNameFromURL(sourceURL) {
    const url = new URL(sourceURL);
    const decoded = decodeURIComponent(url.pathname);
    const marker = `/${this.name}/`;
    const index = decoded.indexOf(marker);
    if (index === -1) {
      throw new Error(`Unexpected blob URL for container ${this.name}`);
    }
    return decoded.slice(index + marker.length);
  }

  /**
   * @param {string} blockId
   * @returns {Promise<void>}
   */
  async waitForBlock(blockId) {
    const delay = this.blockDelays.get(blockId) ?? 0;
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  /**
   * @template T
   * @param {FakePhase} kind
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async track(kind, fn) {
    this.inFlight[kind]++;
    this.maxInFlight[kind] = Math.max(
      this.maxInFlight[kind],
      this.inFlight[kind],
    );
    await new Promise((resolve) => setImmediate(resolve));
    try {
      return await fn();
    } finally {
      this.inFlight[kind]--;
    }
  }

  resetConcurrencyTracking() {
    for (const phase of PHASES) {
      this.inFlight[phase] = 0;
      this.maxInFlight[phase] = 0;
    }
  }
}
