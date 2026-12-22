// Verifies the published type declarations resolve and expose the public API.
// Run with `npm run test:types` after `npm run build:types`.
import {
  createTar,
  TarAzureError,
  ErrCode,
  type ErrCodeValue,
  type TarConcurrency,
  type TarFileSpec,
  type TarAzureConfig,
  type TarResult,
} from 'azure-tar';
import type { ContainerClient } from '@azure/storage-blob';

const container = null as unknown as ContainerClient;

const concurrency: TarConcurrency = { metadata: 8, uploads: 4, copies: 2 };
const spec: TarFileSpec = { name: 'a/b.txt', size: 3, mtime: new Date(0) };
const config: TarAzureConfig = {
  container,
  files: ['a/b.txt', spec],
  targetKey: 'archive.tar',
  blockSize: 1024 * 1024,
  sourceSasTtlMs: 60 * 60 * 1000,
  signal: new AbortController().signal,
  concurrency,
};

const code: ErrCodeValue = ErrCode.INVALID_SIZE;
const error = new TarAzureError('boom', {
  code: ErrCode.INVALID_CONFIG,
  detail: { cause: 'test' },
});
const detail: Record<string, unknown> = error.detail;

export async function smoke(): Promise<string> {
  const result: TarResult = await createTar(config);
  const { key, size, etag, lastModified, versionId } = result;
  return `${key}:${size}:${etag}:${lastModified.toISOString()}:${versionId ?? ''}:${code}:${detail.cause}`;
}
