/**
 * @typedef {object} TarEntry
 * @property {string}  name       - file path in archive
 * @property {number}  size       - file size in bytes
 * @property {number}  [mode]     - unix permissions (default 0o644)
 * @property {Date}    [mtime]    - modification time (default now)
 * @property {number}  [uid]      - owner uid (default 0)
 * @property {number}  [gid]      - owner gid (default 0)
 * @property {string}  [uname]    - owner name (default "")
 * @property {string}  [gname]    - group name (default "")
 * @property {string}  [typeflag] - '0'=file, '5'=dir (default '0')
 */
/**
 * @typedef {object} EncodeHeaderOptions
 * @property {boolean} [largeFileSupport] - Use GNU base-256 for entries >= 8 GiB (default true; requires a reader that supports the GNU extension)
 */
/**
 * Create a 512-byte tar header block for a file entry.
 *
 * @param {TarEntry} entry
 * @param {EncodeHeaderOptions} [opts]
 * @returns {Buffer}
 */
export function encodeHeader(entry: TarEntry, opts?: EncodeHeaderOptions): Buffer;
/**
 * Round size up to the next 512-byte boundary.
 *
 * @param {number} size
 * @returns {number}
 */
export function pad512(size: number): number;
/**
 * Create a 512-byte GNU tar LongLink header (typeflag 'L') for
 * filenames longer than 100 bytes. The body (pathname + NUL,
 * padded to 512) must follow as a separate tar record.
 *
 * @param {string} path - the full file path (> 99 chars)
 * @returns {Buffer}
 */
export function encodeLongLinkHeader(path: string): Buffer;
/**
 * Decompose a number into power-of-2 components (descending).
 * Returns an empty array for 0.
 *
 * @param {number} n - value to decompose (0–1023)
 * @returns {number[]}
 */
export function decomposeBits(n: number): number[];
/**
 * Power-of-2 pad sizes used as building blocks. Any padding 0–511
 * can be assembled from these. End-of-archive is two pad/512 objects.
 * @type {number[]}
 */
export const PAD_SIZES: number[];
export type TarEntry = {
    /**
     * - file path in archive
     */
    name: string;
    /**
     * - file size in bytes
     */
    size: number;
    /**
     * - unix permissions (default 0o644)
     */
    mode?: number | undefined;
    /**
     * - modification time (default now)
     */
    mtime?: Date | undefined;
    /**
     * - owner uid (default 0)
     */
    uid?: number | undefined;
    /**
     * - owner gid (default 0)
     */
    gid?: number | undefined;
    /**
     * - owner name (default "")
     */
    uname?: string | undefined;
    /**
     * - group name (default "")
     */
    gname?: string | undefined;
    /**
     * - '0'=file, '5'=dir (default '0')
     */
    typeflag?: string | undefined;
};
export type EncodeHeaderOptions = {
    /**
     * - Use GNU base-256 for entries >= 8 GiB (default true; requires a reader that supports the GNU extension)
     */
    largeFileSupport?: boolean | undefined;
};
