import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StorageSharedKeyCredential } from '@azure/storage-blob';
import { FakeContainer } from './fake-azure.js';
import { SourceAccessProvider } from '../src/staging.js';
import { asContainer } from './helpers.js';

describe('SourceAccessProvider', () => {
  it('shares one cached bearer token across source blobs and refreshes near expiry', async () => {
    const container = new FakeContainer();
    let now = 1_000_000;
    let tokenCalls = 0;
    container.credential = {
      async getToken() {
        tokenCalls++;
        return {
          token: `token-${tokenCalls}`,
          expiresOnTimestamp: now + 60_000,
        };
      },
    };
    container.setBlob('a.txt', 'a');
    container.setBlob('b.txt', 'b');

    const provider = new SourceAccessProvider(asContainer(container), {
      now: () => now,
    });

    const [accessA, accessB] = await Promise.all([
      provider.getAccess({ blobName: 'a.txt' }),
      provider.getAccess({ blobName: 'b.txt' }),
    ]);
    assert.equal(tokenCalls, 1);
    assert.equal(accessA.sourceAuthorization?.value, 'token-1');
    assert.equal(accessB.sourceAuthorization?.value, 'token-1');

    // Still cached before the refresh window.
    now += 20_000;
    const cachedA = await provider.getAccess({ blobName: 'a.txt' });
    assert.equal(tokenCalls, 1);
    assert.equal(cachedA.sourceAuthorization?.value, 'token-1');

    // Past half-life of the 60s token: refresh once for all blobs.
    now += 20_000;
    const [refreshedA, refreshedB] = await Promise.all([
      provider.getAccess({ blobName: 'a.txt' }),
      provider.getAccess({ blobName: 'b.txt' }),
    ]);
    assert.equal(tokenCalls, 2);
    assert.equal(refreshedA.sourceAuthorization?.value, 'token-2');
    assert.equal(refreshedB.sourceAuthorization?.value, 'token-2');
  });

  it('refreshes shared-key SAS URLs near expiry', async () => {
    const container = new FakeContainer();
    let now = 5_000_000;
    container.credential = new StorageSharedKeyCredential(
      'devstoreaccount1',
      'dGVzdC1rZXk=',
    );
    container.setBlob('source.txt', 'source');

    const provider = new SourceAccessProvider(asContainer(container), {
      sasTtlMs: 1000,
      now: () => now,
    });

    const first = await provider.getAccess({ blobName: 'source.txt' });
    assert.match(first.sourceUrl, /sig=fake-sig/);
    assert.equal(container.sasCalls.length, 1);

    // Refresh window for a 1s SAS is 500ms; still cached at 400ms.
    now += 400;
    await provider.getAccess({ blobName: 'source.txt' });
    assert.equal(container.sasCalls.length, 1);

    now += 200;
    await provider.getAccess({ blobName: 'source.txt' });
    assert.equal(container.sasCalls.length, 2);
  });

  it('shares one in-flight SAS lookup for concurrent accesses to the same blob', async () => {
    const container = new FakeContainer();
    container.credential = new StorageSharedKeyCredential(
      'devstoreaccount1',
      'dGVzdC1rZXk=',
    );
    container.setBlob('source.txt', 'source');

    const provider = new SourceAccessProvider(asContainer(container), {
      now: () => 1_000_000,
    });

    const [first, second] = await Promise.all([
      provider.getAccess({ blobName: 'source.txt' }),
      provider.getAccess({ blobName: 'source.txt' }),
    ]);

    assert.equal(first, second);
    assert.equal(container.sasCalls.length, 1);
  });

  it('returns plain blob URLs and caches them for anonymous/public clients', async () => {
    const container = new FakeContainer();
    container.setBlob('public.txt', 'payload');
    const provider = new SourceAccessProvider(asContainer(container));

    const first = await provider.getAccess({ blobName: 'public.txt' });
    const second = await provider.getAccess({ blobName: 'public.txt' });

    assert.equal(
      first.sourceUrl,
      'https://fake.blob.core.windows.net/test-container/public.txt',
    );
    assert.equal(first.sourceAuthorization, undefined);
    assert.equal(second, first);
    assert.equal(container.sasCalls.length, 0);
  });
});
