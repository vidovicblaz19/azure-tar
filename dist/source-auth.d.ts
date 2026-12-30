export type AzureContainer = import('@azure/storage-blob').ContainerClient;
export type SourceAuthMode = 'shared-key' | 'token' | 'none';
/**
 * Classify how source-copy URLs must be authorized for a container client.
 *
 * @param {AzureContainer} container
 * @returns {SourceAuthMode}
 */
export declare function getSourceAuthMode(container: AzureContainer): SourceAuthMode;
/**
 * Acquire a bearer token for Azure source copy authorization.
 *
 * @param {import('@azure/core-auth').TokenCredential} credential
 * @param {AbortSignal} [signal]
 * @returns {Promise<import('@azure/core-auth').AccessToken>}
 */
export declare function getAccessToken(credential: import('@azure/core-auth').TokenCredential, signal?: AbortSignal): Promise<import('@azure/core-auth').AccessToken>;
