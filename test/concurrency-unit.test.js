import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mapLimit,
  DEFAULT_CONCURRENCY,
  METADATA_CONCURRENCY,
  UPLOADS_CONCURRENCY,
  COPIES_CONCURRENCY,
} from '../src/concurrency.js';

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('concurrency defaults', () => {
  it('exports Azure phase defaults', () => {
    assert.equal(METADATA_CONCURRENCY, 16);
    assert.equal(UPLOADS_CONCURRENCY, 8);
    assert.equal(COPIES_CONCURRENCY, 8);
    assert.deepEqual(DEFAULT_CONCURRENCY, {
      metadata: 16,
      uploads: 8,
      copies: 8,
    });
  });
});

describe('mapLimit', () => {
  it('preserves input order and bounds concurrency', async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    const result = await mapLimit([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3, async (n) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await tick();
      inFlight--;
      return n * 2;
    });

    assert.deepEqual(result, [2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
    assert.equal(maxInFlight, 3);
  });

  it('stops dispatching after a failure and waits for in-flight work', async () => {
    let started = 0;
    let inFlight = 0;

    await assert.rejects(
      mapLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
        started++;
        inFlight++;
        try {
          await tick();
          if (n === 2) throw new Error('boom');
          return n;
        } finally {
          inFlight--;
        }
      }),
      /boom/,
    );

    assert.ok(started < 6, `expected dispatch to stop early, started ${started}`);
    assert.equal(inFlight, 0, 'in-flight work should settle before rejecting');
  });

  it('returns an empty array without invoking the callback', async () => {
    let calls = 0;
    const result = await mapLimit([], 4, async () => {
      calls++;
      return 1;
    });

    assert.deepEqual(result, []);
    assert.equal(calls, 0);
  });

  it('rejects a non-positive limit', async () => {
    await assert.rejects(mapLimit([1], 0, async () => 1), RangeError);
    await assert.rejects(mapLimit([1], 1.5, async () => 1), RangeError);
  });
});
