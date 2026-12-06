# Local Inference

Official Domios plugin for monitoring GPU VRAM, inspecting active Ollama and `llama-server` (`llama.cpp`) models in the titlebar tray, starting/stopping/unloading models, and checking local runtime releases.

## Capabilities & Agent Verbs

```bash
domios plugin local-inference status
domios plugin local-inference vram
domios plugin local-inference models
domios plugin local-inference start <name>
domios plugin local-inference stop <name>
domios plugin local-inference unload <name>
domios plugin local-inference check-updates
```

- **VRAM telemetry**: queries `nvidia-smi --query-gpu=memory.used,memory.total,name --format=csv,noheader,nounits` on Windows and Linux, with a calm fallback on macOS or machines without an NVIDIA GPU.
- **Ollama**: polls `GET <ollamaUrl>/api/ps` (default `http://127.0.0.1:11434`), shows loaded models with VRAM and context size, and unloads via `POST /api/generate` (`keep_alive: 0`) with `ollama stop` fallback.
- **llama-server**: probes configured endpoints (`GET <url>/v1/models` and optional `/props`) plus an opportunistic check on `http://127.0.0.1:18084` when unconfigured; supports starting via a configured launcher script (`.ps1` on Windows, `.sh` on macOS/Linux) and stopping localhost listeners cleanly.
- **Update check**: compares installed `llama-server --version` and `ollama --version` against the latest `ggml-org/llama.cpp` GitHub release tag with a bounded timeout and calm offline handling.

## Configuring Local Models (Qwen4, llama.cpp, Ollama)

### 1. Check VRAM before loading a model

```bash
domios plugin local-inference vram
```

Unload idle Ollama models before starting a large `llama-server` process if VRAM is tight:

```bash
domios plugin local-inference unload all
```

### 2. Recommended `llama-server` flags (e.g. Qwen4 35B-A3B)

Keep KV cache and reasoning bounded to fit your GPU budget:

| Setting | Example | Notes |
| --- | --- | --- |
| Bind & port | `--host 127.0.0.1 --port 18084` | Avoid port collisions with Ollama (`11434`) and LM Studio (`1234`). |
| Context size | `--ctx-size 262144 --parallel 1` | Use `--parallel 1` for single-agent coding sessions so KV cache is not multiplied. |
| KV quantization | `--flash-attn on --cache-type-k q4_0 --cache-type-v q4_0` | `q4_0` halves KV VRAM vs `q8_0` for long contexts; use `q8_0` if VRAM headroom permits. |
| Reasoning cap | `--reasoning-budget 2048` | Caps thinking tokens per turn (`0` disables thinking, higher values allow deeper reasoning). |
| Tool calling | `--jinja` | Required for structured tool calls in Rotterdom and OpenCode. |
| Layer offload | `--n-gpu-layers 999` | Offload all layers to GPU; optionally pin large embeddings with `--override-tensor 'per_layer_token_embd=CPU'`. |

Example PowerShell launcher (`C:/Developer/local-ai/Start-Qwen4.ps1`):

```powershell
& 'C:/Developer/local-ai/llama-b13007/llama-server.exe' `
  --model 'C:/Developer/local-ai/Qwen4-35B-A3B/UD-IQ3_XXS/Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002.gguf' `
  --alias qwen4-35b-a3b `
  --host 127.0.0.1 --port 18084 `
  --ctx-size 262144 --parallel 1 --n-gpu-layers 999 `
  --flash-attn on --cache-type-k q4_0 --cache-type-v q4_0 `
  --reasoning-budget 2048 --jinja
```

### 3. Plugin settings (`config.plugins.local-inference`)

```json
{
  "ollamaUrl": "http://127.0.0.1:11434",
  "llamaServerBin": "C:/Developer/local-ai/llama-b13007/llama-server.exe",
  "showWhenIdle": true,
  "llamaServers": [
    {
      "name": "qwen4",
      "url": "http://127.0.0.1:18084",
      "launcher": "C:/Developer/local-ai/Start-Qwen4.ps1",
      "contextSize": "262144"
    }
  ]
}
```

For remote Tailnet endpoints (for example `http://100.64.0.10:18084` or `http://gpu-box.tailnet.ts.net:11434`), add the exact `host` or `host:port` to the plugin's network grant in Domios settings.

### 4. Register endpoints for Rotterdom and OpenCode

Once `llama-server` or Ollama is running, register its OpenAI-compatible `/v1` base URL with Domios so Rotterdom and OpenCode can target it:

```bash
# Register local llama-server (e.g. Qwen4 on port 18084)
echo local | domios model-provider add \
  --name qwen4-local \
  --kind openai-compatible \
  --base-url http://127.0.0.1:18084/v1 \
  --secret local-qwen4

# Register local Ollama OpenAI-compatible API
echo ollama | domios model-provider add \
  --name ollama-local \
  --kind openai-compatible \
  --base-url http://127.0.0.1:11434/v1 \
  --secret local-ollama

# Verify endpoint health and discovered models
domios model-provider list
domios model-provider test --name qwen4-local
```

Omit `--model` during `add` to auto-discover models from `/v1/models`, or pass `--model qwen4-35b-a3b` to pin an explicit model ID.
