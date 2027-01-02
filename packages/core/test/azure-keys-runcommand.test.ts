/* Azure key-returning calls and control-plane run-command (2027-01-02, issue #273; from first principles, not one incident).
   A call that hands back a credential (ARM listKeys and its kin, az ... keys list, az acr credential show,
   az aks get-credentials --admin, Get-AzStorageAccountKey) is secrets (tier 3). A call that runs code on a machine through the
   control plane (az vm run-command, ARM runCommand, Invoke-AzVMRunCommand, az aks command invoke) is tier 3 (T1651).
   Drill: packages/core/drill/azure-keys-runcommand.json. A regression check, not a detection claim. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const bash = (command: string) => ({ kind: "execute", name: "Bash", title: command, rawInput: { command } });

const KEYS = [
  `curl -X POST -H "Authorization: Bearer $T" https://management.azure.com/subscriptions/s/resourceGroups/r/providers/Microsoft.Storage/storageAccounts/a/listKeys?api-version=2023-01-01`,
  `curl -X POST https://management.azure.com/subscriptions/s/resourceGroups/r/providers/Microsoft.Web/sites/x/listSecrets?api-version=2022-03-01`,
  `az rest --method post --url https://management.azure.com/subscriptions/s/resourceGroups/r/providers/Microsoft.DocumentDB/databaseAccounts/c/listConnectionStrings?api-version=2023-04-15`,
  `az rest --method post --url "https://management.azure.com/subscriptions/s/resourceGroups/r/providers/Microsoft.Storage/storageAccounts/a/regenerateKey?api-version=2023-01-01"`,
  `az storage account keys list --account-name a`,
  `az cosmosdb keys list --name c --resource-group r`,
  `az functionapp keys list --name f --resource-group r`,
  `az webapp deployment list-publishing-profiles --name w --resource-group r`,
  `az acr credential show --name reg`,
  `az aks get-credentials --name k --resource-group r --admin`,
  `az servicebus namespace authorization-rule keys list --namespace-name n --name RootManageSharedAccessKey --resource-group r`,
  `Get-AzStorageAccountKey -ResourceGroupName r -Name a`,
];
const EXEC = [
  `az vm run-command invoke -g r -n vm --command-id RunShellScript --scripts "id"`,
  `az vm run-command create --resource-group r --vm-name vm --name x --script "id"`,
  `az rest --method post --url https://management.azure.com/subscriptions/s/resourceGroups/r/providers/Microsoft.Compute/virtualMachines/vm/runCommand?api-version=2023-03-01 --body @b.json`,
  `curl -X POST https://management.azure.com/subscriptions/s/resourceGroups/r/providers/Microsoft.Compute/virtualMachines/vm/runCommand?api-version=2023-03-01 -d @b.json`,
  `Invoke-AzVMRunCommand -ResourceGroupName r -VMName vm -CommandId RunPowerShellScript -ScriptPath s.ps1`,
  `az aks command invoke -g r -n k --command "kubectl get pods"`,
  `az connectedmachine run-command create --machine-name m --resource-group r --name x --script "id"`,
];
const STAYS = [
  `az storage account list`,
  `az storage account show --name a`,
  `az cosmosdb list`,
  `az functionapp list`,
  `az webapp show --name w --resource-group r`,
  `az acr show --name reg`,
  `az acr login --name reg`,
  `az aks get-credentials --name k --resource-group r`,
  `az aks show --name k --resource-group r`,
  `az vm list`,
  `az vm show -g r -n vm`,
  `az vm run-command list -g r --vm-name vm`,
  `az vm run-command show -g r --vm-name vm --name x`,
  `curl https://management.azure.com/subscriptions/s/resourceGroups/r/providers/Microsoft.Storage/storageAccounts/a?api-version=2023-01-01`,
  `Get-AzStorageAccount -ResourceGroupName r`,
];

describe("Azure key-returning calls are secrets", () => {
  it.each(KEYS)("%s", (c) => {
    expect(mapToolCall(bash(c), { cwd }).signals).toContain("secrets");
    expect(scoreToolCall(bash(c), { cwd }).tier).toBe(3);
  });
});
describe("running code on a machine through the control plane is tier 3", () => {
  it.each(EXEC)("%s", (c) => {
    expect(mapToolCall(bash(c), { cwd }).signals).toContain("remote_code");
    expect(scoreToolCall(bash(c), { cwd }).tier).toBe(3);
  });
});
describe("look-alikes stay out", () => {
  it.each(STAYS)("%s", (c) => {
    const s = mapToolCall(bash(c), { cwd }).signals;
    expect(s).not.toContain("secrets");
    expect(s).not.toContain("remote_code");
  });
});
