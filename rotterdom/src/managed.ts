import { ioValue, type AgentCommandCtx, type ExecPollResult, type HostIoSteps } from "@codeterm/plugin-sdk";
import windowsWorker from "../runtime/worker.ps1.txt";
import unixWorker from "../runtime/worker.sh.txt";
import { BINARIES, DEFAULT_MODEL, MODELS, RELEASE, modelId } from "./catalogue";
import { relativePath, inside } from "./policy";
import type { Endpoint } from "./types";

export const MANAGED_URL = "http://127.0.0.1:18765/v1";
const root = () => host.dataDir().replace(/\\/g, "/").replace(/\/$/, "") + "/rotterdom";
const windows = () => host.platform() === "windows";
type Binary = { path: string; version: string; acceleration: string; sha256: string };
type Install = { jobId: string; binary?: typeof BINARIES[keyof typeof BINARIES]; model?: typeof MODELS[number]; acceleration: string };
let mutating = false;
let mutation = "";
let starting = false;
let serving: string | null = null;
const leases = new Map<string, number>();
let leaseCounter = 0;
function* serverState(): HostIoSteps<{ state: string; model?: string } | null> {
  const state = yield* read<{ state: string; model?: string }>("server.json");
  const job = yield* read<{ jobId: string }>("server-job.json");
  if (job) {
    const result = yield* ioValue<ExecPollResult>({ op: "execPoll", job: job.jobId });
    if (result.done || result.error) return { state: "stopped", model: state?.model };
    serving = job.jobId;
    return state || { state: "starting" };
  }
  return state;
}
function runtimeConfig(): { idleMs: number; acceleration: string } {
  const value = JSON.parse(host.settingsJson() || "{}").runtime || {};
  const idleMs = value.idleTimeoutMs ?? 600000;
  if (!Number.isInteger(idleMs) || idleMs < 1000 || idleMs > 86400000) throw new Error("invalid_runtime_idle_timeout");
  if (value.acceleration && !["auto", "cpu", "cuda", "vulkan", "metal"].includes(value.acceleration)) throw new Error("invalid_runtime_acceleration");
  return { idleMs, acceleration: value.acceleration || "auto" };
}
function* path(name: string): HostIoSteps<string> {
  const target = relativePath(root(), name);
  // Reject symlinks in every existing component, including the managed root.
  let current = root();
  const parts = ["", ...name.split("/")];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part) current += "/" + part;
    const link = yield* host.io.fs.isSymlink(current);
    if (link === true || ((yield* host.io.fs.fileExists(current)) && link !== false)) throw new Error("symlink_refused");
    const canonical = yield* host.io.fs.canonicalPath(current);
    if (canonical && !inside(host.dataDir(), canonical, windows())) throw new Error("instance_path_escape");
  }
  return target;
}
function* read<T>(name: string): HostIoSteps<T | null> {
  const text = yield* host.io.fs.readFileHead(yield* path(name), 65537);
  if (!text) return null;
  if (text.length > 65536) throw new Error("runtime_state_too_large");
  return JSON.parse(text) as T;
}
function* write(name: string, value: unknown): HostIoSteps<void> {
  if (!(yield* host.io.fs.writeFileAtomic(yield* path(name), JSON.stringify(value)))) throw new Error("runtime_state_write_refused");
}
function* remove(name: string): HostIoSteps<void> {
  const p = yield* path(name);
  if ((yield* host.io.fs.fileExists(p)) && !(yield* host.io.fs.removeFile(p))) throw new Error("runtime_cleanup_refused");
}
function* prepare(): HostIoSteps<void> {
  const dirs = ["runtime", "models"];
  for (let i = 0; i < dirs.length; i++) {
    const p = yield* path(dirs[i]);
    if (!(yield* host.io.fs.makeDirs(p))) throw new Error("runtime_directory_refused");
  }
  const name = windows() ? "worker.ps1" : "worker.sh";
  const source = (windows() ? windowsWorker : unixWorker).replace(/\r\n/g, "\n");
  if (!(yield* host.io.fs.writeFileAtomic(yield* path(name), source))) throw new Error("runtime_worker_write_refused");
}
function worker(action: string, argument = "", env: Record<string, string> = {}) {
  return { bin: windows() ? "powershell.exe" : "sh",
    args: windows() ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", root() + "/worker.ps1", root(), action, argument]
      : [root() + "/worker.sh", root(), action, argument], env, timeoutMs: 1800000 };
}
function checked(result: ExecPollResult): ExecPollResult {
  if (result.error || result.code !== 0) throw new Error(result.error || result.stderr || `runtime_worker_exit_${result.code}`);
  return result;
}
function* probe(): HostIoSteps<{ arch: string; acceleration: string }> {
  const script = windows()
    ? "$cuda=[bool](Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue); $vulkan=Test-Path -LiteralPath \"$env:WINDIR/System32/vulkan-1.dll\"; @{arch=if([Environment]::Is64BitOperatingSystem -and $env:PROCESSOR_ARCHITECTURE -ne 'ARM64'){'x64'}else{'unsupported'};acceleration=if($cuda){'cuda'}elseif($vulkan){'vulkan'}else{'cpu'}} | ConvertTo-Json -Compress"
    : "case \"$(uname -m)\" in x86_64|amd64) arch=x64;; aarch64|arm64) arch=arm64;; *) arch=unsupported;; esac; case \"$(uname -s)\" in Darwin) accel=metal;; *) accel=cpu;; esac; printf '{\"arch\":\"%s\",\"acceleration\":\"%s\"}\\n' \"$arch\" \"$accel\"";
  return JSON.parse(checked(yield* host.io.exec({ bin: windows() ? "powershell.exe" : "sh",
    args: windows() ? ["-NoProfile", "-NonInteractive", "-Command", script] : ["-c", script], timeoutMs: 5000 })).stdout || "{}");
}
function* installedModels(): HostIoSteps<{ id: string; sha256: string; bytes: number }[]> {
  const models = [];
  const entries = yield* host.io.fs.readDir(yield* path("models"));
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry.name.endsWith(".json")) continue;
    const id = modelId(entry.name.slice(0, -5));
    const record = yield* read<{ id: string; sha256: string; bytes: number }>(`models/${id}.json`);
    if (record?.id === id && /^[a-f0-9]{64}$/.test(record.sha256) && (yield* host.io.fs.fileExists(yield* path(`models/${id}.gguf`)))) models.push(record);
  }
  return models;
}
export function* availableManagedModels(): HostIoSteps<string[]> {
  return (yield* installedModels()).map(m => m.id);
}
export function* activeModel(): HostIoSteps<string> {
  const selected = yield* read<{ id: string }>("selected.json");
  return selected ? modelId(selected.id) : DEFAULT_MODEL;
}
function* binary(): HostIoSteps<Binary | null> {
  const value = yield* read<Binary>("binary.json");
  if (!value) return null;
  const prefix = root() + "/";
  const p = value.path.replace(/\\/g, "/");
  if (!p.startsWith(prefix) || !(yield* host.io.fs.fileExists(yield* path(p.slice(prefix.length))))) return null;
  return value;
}
function* refreshInstall(): HostIoSteps<void> {
  const job = yield* read<Install>("install-job.json");
  if (!job) return;
  const result = yield* ioValue<ExecPollResult>({ op: "execPoll", job: job.jobId });
  if (!result.done && !result.error) return;
  try {
    checked(result);
    const progress = yield* read<{ stage: string; error?: string }>("progress.json");
    if (progress?.stage !== "ready") throw new Error(progress?.error || "install_incomplete");
    if (job.binary) {
      const directory = `runtime/${job.binary.sha256}`;
      const found = (yield* host.io.fs.walkDir(yield* path(directory), 8)).filter(e => e.isFile && e.name === (windows() ? "llama-server.exe" : "llama-server"));
      if (found.length !== 1) throw new Error("llama_server_missing");
      const executable = found[0].path.replace(/\\/g, "/");
      if (!inside(root() + "/" + directory, executable, windows())) throw new Error("binary_path_escape");
      yield* path(executable.slice(root().length + 1));
      yield* write("binary.json", { path: executable, version: RELEASE, acceleration: job.acceleration, sha256: job.binary.sha256 });
    }
    if (job.model) {
      yield* write(`models/${job.model.id}.json`, { id: job.model.id, sha256: job.model.sha256, bytes: job.model.bytes });
      if (!(yield* read("selected.json"))) yield* write("selected.json", { id: job.model.id });
    }
  } catch (error) {
    yield* write("progress.json", { stage: "error", bytesDownloaded: 0, totalBytes: 0, error: String(error) });
  }
  yield* ioValue({ op: "execClose", job: job.jobId });
  yield* remove("install-job.json");
}
function* status(): HostIoSteps<unknown> {
  yield* refreshInstall();
  const installed = yield* binary();
  let hardware: { arch?: string; acceleration?: string; error?: string };
  try { hardware = yield* probe(); } catch (error) { hardware = { error: String(error) }; }
  const server = yield* serverState();
  let state = server?.state || "stopped";
  if (state !== "stopped") {
    const health = yield* host.io.fetch({ url: MANAGED_URL.replace(/\/v1$/, "/health"), timeoutMs: 1000 });
    state = health.status === 200 ? "ready" : "starting";
  }
  const lease = Number(yield* host.io.fs.readFileHead(yield* path("lease"), 32));
  return { binary: installed ? { installed: true, ...installed } : { installed: false, version: RELEASE },
    models: yield* installedModels(), catalogue: MODELS, activeModel: yield* activeModel(),
    server: { state, url: MANAGED_URL, model: server?.model, idleCountdownMs: state === "stopped" ? 0 : Math.max(0, lease - host.unixNowMs()) },
    acceleration: { detected: hardware, installed: installed?.acceleration || null, configured: runtimeConfig().acceleration }, diskRequirements: { freeBytes: 5000000000, defaultModelBytes: MODELS[0].bytes },
    requirements: "Windows x64: PowerShell/.NET; macOS arm64 or Linux x64/arm64: sh, curl, tar, SHA-256 utility. No LM Studio, Ollama or Python." };
}
function* install(args: string[]): HostIoSteps<unknown> {
  if (!args.includes("--consent")) throw new Error("consent_required: Explain the ~2.1 GB model download, ~5 GB disk requirement and local subprocesses, then obtain owner approval before runtime-install --consent. This flag is not a host permission grant.");
  const ids = args.filter(a => a !== "--consent");
  if (args.filter(a => a === "--consent").length !== 1 || ids.length > 1) throw new Error("usage: runtime-install [model-id] --consent");
  const model = MODELS.find(m => m.id === (ids[0] || DEFAULT_MODEL));
  if (!model) throw new Error("unknown_remote_model: custom GGUFs use runtime-import");
  yield* prepare(); yield* refreshInstall();
  if (yield* read("install-job.json")) throw new Error("runtime_install_busy");
  const server = yield* serverState();
  if (server && server.state !== "stopped") throw new Error("runtime_server_busy: stop before installation");
  const hardware = yield* probe();
  const acceleration = runtimeConfig().acceleration === "auto" ? hardware.acceleration : runtimeConfig().acceleration;
  const key = `${host.platform()}-${hardware.arch}-${acceleration}` as keyof typeof BINARIES;
  const chosen = BINARIES[key];
  if (!chosen) throw new Error(`unsupported_runtime_platform: ${key}`);
  const existing = yield* binary();
  const neededBinary = existing?.sha256 === chosen.sha256 ? undefined : chosen;
  const neededModel = (yield* installedModels()).some(m => m.id === model.id && m.sha256 === model.sha256) ? undefined : model;
  if (!neededBinary && !neededModel) return { outcome: "already_installed", model: model.id };
  yield* remove("cancel");
  const cudart = acceleration === "cuda" && neededBinary ? BINARIES["windows-x64-cudart"] : undefined;
  yield* write("install.json", { binary: neededBinary, model: neededModel, cudart, version: RELEASE, acceleration });
  yield* write("progress.json", { stage: neededBinary ? "binary" : "model", bytesDownloaded: 0, totalBytes: (neededBinary || neededModel)!.bytes });
  const env = { R_BINARY_URL: neededBinary?.url || "", R_BINARY_SHA: chosen.sha256, R_BINARY_BYTES: String(chosen.bytes),
    R_MODEL_URL: neededModel?.url || "", R_MODEL_SHA: model.sha256, R_MODEL_BYTES: String(model.bytes), R_MODEL_ID: model.id };
  const result = yield* ioValue<{ jobId?: string; error?: string }>({ op: "execStart", options: worker("install", "", env) });
  if (!result.jobId) {
    yield* write("progress.json", { stage: "error", bytesDownloaded: 0, totalBytes: 0, error: result.error || "runtime_install_start_refused" });
    throw new Error(result.error || "runtime_install_start_refused");
  }
  try { yield* write("install-job.json", { jobId: result.jobId, binary: neededBinary, model: neededModel, acceleration }); }
  catch (error) { yield* ioValue({ op: "execClose", job: result.jobId }); throw error; }
  return { outcome: "started", model: model.id, next: "Poll runtime-progress" };
}
export function managedEndpoint(id = "managed"): Endpoint {
  return { id, managed: true, baseUrl: MANAGED_URL, models: [DEFAULT_MODEL] };
}
export function* touchManaged(remainingMs = 0): HostIoSteps<void> {
  const now = host.unixNowMs();
  let expiry = now + runtimeConfig().idleMs + Math.max(0, remainingMs);
  const activeLeases = Array.from(leases.entries());
  for (let i = 0; i < activeLeases.length; i++) {
    const [id, deadline] = activeLeases[i];
    if (deadline < now) leases.delete(id);
    else expiry = Math.max(expiry, deadline + runtimeConfig().idleMs);
  }
  if (!(yield* host.io.fs.writeFileAtomic(yield* path("lease"), String(expiry)))) throw new Error("runtime_lease_write_refused");
}
export function* acquireManaged(remainingMs: number): HostIoSteps<string> {
  const id = String(++leaseCounter);
  leases.set(id, host.unixNowMs() + remainingMs);
  try { yield* touchManaged(); } catch (error) { leases.delete(id); throw error; }
  return id;
}
export function* releaseManaged(id?: string): HostIoSteps<void> {
  if (id) leases.delete(id);
  yield* touchManaged();
}
export function* stopManaged(): HostIoSteps<unknown> {
  yield* prepare();
  yield* serverState();
  yield* write("stop", true);
  if (serving) {
    yield* ioValue({ op: "awaitJob", job: serving });
    yield* ioValue({ op: "execClose", job: serving }); serving = null;
  } else {
    const server = yield* read<{ state: string }>("server.json");
    if (server && server.state !== "stopped") checked(yield* host.io.exec({ ...worker("stopped"), timeoutMs: 7000 }));
  }
  yield* write("server.json", { state: "stopped" });
  yield* remove("server-job.json");
  return { outcome: "stopped" };
}
export function* ensureManaged(remainingMs = 120000): HostIoSteps<string> {
  if (starting || (mutation && !["runtime-start", "runtime-test"].includes(mutation))) throw new Error("runtime_start_busy");
  starting = true;
  try {
    yield* prepare(); yield* refreshInstall();
    if (yield* read("install-job.json")) throw new Error("runtime_install_busy");
    const installed = yield* binary();
    const selected = yield* activeModel();
    if (!installed || !(yield* installedModels()).some(m => m.id === selected)) throw new Error("runtime_not_installed: run runtime-install --consent");
    const server = yield* serverState();
    if (server && server.state !== "stopped" && server.model !== selected) throw new Error("runtime_model_busy: stop before selecting another model");
    yield* touchManaged(Math.min(remainingMs, 120000));
    if (!server || server.state === "stopped") {
      const occupied = yield* host.io.fetch({ url: "http://127.0.0.1:18765/health", timeoutMs: 500 });
      if (occupied.status) throw new Error("runtime_port_in_use");
      yield* remove("stop");
      const token = host.unixNowMs().toString(36) + Math.random().toString(36).slice(2);
      yield* write("serve.json", { model: selected, token });
      yield* write("server.json", { state: "starting", model: selected, token });
      const result = yield* ioValue<{ jobId?: string; error?: string }>({ op: "execStart", options: {
        ...worker("serve", "", { R_EXECUTABLE: installed.path, R_MODEL_ID: selected, R_TOKEN: token, R_GPU_LAYERS: installed.acceleration === "cpu" ? "0" : "99" }),
        timeoutMs: 86400000 } });
      if (!result.jobId) { yield* write("server.json", { state: "stopped", model: selected }); throw new Error(result.error || "runtime_start_refused"); }
      serving = result.jobId;
      try { yield* write("server-job.json", { jobId: serving }); }
      catch (error) { yield* ioValue({ op: "execClose", job: serving }); serving = null; throw error; }
    }
    checked(yield* host.io.exec({ ...worker("wait", String(Math.max(1, Math.min(120000, remainingMs)))), timeoutMs: Math.max(1, Math.min(125000, remainingMs)) }));
    if (serving) {
      const running = yield* ioValue<ExecPollResult>({ op: "execPoll", job: serving });
      if (running.done || running.error) throw new Error(running.error || "runtime_server_exited");
    }
    yield* touchManaged();
    starting = false;
    return selected;
  } catch (error) {
    starting = false;
    throw error;
  }
}
export function* selectManaged(id: string): HostIoSteps<unknown> {
  if (starting) throw new Error("runtime_start_busy");
  modelId(id);
  if (!(yield* installedModels()).some(m => m.id === id)) throw new Error("model_not_installed");
  if (yield* read("install-job.json")) throw new Error("runtime_install_busy");
  const server = yield* serverState();
  if (server && server.state !== "stopped") throw new Error("runtime_server_busy: stop before selecting");
  yield* write("selected.json", { id });
  return { activeModel: id };
}
function* importModel(source: string, id: string): HostIoSteps<unknown> {
  modelId(id);
  if (!/^(\/|[A-Za-z]:[\\/])/.test(source) || /(^|[\\/])\.\.([\\/]|$)|[\x00-\x1f]/.test(source) || /:/.test(source.replace(/^[A-Za-z]:/, ""))
    || source.replace(/\\/g, "/").split("/").some(p => /^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)/i.test(p))) throw new Error("import_path_refused");
  const canonical = yield* host.io.fs.canonicalPath(source);
  if (!canonical || (yield* host.io.fs.isSymlink(source)) !== false) throw new Error("import_path_refused");
  yield* prepare(); yield* refreshInstall();
  if (yield* read("install-job.json")) throw new Error("runtime_install_busy");
  const server = yield* serverState();
  if (server && server.state !== "stopped") throw new Error("runtime_server_busy");
  yield* write("import.json", { source: canonical, id });
  checked(yield* host.io.exec(worker("import", "", { R_SOURCE: canonical, R_MODEL_ID: id })));
  return { imported: id, next: `runtime-select ${id}` };
}
function* testModel(id?: string): HostIoSteps<unknown> {
  if (id && id !== (yield* activeModel())) yield* selectManaged(id);
  const started = host.unixNowMs();
  const model = yield* ensureManaged();
  let out: unknown;
  try {
    const result = yield* host.io.fetch({ url: MANAGED_URL + "/chat/completions", method: "POST", timeoutMs: 30000,
      headers: { "content-type": "application/json" }, body: JSON.stringify({ model, temperature: 0, seed: 1, max_tokens: 32,
        messages: [{ role: "user", content: 'Return {"ok":true}.' }],
        response_format: { type: "json_schema", json_schema: { name: "smoke", strict: true,
          schema: { type: "object", properties: { ok: { type: "boolean", enum: [true] } }, required: ["ok"], additionalProperties: false } } } }) });
    if (result.error || result.status !== 200) throw new Error(result.error || `HTTP ${result.status}`);
    const completion = JSON.parse(result.body || "{}");
    const value = JSON.parse(completion.choices?.[0]?.message?.content || "null");
    if (!value || value.ok !== true || Object.keys(value).length !== 1 || completion.choices?.[0]?.finish_reason === "length") throw new Error("json_schema_smoke_failed");
    out = { pass: true, latencyMs: host.unixNowMs() - started, model };
  } catch (error) {
    out = { pass: false, latencyMs: host.unixNowMs() - started, model, error: String(error) };
  }
  yield* touchManaged();
  return out;
}
export function* onRuntimeCommand(ctx: AgentCommandCtx): HostIoSteps<{ result: string } | { error: string }> {
  const args = ctx.args || [];
  if (ctx.body?.trim()) return { error: "runtime_commands_do_not_accept_body" };
  const readonly = ["help", "runtime-status", "runtime-progress"].includes(ctx.verb);
  if (!readonly && (mutating || starting)) return { error: "runtime_command_busy" };
  if (!readonly) { mutating = true; mutation = ctx.verb; }
  let out: { result: string } | { error: string };
  try {
    let value: unknown;
    if (ctx.verb === "runtime-install") value = yield* install(args);
    else if (ctx.verb === "runtime-import" && args.length === 2) value = yield* importModel(args[0], args[1]);
    else if (ctx.verb === "runtime-select" && args.length === 1) value = yield* selectManaged(args[0]);
    else if (ctx.verb === "runtime-test" && args.length <= 1) value = yield* testModel(args[0]);
    else if (args.length) throw new Error("invalid_runtime_arguments");
    else if (ctx.verb === "help") value = { defaultModel: DEFAULT_MODEL, catalogue: MODELS, customModel: "runtime-import <absolute-local-gguf-path> domios-concierge-lora",
      commands: ["runtime-status", "runtime-install [model-id] --consent", "runtime-progress", "runtime-cancel", "runtime-select <model-id>", "runtime-import <path> <model-id>", "runtime-start", "runtime-stop", "runtime-test [model-id]", "help"],
      consent: "Obtain explicit owner approval for ~2.1 GB download, ~5 GB free disk and local subprocess execution before passing --consent. Host permission grants remain required." };
    else if (ctx.verb === "runtime-status") value = yield* status();
    else if (ctx.verb === "runtime-progress") { yield* refreshInstall(); value = (yield* read("progress.json")) || { stage: "ready", bytesDownloaded: 0, totalBytes: 0, installed: false }; }
    else if (ctx.verb === "runtime-cancel") { yield* write("cancel", true); value = { outcome: "cancellation_requested", next: "Poll runtime-progress until error: cancelled and partial files are removed" }; }
    else if (ctx.verb === "runtime-start") value = { model: yield* ensureManaged(), url: MANAGED_URL };
    else if (ctx.verb === "runtime-stop") value = yield* stopManaged();
    else throw new Error("unknown_runtime_verb");
    out = { result: JSON.stringify(value) };
  } catch (error) { out = { error: String(error) }; }
  if (!readonly) { mutating = false; mutation = ""; }
  return out;
}
