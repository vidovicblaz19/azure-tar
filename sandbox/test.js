import { DefaultAzureCredential } from '@azure/identity';
import { BlobServiceClient } from '@azure/storage-blob';
import { createTar } from 'azure-tar';

// ---------------------------------------------------------------------------
// CONFIG — edit these or set the environment variables
// ---------------------------------------------------------------------------

// Connection string (also works with local Azurite). When omitted, set
// AZURE_STORAGE_ACCOUNT_URL and use DefaultAzureCredential.
const CONNECTION_STRING = process.env.AZURE_STORAGE_CONNECTION_STRING;
const ACCOUNT_URL = process.env.AZURE_STORAGE_ACCOUNT_URL;

// Well-known Azurite development connection string used when neither of the
// above is configured.
const AZURITE_CONNECTION_STRING =
  'DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;' +
  'AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;' +
  'BlobEndpoint=http://127.0.0.1:10000/devstoreaccount1;';

const CONTAINER = process.env.TAR_AZURE_CONTAINER || 'your-container-name';
const TARGET_KEY =
  process.env.TAR_AZURE_TARGET || `azure-tar-sandbox-${Date.now()}.tar`;

// List exact blob names to include, or set TAR_AZURE_FILES as a comma-separated
// list in the environment.
const FILES = process.env.TAR_AZURE_FILES
  ? process.env.TAR_AZURE_FILES
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
  : [
      // 'path/to/file1.jpg',
      // 'another/prefix/doc.pdf',
      // 'completely/different/place/data.csv',
    ];

// ---------------------------------------------------------------------------

function createServiceClient() {
  if (CONNECTION_STRING) {
    return BlobServiceClient.fromConnectionString(CONNECTION_STRING);
  }
  if (ACCOUNT_URL) {
    return new BlobServiceClient(ACCOUNT_URL, new DefaultAzureCredential());
  }
  return BlobServiceClient.fromConnectionString(AZURITE_CONNECTION_STRING);
}

async function main() {
  if (FILES.length === 0) {
    console.error(
      'No files configured. Edit sandbox/test.js and add blob names to FILES or set TAR_AZURE_FILES.',
    );
    process.exit(1);
  }

  const service = createServiceClient();
  const container = service.getContainerClient(CONTAINER);

  console.log(
    `\nCreating tar "${TARGET_KEY}" from ${FILES.length} blob(s) in container "${CONTAINER}"...`,
  );
  for (const file of FILES) console.log(`  ${file}`);
  console.log();

  const result = await createTar({
    container,
    files: FILES,
    targetKey: TARGET_KEY,
  });

  console.log('Done!');
  console.log('  key:          ', result.key);
  console.log('  size:         ', result.size, 'bytes');
  console.log('  etag:         ', result.etag);
  console.log('  lastModified: ', result.lastModified.toISOString());
  if (result.versionId) console.log('  versionId:    ', result.versionId);

  console.log('\nDelete the tar when done:');
  console.log(
    `  az storage blob delete --container-name "${CONTAINER}" --name "${TARGET_KEY}" --account-name <account>`,
  );
}

main().catch((err) => {
  console.error('\nFAILED:', err.message);
  if (err.code) console.error('  code:', err.code);
  if (err.details) console.error('  details:', err.details);
  process.exit(1);
});
