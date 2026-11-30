# GPU endpoint: self-hosted abliterated model

AbLab's adversarial phases (exploit generation, payload crafting) are refused
by filtered models, so they route to a self-hosted
[`huihui-ai/Huihui-Qwen3.8-27B-abliterated`](https://huggingface.co/huihui-ai/Huihui-Qwen3.8-27B-abliterated)
served on an Azure GPU VM. MAF talks to it through a stock
`OpenAIChatClient(base_url=...)` — the endpoint is fully OpenAI-compatible.

Infra code: `infra/main.bicep` (VM/network), `infra/gpu-vm/` (cloud-init,
gateway, Caddyfile). Deploy steps: `infra/deploy.md`.

## Architecture

```mermaid
flowchart LR
    subgraph lab[AbLab runner]
        MAF[MAF attack swarm<br/>OpenAIChatClient<br/>base_url=ABLAB_ABLITERATED_BASE_URL]
    end
    subgraph vm[Azure VM · Standard_NC24ads_A100_v4 · A100 80GB]
        C[Caddy :443<br/>TLS termination<br/>self-signed or Let's Encrypt]
        GW[ablab-gateway :8100<br/>FastAPI<br/>bearer auth · rate limit<br/>audit JSONL · kill switch]
        V[vllm.service :8000<br/>vLLM Docker container<br/>Huihui-Qwen3.8-27B-abliterated]
        C -->|127.0.0.1| GW -->|127.0.0.1| V
    end
    MAF -->|HTTPS 443 only| C
```

Request flow:

1. MAF sends `POST /v1/chat/completions` with `Authorization: Bearer
   $ABLAB_ABLITERATED_API_KEY` to `https://<vm-ip>/v1`.
2. **Caddy** terminates TLS on :443 (only port besides restricted SSH open in
   the NSG) and proxies to `127.0.0.1:8100`.
3. **Gateway** checks the kill switch, verifies the bearer token
   (`hmac.compare_digest`), applies the per-IP token bucket, then proxies to
   vLLM on `127.0.0.1:8000` — streaming SSE byte-for-byte. Every call is
   appended to `/var/log/ablab/audit.jsonl` (timestamp, caller IP, model, token
   counts, status, latency; prompt bodies only if `ABLAB_GW_LOG_PROMPTS=1`).
4. **vLLM** serves the model on the A100. Loopback-only publish: nothing except
   the gateway can reach it, even on-VM.

## Security notes

- **Bearer token** is generated on the VM at first boot
  (`/etc/ablab/gateway.env`, mode 0600) — never in git or ARM templates. The
  gateway fails closed (503) if it is unset, and never forwards the token
  upstream.
- **NSG**: inbound 22 restricted to `allowedSshCidr` (required param, no
  default), inbound 443 open (restrict source if MAF egress IPs are known),
  everything else implicitly denied. Password SSH disabled; key auth only.
- **Kill switch**: set `ABLAB_GW_DISABLED=1` in `/etc/ablab/gateway.env` +
  `sudo systemctl restart ablab-gateway` → all `/v1/*` calls return 503 while
  `/healthz` keeps reporting. Use it to freeze adversarial capability instantly
  without touching the VM.
- **Audit log** is append-only JSONL; review it after runs and before
  deallocating. Prompt logging is opt-in because prompts contain exploit
  material — enable only in an isolated lab.
- **Self-signed cert by default** (`tls internal`): clients use `-k` /
  `verify=False`. Swap in Let's Encrypt with a real domain for anything beyond
  a throwaway lab (template commented in `infra/gpu-vm/Caddyfile`).
- Rate limiting is per-IP, in-process (default 2 rps, burst 10) — a guardrail
  against runaway agents, not a quota system.

## Quantization options

The model card ships BF16; community quants (AWQ/GPTQ) trade a little quality
for much smaller VRAM. vLLM auto-detects AWQ/GPTQ from the checkpoint config
(explicit `--quantization awq|gptq` also accepted).

| Variant | Weights VRAM | Min practical SKU | Speed (A100) | Quality | Notes |
|---|---|---|---|---|---|
| **BF16** (default) | ~54 GB | NC24ads_A100_v4 (80 GB) | baseline | best | `--gpu-memory-utilization 0.92`, `--max-model-len 8192` leaves ~18 GB for KV cache |
| **AWQ 4-bit** | ~15 GB | 24–32 GB cards (A10, V100-32GB…); comfortable on A100 | ~1.5–2× faster decode | near-BF16 for most tasks; small drop on long reasoning | flag variant documented in `vllm.service` drop-in (`systemctl edit vllm`) |
| **GPTQ-Int4** | ~15 GB | same as AWQ | similar to AWQ | similar to AWQ | use only if you already have a GPTQ checkpoint; prefer AWQ for new pulls |

For AbLab, BF16 on the A100 is the default: quality matters more than cost for
adversarial generation, and the VM is deallocated when idle. AWQ is the escape
hatch when A100 quota is unavailable.

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| `curl https://<ip>/healthz` times out | NSG/VM still booting (first boot is 15–30 min). SSH in and `tail -f /var/log/cloud-init-output.log`. |
| `nvidia-smi` → "command not found" / no devices | Driver didn't load. Check `cloud-init-output.log` for the `cuda-drivers` step; `sudo reboot` once; if the VM was created with secure boot, use the Azure `NvidiaGpuDriverLinux` extension path (see `infra/deploy.md` §3). |
| vLLM container crash-loops, `journalctl -u vllm` shows CUDA OOM | Another process holds VRAM, or utilization too high: lower `--gpu-memory-utilization` (0.85) or `--max-model-len` (4096) via `systemctl edit vllm`. |
| vLLM OOM during model load | You are not on an 80 GB SKU (BF16 needs it) — redeploy NC24ads_A100_v4 or switch to the AWQ variant. |
| Model download restarts from zero | HF cache volume missing. The unit mounts `/opt/ablab/hf-cache`; downloads resume automatically — just let `docker pull`/download rerun. If files are corrupted: `sudo rm -rf /opt/ablab/hf-cache/hub/models--huihui-ai--*` and `sudo systemctl restart vllm`. |
| Slow model download | ~54 GB takes a while on first boot. Optional speed-up: add `--env HF_HUB_ENABLE_HF_TRANSFER=1` to the `docker run` in `vllm.service` (the vLLM image bundles `hf_transfer`). |
| 401 from MAF | Wrong/missing `ABLAB_ABLITERATED_API_KEY`; re-read `/etc/ablab/gateway.env`. |
| 503 from MAF | Kill switch on (`ABLAB_GW_DISABLED=1`) or gateway token unset — check `sudo systemctl status ablab-gateway` and `/var/log/ablab/audit.jsonl` (`note` field says which). |
| 429 from MAF | Agent burst exceeded the token bucket; raise `ABLAB_GW_RATE_LIMIT_RPS`/`_BURST` in `gateway.env`. |
| `curl` cert errors | Self-signed default — use `-k`, or configure Let's Encrypt (Caddyfile comments). |
