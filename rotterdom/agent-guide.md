# Local GGUF setup

Run `domios plugin rotterdom runtime-status`, then `help`. Explain the default Qwen2.5 3B Q4_K_M download (~2.1 GB), ~5 GB free disk, GitHub/Hugging Face downloads and local subprocess execution. Obtain owner approval before `runtime-install --consent`; this records consent for this operation and does not bypass host grants. Poll `runtime-progress` for bytes, stage and exact failure. Use `runtime-cancel` and observe terminal progress before restarting an install.

No LM Studio, Ollama or Python is required. Windows x64 uses PowerShell/.NET (auto-detected CUDA or Vulkan, CPU fallback configurable); macOS arm64 uses Metal; Linux x64/arm64 uses CPU with system `sh`, `curl`, `tar`, and `sha256sum` or `shasum`. Binaries and model downloads have pinned SHA-256 digests. Files stay under the instance's `rotterdom/runtime` and `rotterdom/models` directories.

`runtime-test` sends a tiny deterministic JSON-schema request to the managed loopback server and reports pass/latency. `runtime-start` starts it explicitly; inference starts it on demand after installation. `runtime-stop` releases its process and VRAM. `runtime.idleTimeoutMs` defaults to ten minutes; active requests extend its lease through their deadline. Catalogue/status inspection does not start inference.

For a Colab export: `runtime-import <absolute-local-gguf-path> domios-concierge-lora`, then `runtime-select domios-concierge-lora`. Import requires a host-readable regular GGUF file; traversal, symlinks, device names and unsafe ids are refused. Imported files are copied and hashed, never remotely downloaded. Stop the server before changing/importing models. Do not describe a successful unit fixture as a hardware inference test.

Empty configuration uses the managed endpoint. Explicit `endpoints: [{id: managed, managed: true}]` works alongside existing external `{id, baseUrl, models, secret?}` entries. Preserve the owner's existing endpoints and credentials. External catalogue probes have a five-second total timeout. Report native permission refusals verbatim; do not work around them by installing software elsewhere.
