import { encodeHeader, encodeLongLinkHeader, pad512 } from '../src/tar.js';

export const FIXED_MTIME = new Date('2026-01-02T03:04:05Z');

/**
 * @typedef {object} TestEntry
 * @property {string} name
 * @property {Buffer} content
 * @property {Date} [mtime]
 */

/**
 * @param {unknown} container
 * @returns {any}
 */
export function asContainer(container) {
  return container;
}

/**
 * @param {TestEntry[]} entries
 * @returns {Buffer}
 */
export function expectedArchive(entries) {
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
 * @param {import('./fake-azure.js').FakeContainer} container
 * @param {TestEntry[]} entries
 */
export function seedBlobs(container, entries) {
  for (const entry of entries) {
    container.setBlob(entry.name, entry.content, {
      lastModified: entry.mtime ?? FIXED_MTIME,
    });
  }
}

/**
 * @param {Buffer} header
 * @returns {number}
 */
export function readTarSize(header) {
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
