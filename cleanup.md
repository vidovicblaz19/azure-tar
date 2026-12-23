# Azure demo cleanup guide

This file documents the resources and local artifacts created during the
`azure-tar` real-Azure demo setup. Run these commands when you are done testing.

No connection strings or storage keys were written into this repository. The
demo scripts queried the connection string from Azure CLI at runtime.

## Azure resources created

| Resource | Value |
|---|---|
| Resource group | `rg-azure-tar-demo` (location `westeurope`) |
| Storage account | `stazuretar017981` (location `eastus`) |
| SKU / kind | `Standard_LRS` / `StorageV2` |
| Container | `azure-tar-demo` |
| Work prefix (current default) | `__azure_tar__/` |
| Lifecycle policy rule | `azure-tar-work-cleanup`, prefix `azure-tar-demo/__azure_tar__/`, delete after 1 day |
| RBAC assignment | `Storage Blob Data Contributor` for signed-in user |
| User principal ID | `678b4f63-7c06-4a8a-a5b3-347f56bd58a3` |
| Versioning | Enabled on the storage account |
| Archive-tier test | `demo/small.txt` was set to `Archive`, then rehydration to `Hot` was requested (high priority); rehydration may still be pending |

The demo container contains test blobs (`demo/...`, `low/...`), target `.tar`
blobs, and any segment blobs under `__azure_tar__/`. Demo resources created
with 0.1.x may also contain legacy segment blobs under `tmp/azure-tar/`.
Deleting the storage account or resource group removes all of them.

## 1. Check what exists before deleting

The resource group existed before the demo, so list it first to avoid deleting
unrelated resources:

```bash
az group show --name rg-azure-tar-demo --query "{name:name,location:location}" -o table
az resource list --resource-group rg-azure-tar-demo --query "[].{name:name,type:type,location:location}" -o table
az storage account show --name stazuretar017981 --resource-group rg-azure-tar-demo --query "{name:name,location:location,provisioningState:provisioningState}" -o table
```

If `rg-azure-tar-demo` contains only the demo storage account, deleting the
resource group is the simplest cleanup.

## 2. Remove the RBAC role assignment

The role assignment is scoped to the demo storage account. Delete it explicitly
(especially if you keep the resource group):

```bash
SUB=$(az account show --query id -o tsv)
SCOPE="/subscriptions/$SUB/resourceGroups/rg-azure-tar-demo/providers/Microsoft.Storage/storageAccounts/stazuretar017981"

az role assignment delete \
  --assignee-object-id 678b4f63-7c06-4a8a-a5b3-347f56bd58a3 \
  --role "Storage Blob Data Contributor" \
  --scope "$SCOPE"
```

Verify it is gone:

```bash
az role assignment list \
  --assignee 678b4f63-7c06-4a8a-a5b3-347f56bd58a3 \
  --scope "$SCOPE" \
  --query "[].{role:roleDefinitionName,scope:scope}" -o table
```

## 3. Delete the demo Azure resources

### Option A — delete the whole resource group (recommended if it only has the demo account)

```bash
az group delete --name rg-azure-tar-demo --yes --no-wait
```

Monitor deletion if you want to confirm completion:

```bash
az group exists --name rg-azure-tar-demo
```

`az group exists` returns `false` once deletion finishes.

### Option B — delete only the storage account and keep the resource group

```bash
az storage account delete \
  --name stazuretar017981 \
  --resource-group rg-azure-tar-demo \
  --yes
```

Deleting the storage account also deletes the container, blobs, blob versions,
segment blobs, and its lifecycle management policy.

## 4. Clean up local demo artifacts

The standalone demo project was created at `/Users/blazvi/azure-tar-demo`:

```bash
rm -rf /Users/blazvi/azure-tar-demo
```

Temporary fixtures created outside the project:

```bash
rm -f \
  /tmp/hello.txt \
  /tmp/small.txt \
  /tmp/empty.bin \
  /tmp/large-600mb.bin \
  /tmp/versioned.txt \
  /tmp/azure-lifecycle-policy.json \
  /tmp/existing-policy-rules.json
```

The local repo file `examples/azure-lifecycle-policy.json` is an example
template and should remain in the repository. `cleanup.md` is also intended to
remain in the repository.

## 5. Verify cleanup

```bash
az group exists --name rg-azure-tar-demo
az storage account show --name stazuretar017981 --resource-group rg-azure-tar-demo -o none 2>/dev/null || echo "storage account removed"
test ! -e /Users/blazvi/azure-tar-demo && echo "demo project removed"
```

No other Azure resources or subscription-level changes were made. The
`Microsoft.Storage` resource provider was registered on the subscription
(required for storage-account operations); that registration is normally kept.

## Notes

- The `v0.1.0` npm package tarball used by the demo was created inside
  `/Users/blazvi/azure-tar-demo`; it is removed with that directory.
- No secrets or connection strings are stored in this repository or in the
  demo project files.
- The lifecycle policy remains on the storage account until the account or
  resource group is deleted; no separate lifecycle-policy deletion is needed.
- Rehydration of `demo/small.txt` is asynchronous; you can delete the account
  while it is still pending, or check its status with:

```bash
CS=$(az storage account show-connection-string \
  --name stazuretar017981 \
  --resource-group rg-azure-tar-demo \
  --query connectionString -o tsv)

az storage blob show \
  --connection-string "$CS" \
  --container-name azure-tar-demo \
  --name "demo/small.txt" \
  --query "{tier:properties.blobTier,rehydrationStatus:properties.rehydrationStatus}"
```

Do not print or commit the connection string.
