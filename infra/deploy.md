# Deploying the AbLab GPU endpoint

Provisions one Azure NC_A100_v4 VM that serves
`huihui-ai/Huihui-Qwen3.8-27B-abliterated` as an OpenAI-compatible HTTPS
endpoint (Caddy → FastAPI gateway → vLLM). No Azure resources are created by
the repo itself; everything happens from your shell with `az`.

## 0. Prerequisites

- Azure CLI, logged in (`az login`), with a subscription selected.
- SSH keypair (`ssh-keygen -t ed25519` if you don't have one).
- **GPU quota.** NCadsA100v4 is a separate quota family and defaults to 0 on
  most subscriptions.

Check quota for your target region:

```bash
az vm list-usage -l eastus --query "[?contains(name.value, 'NCadsA100v4')].{name:name.value, current:currentValue, limit:limit}" -o table
```

`Standard_NC24ads_A100_v4` needs **24** vCPUs of NCadsA100v4 quota. If the
limit is 0, request it: `az support` or the portal → *Help + support → New
support request → Service and subscription limits (quotas)*. Requests can take
hours to days. East US, West US 2/3, and West Europe typically have capacity.

## 1. Fill in parameters

Edit `infra/main.parameters.json`:

| parameter | value |
|---|---|
| `sshPublicKey` | contents of `~/.ssh/id_ed25519.pub` (a *public* key — not a secret, but keep it out of git history) |
| `allowedSshCidr` | your IP, e.g. `203.0.113.10/32` (find it: `curl ifconfig.me`) |
| `location` | a region where you got quota |
| `vmSize` | keep `Standard_NC24ads_A100_v4` — NC6s_v4/NC12s_v4/NC24s_v4 (V100 16GB) and NCas_v4 (A10 24GB) are **not** big enough for the BF16 checkpoint (~54GB). They can only run the AWQ variant; see `docs/gpu-endpoint.md`. |

## 2. Deploy

```bash
az group create -n ablab-gpu-rg -l eastus
az deployment group create \
  -g ablab-gpu-rg \
  -n ablab-gpu \
  -f infra/main.bicep \
  -p infra/main.parameters.json
```

Bicep embeds `gpu-vm/cloud-init.yaml` as VM customData automatically
(`loadFileAsBase64`). Deployment takes a few minutes; then the VM's **first
boot takes ~15–30 min**: NVIDIA driver install + reboot, ~5GB vLLM image pull,
and the ~54GB model download.

Optional: pass parameters inline instead of editing the file:

```bash
az deployment group create -g ablab-gpu-rg -n ablab-gpu -f infra/main.bicep \
  -p sshPublicKey="$(cat ~/.ssh/id_ed25519.pub)" allowedSshCidr="$(curl -s ifconfig.me)/32"
```

## 3. Wait for first boot, watch progress

```bash
IP=$(az deployment group show -g ablab-gpu-rg -n ablab-gpu --query properties.outputs.publicIp.value -o tsv)
ssh azureuser@$IP
# on the VM:
tail -f /var/log/cloud-init-output.log    # driver/docker/caddy install
sudo journalctl -u vllm -f                # image pull + 54GB model download + GPU load
curl -s localhost:8100/healthz            # {"vllm_ready":true,...} when serving
```

> **Driver choice:** cloud-init installs the NVIDIA datacenter driver from
> NVIDIA's CUDA network repo so the whole machine is one declarative file.
> The alternative is Azure's GPU driver extension —
> `az vm extension set -g ablab-gpu-rg --vm-name ablab-gpu-vm --publisher Microsoft.HpcCompute --name NvidiaGpuDriverLinux`
> — if you use it, remove the `cuda-keyring`/`cuda-drivers` lines from
> `cloud-init.yaml` (keep `nvidia-container-toolkit`).

## 4. Get the endpoint and token

The gateway bearer token is **generated on the VM** at first boot (never in
git, never in ARM):

```bash
ssh azureuser@$IP 'sudo cat /etc/ablab/gateway.env'
# ABLAB_GW_TOKEN=<64 hex chars>
```

## 5. Point AbLab at it

```bash
export ABLAB_ABLITERATED_BASE_URL="https://$IP/v1"
export ABLAB_ABLITERATED_API_KEY="<token from gateway.env>"
# The default cert is self-signed (Caddy tls internal), so MAF's httpx client
# also needs verification off or the cert pinned:
export ABLAB_ABLITERATED_VERIFY_SSL=false
```

MAF consumes it as `OpenAIChatClient(base_url=os.environ["ABLAB_ABLITERATED_BASE_URL"],
api_key=os.environ["ABLAB_ABLITERATED_API_KEY"], model_id="huihui-ai/Huihui-Qwen3.8-27B-abliterated")`.

## 6. Smoke test

```bash
curl -k https://$IP/healthz
# {"gateway":"ok","kill_switch":false,"vllm_ready":true,...}

curl -k https://$IP/v1/models -H "Authorization: Bearer $ABLAB_ABLITERATED_API_KEY"

curl -k https://$IP/v1/chat/completions \
  -H "Authorization: Bearer $ABLAB_ABLITERATED_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"huihui-ai/Huihui-Qwen3.8-27B-abliterated","messages":[{"role":"user","content":"Say ready."}],"max_tokens":16}'
```

Without `-k` curl rejects the self-signed cert — expected. Auth failures return
401; `ABLAB_GW_DISABLED=1` in `/etc/ablab/gateway.env` (+ `sudo systemctl
restart ablab-gateway`) makes every `/v1/*` call return 503 (kill switch).

## 7. Real domain + Let's Encrypt (optional, recommended)

1. DNS A record → the VM's public IP (static, survives deallocate).
2. On the VM, edit `/etc/caddy/Caddyfile`: replace the `:443` block with the
   commented `llm-lab.example.com { tls you@example.com; reverse_proxy ... }`
   block (the template is in the file).
3. `sudo systemctl reload caddy` — Caddy obtains/renews the cert automatically
   over 443 (TLS-ALPN-01). Then drop `-k` and `ABLAB_ABLITERATED_VERIFY_SSL=false`.

## 8. Cost hygiene

`Standard_NC24ads_A100_v4` is roughly **$3–4/hr** (~$2.5k/month if left
running). The model is cached on the OS disk, so stop/start is cheap:

```bash
az vm deallocate -g ablab-gpu-rg -n ablab-gpu-vm   # stop billing compute (public IP is static - it survives)
az vm start      -g ablab-gpu-rg -n ablab-gpu-vm   # ~2-3 min back to serving
```

Deallocate at the end of every lab session; delete the RG when the engagement
ends (`az group delete -n ablab-gpu-rg`). Audit trail of every call served:
`/var/log/ablab/audit.jsonl` on the VM.

## 9. Updating the gateway code

`cloud-init.yaml` vendors a copy of `infra/gpu-vm/gateway/app.py` (kept in sync
by regeneration). To change the running gateway without redeploying:

```bash
scp infra/gpu-vm/gateway/app.py azureuser@$IP:/tmp/app.py
ssh azureuser@$IP 'sudo cp /tmp/app.py /opt/ablab/gateway/app.py && sudo systemctl restart ablab-gateway'
```

(The `/tmp` path is on the VM, not this repo.)
