// Pins retrieved from the official GitHub release asset digests and Qwen LFS metadata.
// https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/b12843
// https://huggingface.co/api/models/Qwen/Qwen2.5-3B-Instruct-GGUF/tree/main
export const RELEASE = "b12843";
export const DEFAULT_MODEL = "qwen2.5-3b-instruct-q4_k_m";
export const MODELS = [{ id: DEFAULT_MODEL, bytes: 2104932768,
  url: "https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/cc1e68eea5f05f88f41a6de1fc73110178f23715/qwen2.5-3b-instruct-q4_k_m.gguf",
  sha256: "626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d" }];
const asset = (name: string, sha256: string, bytes: number) => ({ name, sha256, bytes,
  url: `https://github.com/ggml-org/llama.cpp/releases/download/${RELEASE}/${name}` });
export const BINARIES = {
  "windows-x64-cpu": asset("llama-b12843-bin-win-cpu-x64.zip", "53cc9a5e7a796398a86b0665ff07a360735ad070ee13e4fdd69f68950ff1b44c", 25413702),
  "windows-x64-vulkan": asset("llama-b12843-bin-win-vulkan-x64.zip", "36c21a6f74695b573a9099cc78073d2b880e01c71faf43414c2bc3c1dea90826", 39399534),
  "windows-x64-cuda": asset("llama-b12843-bin-win-cuda-12.4-x64.zip", "6acae41f998f7a30f173a8c4dbe2a5bbd2341af04474106090754cfc703df43c", 371649992),
  "windows-x64-cudart": asset("cudart-llama-bin-win-cuda-12.4-x64.zip", "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6", 391443627),
  "macos-arm64-metal": asset("llama-b12843-bin-macos-arm64.tar.gz", "4804463fe30a0800df83cca3d96f0d5227ef1be6319a7544b70220bfc15c48e4", 16960908),
  "linux-x64-cpu": asset("llama-b12843-bin-ubuntu-x64.tar.gz", "742c6c06c363a6f58812d3bef9862a98d3c204ee167cc22edfaa9b1b9e9d386f", 23590717),
  "linux-arm64-cpu": asset("llama-b12843-bin-ubuntu-arm64.tar.gz", "4ace35cde990a8b8543097a7c8264d6cc3af520b6699414d8283738fd9ad1999", 19133081),
};
export function modelId(id: string): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(id) || id.includes("..") || id.endsWith(".") || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)/i.test(id)) throw new Error("invalid_model_id");
  return id;
}
