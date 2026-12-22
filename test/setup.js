import { BlobServiceClient } from '@azure/storage-blob';

/** Well-known Azurite development account. */
const AZURITE_ACCOUNT_NAME = 'devstoreaccount1';
const AZURITE_ACCOUNT_KEY =
  'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==';

const DEFAULT_CONNECTION_STRING =
  `DefaultEndpointsProtocol=http;AccountName=${AZURITE_ACCOUNT_NAME};` +
  `AccountKey=${AZURITE_ACCOUNT_KEY};` +
  `BlobEndpoint=http://127.0.0.1:10000/${AZURITE_ACCOUNT_NAME};`;

const connectionString =
  process.env.AZURE_STORAGE_CONNECTION_STRING || DEFAULT_CONNECTION_STRING;

const storage = BlobServiceClient.fromConnectionString(connectionString);
const CONTAINER = process.env.AZURE_STORAGE_CONTAINER || 'test-container';
const container = storage.getContainerClient(CONTAINER);

/**
 * Create the test container if it does not already exist.
 *
 * @param {string} [name]
 * @returns {Promise<void>}
 */
export async function createContainer(name = CONTAINER) {
  await storage.getContainerClient(name).createIfNotExists();
}

/**
 * Delete the test container if it exists.
 *
 * @param {string} [name]
 * @returns {Promise<void>}
 */
export async function deleteContainer(name = CONTAINER) {
  await storage.getContainerClient(name).deleteIfExists();
}

/**
 * Upload a blob to the test container, creating the container if needed.
 *
 * @param {string} name
 * @param {string | Buffer} content
 * @param {string} [containerName]
 * @returns {Promise<void>}
 */
export async function uploadBlob(name, content, containerName = CONTAINER) {
  await createContainer(containerName);
  const data = typeof content === 'string' ? Buffer.from(content) : content;
  await storage.getContainerClient(containerName).getBlockBlobClient(name).uploadData(data);
}

/**
 * Download a blob from the test container as a Buffer.
 *
 * @param {string} name
 * @param {string} [containerName]
 * @returns {Promise<Buffer>}
 */
export async function downloadBlob(name, containerName = CONTAINER) {
  return storage.getContainerClient(containerName).getBlockBlobClient(name).downloadToBuffer();
}

/**
 * Delete a blob from the test container if it exists.
 *
 * @param {string} name
 * @param {string} [containerName]
 * @returns {Promise<void>}
 */
export async function deleteBlob(name, containerName = CONTAINER) {
  await storage.getContainerClient(containerName).getBlockBlobClient(name).deleteIfExists();
}

/**
 * Delete every blob matching a prefix in the test container.
 *
 * @param {string} prefix
 * @param {string} [containerName]
 * @returns {Promise<void>}
 */
export async function deleteBlobsWithPrefix(prefix, containerName = CONTAINER) {
  const client = storage.getContainerClient(containerName);
  for await (const blob of client.listBlobsFlat({ prefix })) {
    await client.getBlockBlobClient(blob.name).deleteIfExists();
  }
}

export { storage, container, CONTAINER };
