import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  storage,
  container,
  CONTAINER,
  createContainer,
  uploadBlob,
  downloadBlob,
  deleteBlob,
  deleteBlobsWithPrefix,
} from './setup.js';

describe('Azurite test infrastructure smoke', () => {
  before(async () => {
    await createContainer();
    await deleteBlobsWithPrefix('smoke/');
  });

  after(async () => {
    await deleteBlobsWithPrefix('smoke/');
  });

  it('creates a container and lists it through the service client', async () => {
    assert.equal(await container.exists(), true);

    const names = [];
    for await (const item of storage.listContainers()) {
      names.push(item.name);
    }
    assert.ok(names.includes(CONTAINER));
  });

  it('uploads, lists, downloads, and deletes a blob', async () => {
    const name = 'smoke/hello.txt';
    const content = Buffer.from('hello azure\n');

    await uploadBlob(name, content);

    const listed = [];
    for await (const blob of container.listBlobsFlat({ prefix: 'smoke/' })) {
      listed.push(blob.name);
    }
    assert.deepEqual(listed, [name]);

    assert.deepEqual(await downloadBlob(name), content);

    await deleteBlob(name);
    assert.equal(await container.getBlockBlobClient(name).exists(), false);
  });
});
