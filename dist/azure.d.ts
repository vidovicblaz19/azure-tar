export type AzureContainer = import("@azure/storage-blob").ContainerClient;
/**
 * Metadata for a source blob.
 */
export type AzureBlobInfo = {
    name: string;
    size: number;
    updated: Date;
    etag?: string | undefined;
    versionId?: string | undefined;
    contentMD5?: string | undefined;
};
