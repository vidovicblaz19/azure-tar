import {
  StorageOAuthScopes,
  StorageSharedKeyCredential,
} from '@azure/storage-blob';
import { TarAzureError } from './errors.js';

/**
 * @typedef {import('@azure/storage-blob').ContainerClient} AzureContainer
 */

/** @typedef {'shared-key' | 'token' | 'none'} SourceAuthMode */

/**
 * Detect a shared-key credential without relying only on `instanceof`, so
 * consumers with a duplicate copy of `@azure/storage-blob` still get SAS URLs.
 *
 * @param {unknown} credential
 * @returns {boolean}
 */
function isSharedKeyCredential(credential) {
  if (!credential || typeof credential !== 'object') return false;
  if (credential instanceof StorageSharedKeyCredential) return true;
  const candidate = /** @type {Record<string, unknown>} */ (credential);
  return (
    typeof candidate.accountName === 'string' &&
    typeof candidate.computeHMACSHA256 === 'function'
  );
}

/**
 * Classify how source-copy URLs must be authorized for a container client.
 *
 * @param {AzureContainer} container
 * @returns {SourceAuthMode}
 */
export function getSourceAuthMode(container) {
  const credential = container.credential;
  if (isSharedKeyCredential(credential)) return 'shared-key';
  if (
    credential &&
    typeof (/** @type {any} */ (credential).getToken) === 'function'
  ) {
    return 'token';
  }
  return 'none';
}

/**
 * Acquire a bearer token for Azure source copy authorization.
 *
 * @param {import('@azure/core-auth').TokenCredential} credential
 * @param {AbortSignal} [signal]
 * @returns {Promise<import('@azure/core-auth').AccessToken>}
 */
export async function getAccessToken(credential, signal) {
  const token = await credential.getToken(
    StorageOAuthScopes,
    signal ? { abortSignal: signal } : undefined,
  );
  if (!token || !token.token) {
    throw new TarAzureError(
      'Failed to acquire an access token for Azure source copy authorization.',
      { detail: { reason: 'empty-token' } },
    );
  }
  return token;
}
