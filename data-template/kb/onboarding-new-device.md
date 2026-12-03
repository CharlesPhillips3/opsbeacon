# Onboarding a new device

1. Create a fine-grained token for the device: **Settings → Developer settings → Fine-grained tokens**, repository access = this data repo only, permission **Contents: Read and write**.
2. Install the agent.

**Windows (elevated PowerShell)**

```powershell
irm https://raw.githubusercontent.com/hardwaremack-prog/opsbeacon/main/agents/windows/install.ps1 -OutFile install.ps1
.\install.ps1 -Repo OWNER/opsbeacon-data -Client example-client -Token github_pat_xxx
```

**Raspberry Pi / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/hardwaremack-prog/opsbeacon/main/agents/linux/install.sh -o install.sh
sudo sh install.sh --repo OWNER/opsbeacon-data --client example-client --token github_pat_xxx
```

3. The device shows up under **Devices** within 5 minutes.
4. Add `-AllowJobs` / `--allow-jobs` only on devices you want to run library scripts on.
