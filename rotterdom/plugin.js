"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// ../codeterm-plugins/rotterdom/src/plugin.ts
var plugin_exports = {};
__export(plugin_exports, {
  default: () => plugin_default
});
module.exports = __toCommonJS(plugin_exports);

// packages/plugin-sdk/src/ioPrograms.ts
function* ioValue(request2) {
  return yield request2;
}
function defineProviderIo(source, io) {
  const exports = { ...source };
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (typeof value !== "function") continue;
    exports[key] = function(...args) {
      const result2 = value.apply(source, args);
      return result2 && typeof result2.next === "function" ? io().run(result2) : result2;
    };
  }
  return exports;
}
function* ioEncoded(steps) {
  return JSON.stringify(yield* steps);
}
function* ioResolve(value) {
  if (value && typeof value.next === "function") return yield* value;
  return value;
}
function* ioThen(steps, then) {
  return yield* ioResolve(then(yield* steps));
}

// ../codeterm-plugins/rotterdom/src/profiles.ts
var READ = ["read_file", "glob", "search"];
var INSPECT = ["identify", "tab_list", "plan_list", "mem_search", "blueprint_list", "tab_read"];
function predefinedProfiles(endpoint, model, root2) {
  const base = { endpoint, model, root: root2, deny: [], budgets: { tokens: 64e3, turns: 24, deadlineMs: 3e5 } };
  return [
    { ...base, id: "coding", name: "Coding", systemPrompt: "Complete the coding task using the available file and search tools. Read current content before edits. Verify your changes and report the result.", allow: [...READ, "write_file", "edit_file", "shell", "report"] },
    { ...base, id: "reader", name: "Reader", systemPrompt: "Read and explain the material requested by the user. Use only the supplied read and search tools.", allow: READ, readOnly: true },
    { ...base, id: "domios-inspector", name: "Domios Inspector", systemPrompt: "Inspect Domios using the supplied read tools. Distinguish observations from assumptions and report your findings in your answer.", allow: INSPECT, readOnly: true },
    { ...base, id: "domios-operator", name: "Domios Operator", systemPrompt: "Operate Domios through the supplied scoped tools. Act only on the approved targets. Report each action's observable result.", allow: [...INSPECT, "tab_describe", "send", "plan_report", "report", "blueprint_input", "blueprint_stop"], targets: { tabs: [], plans: [], blueprints: [] } }
  ];
}

// ../codeterm-plugins/rotterdom/runtime/worker.ps1.txt
var worker_ps1_default = `param([string]$Root, [string]$Action, [string]$Argument)\r
$ErrorActionPreference = 'Stop'\r
$ProgressPreference = 'SilentlyContinue'\r
$Root = [IO.Path]::GetFullPath($Root)\r
function Safe([string]$path) {\r
  $full = [IO.Path]::GetFullPath($path)\r
  if (!$full.StartsWith($Root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'path_escape' }\r
  $cursor = $full\r
  while ($cursor -and $cursor.Length -ge $Root.Length) {\r
    $item=Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue\r
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'symlink_refused' }\r
    $cursor = [IO.Path]::GetDirectoryName($cursor)\r
  }\r
  return $full\r
}\r
function Atomic([string]$name, $value) {\r
  $path = Safe (Join-Path $Root $name)\r
  $tmp = Safe ($path + '.tmp')\r
  [IO.File]::WriteAllText($tmp, ($value | ConvertTo-Json -Depth 12 -Compress), (New-Object Text.UTF8Encoding($false)))\r
  if ([IO.File]::Exists($path)) { [IO.File]::Replace($tmp, $path, [NullString]::Value) } else { [IO.File]::Move($tmp, $path) }\r
}\r
function Read([string]$name) { Get-Content -LiteralPath (Safe (Join-Path $Root $name)) -Raw | ConvertFrom-Json }\r
function Cancelled { if (Test-Path -LiteralPath (Safe "$Root/cancel")) { throw 'cancelled' } }\r
function Expired([long]$lease, [long]$now) { return $now -ge $lease }\r
function HashFile([string]$path) {\r
  $stream=[IO.File]::OpenRead((Safe $path))\r
  $hasher=[Security.Cryptography.SHA256]::Create()\r
  try { return [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }\r
  finally { $hasher.Dispose(); $stream.Dispose() }\r
}\r
function Verify([string]$path, [string]$hash) {\r
  if ($hash -notmatch '^[a-f0-9]{64}$' -or (HashFile $path) -cne $hash) { throw 'sha256_mismatch' }\r
}\r
function Download($item, [string]$path, [string]$stage) {\r
  Cancelled\r
  if ($item.url -notmatch '^https://(github.com/ggml-org/llama.cpp/releases/download/|huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/)') { throw 'download_url_refused' }\r
  $path = Safe $path\r
  Add-Type -AssemblyName System.Net.Http\r
  $client = New-Object Net.Http.HttpClient\r
  $client.Timeout = [TimeSpan]::FromSeconds(30)\r
  try {\r
    $response = $client.GetAsync($item.url, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()\r
    $response.EnsureSuccessStatusCode() | Out-Null\r
    $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()\r
    $file = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)\r
    try {\r
      $buffer = New-Object byte[] 1048576\r
      [long]$bytes = 0\r
      while ($true) {\r
        $pending = $stream.ReadAsync($buffer, 0, $buffer.Length)\r
        $until = [DateTime]::UtcNow.AddSeconds(30)\r
        while (!$pending.Wait(250)) { Cancelled; if([DateTime]::UtcNow -ge $until){throw 'download_read_timeout'} }\r
        $count = $pending.GetAwaiter().GetResult()\r
        if($count -eq 0){break}\r
        Cancelled\r
        $bytes += $count\r
        if ($bytes -gt [long]$item.bytes) { throw 'download_size_exceeded' }\r
        $file.Write($buffer, 0, $count)\r
        Atomic 'progress.json' @{stage=$stage; bytesDownloaded=$bytes; totalBytes=[long]$item.bytes}\r
      }\r
      if ($bytes -ne [long]$item.bytes) { throw 'download_size_mismatch' }\r
    } finally { $file.Dispose(); $stream.Dispose(); $response.Dispose() }\r
  } finally { $client.Dispose() }\r
  Atomic 'progress.json' @{stage='verifying';bytesDownloaded=$bytes;totalBytes=[long]$item.bytes}\r
  Verify $path $item.sha256\r
}\r
function ExpandVerified([string]$archive, [string]$destination) {\r
  Add-Type -AssemblyName System.IO.Compression.FileSystem\r
  $zip = [IO.Compression.ZipFile]::OpenRead((Safe $archive))\r
  try {\r
    foreach ($entry in $zip.Entries) {\r
      $name = $entry.FullName.Replace('\\','/')\r
      if ($name -match '(^/|:|(^|/)\\.\\.(/|$)|(^|/)(?i:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])([./]|$))') { throw 'unsafe_archive_entry' }\r
      $target = Safe (Join-Path $destination $name)\r
      if (!$target.StartsWith($destination + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'unsafe_archive_entry' }\r
      if ($name.EndsWith('/')) { [IO.Directory]::CreateDirectory($target) | Out-Null; continue }\r
      [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null\r
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $false)\r
    }\r
  } finally { $zip.Dispose() }\r
}\r
try {\r
  Safe "$Root/progress.json" | Out-Null\r
  switch ($Action) {\r
    'probe' {\r
      $cuda = [bool](Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue)\r
      $vulkan = Test-Path -LiteralPath "$env:WINDIR/System32/vulkan-1.dll"\r
      @{arch=if ([Environment]::Is64BitOperatingSystem -and $env:PROCESSOR_ARCHITECTURE -ne 'ARM64') {'x64'} else {'unsupported'}; acceleration=if($cuda){'cuda'}elseif($vulkan){'vulkan'}else{'cpu'}} | ConvertTo-Json -Compress\r
    }\r
    'install' {\r
      $plan = Read 'install.json'\r
      $lock = [IO.File]::Open((Safe "$Root/install.lock"), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)\r
      try {\r
        foreach ($name in @('runtime/binary.part','runtime/cudart.part','models/model.part')) { $p=Safe "$Root/$name"; if(Test-Path -LiteralPath $p){Remove-Item -LiteralPath $p -Force} }\r
        $stage = Safe "$Root/runtime/staging"\r
        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }\r
        [IO.Directory]::CreateDirectory($stage) | Out-Null\r
        if ($plan.binary) {\r
          Download $plan.binary "$Root/runtime/binary.part" 'binary'\r
          ExpandVerified "$Root/runtime/binary.part" $stage\r
          if ($plan.cudart) {\r
            Download $plan.cudart "$Root/runtime/cudart.part" 'binary'\r
            ExpandVerified "$Root/runtime/cudart.part" $stage\r
          }\r
          $bin = @(Get-ChildItem -LiteralPath $stage -Recurse -File -Filter llama-server.exe)\r
          if ($bin.Count -ne 1) { throw 'llama_server_missing' }\r
          $target = Safe "$Root/runtime/$($plan.binary.sha256)"\r
          if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath (Safe $target) -Recurse -Force }\r
          $relative = $bin[0].FullName.Substring($stage.Length)\r
          Move-Item -LiteralPath $stage -Destination $target\r
          Atomic 'binary.json' @{version=$plan.version;path=($target+$relative);acceleration=$plan.acceleration;sha256=$plan.binary.sha256}\r
        }\r
        if ($plan.model) {\r
          Download $plan.model "$Root/models/model.part" 'model'\r
          Cancelled\r
          $modelPath = Safe "$Root/models/$($plan.model.id).gguf"\r
          $part=Safe "$Root/models/model.part"\r
          if([IO.File]::Exists($modelPath)){[IO.File]::Replace($part,$modelPath,[NullString]::Value)}else{[IO.File]::Move($part,$modelPath)}\r
          Atomic "models/$($plan.model.id).json" @{id=$plan.model.id;sha256=$plan.model.sha256;bytes=$plan.model.bytes}\r
        }\r
        Atomic 'progress.json' @{stage='ready';bytesDownloaded=0;totalBytes=0}\r
      } finally {\r
        foreach ($name in @('runtime/binary.part','runtime/cudart.part','models/model.part')) { $p=Safe "$Root/$name"; if(Test-Path -LiteralPath $p){Remove-Item -LiteralPath $p -Force} }\r
        if(Test-Path -LiteralPath $stage){Remove-Item -LiteralPath (Safe $stage) -Recurse -Force}\r
        $lock.Dispose()\r
      }\r
    }\r
    'import' {\r
      $plan = Read 'import.json'\r
      $source = [IO.Path]::GetFullPath($plan.source)\r
      if ((Get-Item -LiteralPath $source).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'symlink_refused' }\r
      $part = Safe "$Root/models/import.part"\r
      try {\r
        [IO.File]::Copy($source, $part, $false)\r
        $stream=[IO.File]::OpenRead($part)\r
        try { $magic=New-Object byte[] 4; if($stream.Read($magic,0,4) -ne 4 -or [Text.Encoding]::ASCII.GetString($magic) -cne 'GGUF'){throw 'invalid_gguf'} } finally {$stream.Dispose()}\r
        $hash=HashFile $part\r
        $size=(Get-Item -LiteralPath $part).Length\r
        $target=Safe "$Root/models/$($plan.id).gguf"\r
        if([IO.File]::Exists($target)){[IO.File]::Replace($part,$target,[NullString]::Value)}else{[IO.File]::Move($part,$target)}\r
        Atomic "models/$($plan.id).json" @{id=$plan.id;sha256=$hash;bytes=$size;imported=$true}\r
      } finally {if(Test-Path -LiteralPath $part){Remove-Item -LiteralPath $part -Force}}\r
    }\r
    'serve' {\r
      $plan = Read 'serve.json'\r
      $lock = [IO.File]::Open((Safe "$Root/server.lock"), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)\r
      $process = $null\r
      try {\r
        $binary = Read 'binary.json'\r
        $exe = Safe $binary.path\r
        $model = Safe "$Root/models/$($plan.model).gguf"\r
        # ProcessStartInfo avoids a visible window; fixed flags, quoted file path only.\r
        $info = New-Object Diagnostics.ProcessStartInfo\r
        $info.FileName = $exe\r
        $info.UseShellExecute = $false\r
        $info.CreateNoWindow = $true\r
        $info.WorkingDirectory = [IO.Path]::GetDirectoryName($exe)\r
        $info.Arguments = '--host 127.0.0.1 --port 18765 --ctx-size 8192 --parallel 1 --n-gpu-layers ' + $(if($binary.acceleration -eq 'cpu'){'0'}else{'99'}) + ' --alias ' + $plan.model + ' --model "' + $model + '"'\r
        $process=Start-Process -FilePath $exe -ArgumentList $info.Arguments -WorkingDirectory $info.WorkingDirectory -WindowStyle Hidden -RedirectStandardOutput (Safe "$Root/runtime/server.log") -RedirectStandardError (Safe "$Root/runtime/server-error.log") -PassThru\r
        Atomic 'server.json' @{state='starting';model=$plan.model;token=$plan.token;pid=$process.Id}\r
        while (!$process.HasExited) {\r
          $lease=[long](Get-Content -LiteralPath (Safe "$Root/lease") -Raw)\r
          if ((Test-Path -LiteralPath (Safe "$Root/stop")) -or (Expired $lease ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()))) { break }\r
          Start-Sleep -Milliseconds 500\r
        }\r
      } finally {\r
        if ($process -and !$process.HasExited) { $process.Kill(); $process.WaitForExit() }\r
        Atomic 'server.json' @{state='stopped';model=$plan.model;token=$plan.token}\r
        $lock.Dispose()\r
      }\r
    }\r
    'wait' {\r
      $until=[DateTime]::UtcNow.AddMilliseconds([int]$Argument)\r
      do {\r
        try {\r
          $health=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:18765/health' -TimeoutSec 2\r
          if ($health.StatusCode -eq 200) { exit 0 }\r
        } catch {}\r
        if ((Test-Path -LiteralPath (Safe "$Root/server.json")) -and (Read 'server.json').state -eq 'stopped') { throw 'server_exited' }\r
        Start-Sleep -Milliseconds 200\r
      } while ([DateTime]::UtcNow -lt $until)\r
      throw 'startup_timeout'\r
    }\r
    'stopped' {\r
      for($i=0;$i -lt 10;$i++) { if((Read 'server.json').state -eq 'stopped'){exit 0}; Start-Sleep -Milliseconds 500 }\r
      throw 'stop_timeout'\r
    }\r
    default { throw 'unknown_worker_action' }\r
  }\r
} catch {\r
  if ($Action -eq 'install') { Atomic 'progress.json' @{stage='error';bytesDownloaded=0;totalBytes=0;error=$_.Exception.Message} }\r
  [Console]::Error.WriteLine($_.Exception.Message)\r
  exit 1\r
}\r
`;

// ../codeterm-plugins/rotterdom/runtime/worker.sh.txt
var worker_sh_default = `#!/bin/sh
set -eu
root=$1
action=$2
cd "$root"
# The host canonicalizes the instance root. Refuse links in every managed subtree.
if [ -L "$root" ] || [ -n "$(find runtime models -type l -print -quit)" ]; then echo symlink_refused >&2; exit 1; fi
atomic() { printf '%s\\n' "$2" > "$1.tmp"; mv -f "$1.tmp" "$1"; }
progress() { atomic progress.json "{\\"stage\\":\\"$1\\",\\"bytesDownloaded\\":$2,\\"totalBytes\\":$3}"; }
check_cancel() { [ ! -f cancel ] || { echo cancelled >&2; return 1; }; }
hash() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1; else shasum -a 256 "$1" | cut -d ' ' -f 1; fi; }
verify() { [ "$(hash "$1")" = "$2" ] || { echo sha256_mismatch >&2; return 1; }; }
expired() { [ "$2" -ge "$1" ]; }
download() {
  check_cancel
  url=$1 dest=$2 expected=$3 size=$4 stage=$5
  case "$url" in https://github.com/ggml-org/llama.cpp/releases/download/*|https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/*) ;; *) echo download_url_refused >&2; return 1;; esac
  curl --fail --location --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 1800 --silent --show-error --output "$dest" "$url" &
  transfer=$!
  while kill -0 "$transfer" 2>/dev/null; do
    if [ -f cancel ]; then kill "$transfer" 2>/dev/null || :; wait "$transfer" || :; transfer=''; echo cancelled >&2; return 1; fi
    bytes=0; if [ -f "$dest" ]; then bytes=$(wc -c < "$dest" | tr -d ' '); fi
    if [ "$bytes" -gt "$size" ]; then kill "$transfer" 2>/dev/null || :; wait "$transfer" || :; transfer=''; echo download_size_exceeded >&2; return 1; fi
    progress "$stage" "$bytes" "$size"
    sleep 1
  done
  if wait "$transfer"; then transfer=''; else transfer=''; return 1; fi
  bytes=$(wc -c < "$dest" | tr -d ' ')
  [ "$bytes" -eq "$size" ] || { echo download_size_mismatch >&2; return 1; }
  progress verifying "$bytes" "$size"
  verify "$dest" "$expected"
}
case "$action" in
probe)
  case "$(uname -m)" in x86_64|amd64) arch=x64;; aarch64|arm64) arch=arm64;; *) arch=unsupported;; esac
  case "$(uname -s)" in Darwin) accel=metal;; *) accel=cpu;; esac
  printf '{"arch":"%s","acceleration":"%s"}\\n' "$arch" "$accel"
  ;;
install)
  if ! mkdir install-lock 2>/dev/null; then echo lock_busy >&2; exit 1; fi
  cleanup() {
    result=$?
    trap - EXIT HUP INT TERM
    if [ "\${transfer:-}" ]; then kill "$transfer" 2>/dev/null || :; fi
    rm -f runtime/binary.part models/model.part
    rm -rf runtime/staging
    rmdir install-lock
    if [ "$result" -ne 0 ]; then atomic progress.json '{"stage":"error","bytesDownloaded":0,"totalBytes":0,"error":"install_failed: see worker stderr"}'; fi
    exit "$result"
  }
  trap cleanup EXIT HUP INT TERM
  if [ -n "\${R_BINARY_URL:-}" ]; then
    download "$R_BINARY_URL" runtime/binary.part "$R_BINARY_SHA" "$R_BINARY_BYTES" binary
    # Only pinned upstream archives are extracted. Reject absolute/traversal entries and links first.
    tar -tzf runtime/binary.part > runtime/entries
    if LC_ALL=C grep -E '(^/|(^|/)\\.\\.(/|$)|\\\\)' runtime/entries >/dev/null; then echo unsafe_archive_entry >&2; exit 1; fi
    tar -tvzf runtime/binary.part > runtime/types
    if LC_ALL=C grep -E '(^h| -> (/|.*\\.\\./))' runtime/types >/dev/null; then echo archive_links_refused >&2; exit 1; fi
    mkdir -p runtime/staging
    tar -xzf runtime/binary.part -C runtime/staging
    # Upstream shared-library symlinks are materialized, so later path checks stay strict.
    cp -RL runtime/staging runtime/materialized
    rm -rf runtime/staging
    mv runtime/materialized runtime/staging
    check_cancel
    # The digest comes from the sealed built-in catalogue, never owner input.
    case "$R_BINARY_SHA" in *[!a-f0-9]*|'') echo invalid_binary_digest >&2; exit 1;; esac
    [ "\${#R_BINARY_SHA}" -eq 64 ] || exit 1
    if [ -e "runtime/$R_BINARY_SHA" ]; then rm -rf "runtime/$R_BINARY_SHA"; fi
    mv runtime/staging "runtime/$R_BINARY_SHA"
  fi
  if [ -n "\${R_MODEL_URL:-}" ]; then
    download "$R_MODEL_URL" models/model.part "$R_MODEL_SHA" "$R_MODEL_BYTES" model
    check_cancel
    mv -f models/model.part "models/$R_MODEL_ID.gguf"
  fi
  progress ready 0 0
  ;;
import)
  part=models/import.part
  trap 'rm -f "$part"' EXIT HUP INT TERM
  [ ! -L "$R_SOURCE" ] || { echo symlink_refused >&2; exit 1; }
  [ -f "$R_SOURCE" ] || { echo invalid_import_file >&2; exit 1; }
  cp "$R_SOURCE" "$part"
  [ "$(dd if="$part" bs=1 count=4 2>/dev/null)" = GGUF ] || { echo invalid_gguf >&2; exit 1; }
  digest=$(hash "$part")
  size=$(wc -c < "$part" | tr -d ' ')
  mv -f "$part" "models/$R_MODEL_ID.gguf"
  printf '{"id":"%s","sha256":"%s","bytes":%s,"imported":true}\\n' "$R_MODEL_ID" "$digest" "$size" > "models/$R_MODEL_ID.json.tmp"
  mv -f "models/$R_MODEL_ID.json.tmp" "models/$R_MODEL_ID.json"
  ;;
serve)
  if ! mkdir server-lock 2>/dev/null; then echo server_busy >&2; exit 1; fi
  child=''
  cleanup() {
    trap - EXIT HUP INT TERM
    if [ -n "$child" ]; then kill "$child" 2>/dev/null || :; wait "$child" 2>/dev/null || :; fi
    atomic server.json "{\\"state\\":\\"stopped\\",\\"token\\":\\"$R_TOKEN\\",\\"model\\":\\"$R_MODEL_ID\\"}"
    rmdir server-lock
  }
  trap cleanup EXIT HUP INT TERM
  export LD_LIBRARY_PATH="$(dirname "$R_EXECUTABLE")\${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  export DYLD_LIBRARY_PATH="$(dirname "$R_EXECUTABLE")\${DYLD_LIBRARY_PATH:+:$DYLD_LIBRARY_PATH}"
  "$R_EXECUTABLE" --host 127.0.0.1 --port 18765 --ctx-size 8192 --parallel 1 --n-gpu-layers "$R_GPU_LAYERS" --alias "$R_MODEL_ID" --model "$root/models/$R_MODEL_ID.gguf" > runtime/server.log 2>&1 &
  child=$!
  atomic server.json "{\\"state\\":\\"starting\\",\\"token\\":\\"$R_TOKEN\\",\\"model\\":\\"$R_MODEL_ID\\"}"
  while kill -0 "$child" 2>/dev/null; do
    [ ! -f stop ] || break
    expiry=$(cat lease)
    if expired "$expiry" "$(($(date +%s) * 1000))"; then break; fi
    sleep 1
  done
  ;;
wait)
  attempts=$(( ($3 + 999) / 1000 ))
  while [ "$attempts" -gt 0 ]; do
    if curl --fail --silent --max-time 1 --noproxy '*' http://127.0.0.1:18765/health >/dev/null; then exit 0; fi
    if [ -f server.json ] && grep '"state":"stopped"' server.json >/dev/null; then echo server_exited >&2; exit 1; fi
    attempts=$((attempts - 1)); sleep 1
  done
  echo startup_timeout >&2; exit 1
  ;;
stopped)
  count=5
  while [ "$count" -gt 0 ]; do
    if grep '"state":"stopped"' server.json >/dev/null; then exit 0; fi
    count=$((count - 1)); sleep 1
  done
  echo stop_timeout >&2; exit 1
  ;;
*) echo unknown_worker_action >&2; exit 1;;
esac
`;

// ../codeterm-plugins/rotterdom/src/catalogue.ts
var RELEASE = "b12843";
var DEFAULT_MODEL = "qwen2.5-3b-instruct-q4_k_m";
var MODELS = [{
  id: DEFAULT_MODEL,
  bytes: 2104932768,
  url: "https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/cc1e68eea5f05f88f41a6de1fc73110178f23715/qwen2.5-3b-instruct-q4_k_m.gguf",
  sha256: "626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d"
}];
var asset = (name, sha256, bytes) => ({
  name,
  sha256,
  bytes,
  url: `https://github.com/ggml-org/llama.cpp/releases/download/${RELEASE}/${name}`
});
var BINARIES = {
  "windows-x64-cpu": asset("llama-b12843-bin-win-cpu-x64.zip", "53cc9a5e7a796398a86b0665ff07a360735ad070ee13e4fdd69f68950ff1b44c", 25413702),
  "windows-x64-vulkan": asset("llama-b12843-bin-win-vulkan-x64.zip", "36c21a6f74695b573a9099cc78073d2b880e01c71faf43414c2bc3c1dea90826", 39399534),
  "windows-x64-cuda": asset("llama-b12843-bin-win-cuda-12.4-x64.zip", "6acae41f998f7a30f173a8c4dbe2a5bbd2341af04474106090754cfc703df43c", 371649992),
  "windows-x64-cudart": asset("cudart-llama-bin-win-cuda-12.4-x64.zip", "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6", 391443627),
  "macos-arm64-metal": asset("llama-b12843-bin-macos-arm64.tar.gz", "4804463fe30a0800df83cca3d96f0d5227ef1be6319a7544b70220bfc15c48e4", 16960908),
  "linux-x64-cpu": asset("llama-b12843-bin-ubuntu-x64.tar.gz", "742c6c06c363a6f58812d3bef9862a98d3c204ee167cc22edfaa9b1b9e9d386f", 23590717),
  "linux-arm64-cpu": asset("llama-b12843-bin-ubuntu-arm64.tar.gz", "4ace35cde990a8b8543097a7c8264d6cc3af520b6699414d8283738fd9ad1999", 19133081)
};
function modelId(id) {
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(id) || id.includes("..") || id.endsWith(".") || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)/i.test(id)) throw new Error("invalid_model_id");
  return id;
}

// ../codeterm-plugins/rotterdom/src/toolspec.ts
var TOOL_SPECS = [
  { name: "shell", description: "Run an arbitrary shell command in the profile root. Shell can write and is not filesystem-confined.", required: ["command"] },
  { name: "read_file", description: "Read a bounded UTF-8 file under the profile root.", required: ["path"] },
  { name: "write_file", description: "Create or replace a file. expected must equal its entire current content (empty for a new file).", required: ["path", "content", "expected"] },
  { name: "edit_file", description: "Replace one unique occurrence after checking the entire current content against expected.", required: ["path", "old", "new", "expected"] },
  { name: "glob", description: "List files matching a root-relative glob (*, **, ?).", required: ["pattern"] },
  { name: "search", description: "Find literal text in root-confined files.", required: ["text"], optional: ["pattern"] },
  { name: "identify", description: "Identify this Domios instance.", required: [] },
  { name: "tab_list", description: "List Domios tabs.", required: [] },
  { name: "plan_list", description: "List Domios plans in this workspace.", required: [] },
  { name: "mem_search", description: "Search Domios memory.", required: ["query"] },
  { name: "blueprint_list", description: "List this caller's Blueprints.", required: [] },
  { name: "tab_read", description: "Read a profile-approved tab.", required: ["tab"] },
  { name: "tab_describe", description: "Describe a profile-approved tab.", required: ["tab", "description"] },
  { name: "send", description: "Send a message to a profile-approved agent tab.", required: ["tab", "text"] },
  { name: "plan_report", description: "Report to a profile-approved plan.", required: ["plan", "text"] },
  { name: "report", description: "Report to this agent's assigned parent and task.", required: ["text"] },
  { name: "blueprint_input", description: "Submit text to a profile-approved Blueprint.", required: ["blueprint", "text"] },
  { name: "blueprint_stop", description: "Stop a profile-approved Blueprint.", required: ["blueprint"] }
];
function checkToolArgs(name, raw) {
  const spec = TOOL_SPECS.find((t) => t.name === name);
  if (!spec) throw new Error(`unknown tool: ${name}`);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("arguments must be an object");
  const args = raw;
  for (const key of Object.keys(args)) {
    if (![...spec.required, ...spec.optional || []].includes(key) || typeof args[key] !== "string") {
      throw new Error(`invalid argument: ${key}`);
    }
  }
  for (const key of spec.required) if (typeof args[key] !== "string") throw new Error(`missing argument: ${key}`);
  return args;
}
function openAiTools(names) {
  return TOOL_SPECS.filter((t) => names.includes(t.name)).map((t) => ({ type: "function", function: {
    name: t.name,
    description: t.description,
    parameters: {
      type: "object",
      properties: Object.fromEntries([...t.required, ...t.optional || []].map((k) => [k, { type: "string" }])),
      required: t.required,
      additionalProperties: false
    }
  } }));
}

// ../codeterm-plugins/rotterdom/src/policy.ts
var WRITERS = /* @__PURE__ */ new Set(["shell", "write_file", "edit_file", "tab_describe", "send", "plan_report", "report", "blueprint_input", "blueprint_stop"]);
function permitted(profile, name, rootWritable = true) {
  return TOOL_SPECS.some((t) => t.name === name) && profile.allow.includes(name) && !profile.deny.includes(name) && !profile.deny.includes("*") && !(profile.readOnly && WRITERS.has(name)) && (rootWritable || !["shell", "write_file", "edit_file"].includes(name));
}
function offeredTools(profile, rootWritable = true) {
  return TOOL_SPECS.map((t) => t.name).filter((name) => permitted(profile, name, rootWritable));
}
function inside(root2, path3, windows2 = false) {
  const norm = (s) => {
    const value = s.replace(/\\/g, "/").replace(/\/+$/, "");
    return windows2 ? value.toLowerCase() : value;
  };
  const r = norm(root2), p = norm(path3);
  return p === r || p.startsWith(`${r}/`);
}
function relativePath(root2, path3) {
  if (!path3 || /[\x00-\x1f]/.test(path3) || /^[\\/]|^[A-Za-z]:/.test(path3)) throw new Error("path must be root-relative");
  const parts = path3.replace(/\\/g, "/").split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || /[:]/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p) || /[. ]$/.test(p))) throw new Error("unsafe path");
  return `${root2.replace(/[\\/]+$/, "")}/${parts.join("/")}`;
}
function edited(content, expected, old, replacement) {
  if (content !== expected) throw new Error("stale content");
  if (!old || content.indexOf(old) < 0 || content.indexOf(old) !== content.lastIndexOf(old)) throw new Error("edit requires one unique match");
  return content.replace(old, () => replacement);
}
function globPattern(pattern) {
  if (pattern.length > 256) throw new Error("glob too long");
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === "*" && pattern[i + 1] === "*") {
      i++;
      if (pattern[i + 1] === "/") {
        i++;
        out += "(?:.*/)?";
      } else out += ".*";
    } else if (pattern[i] === "*") out += "[^/]*";
    else if (pattern[i] === "?") out += "[^/]";
    else out += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}

// ../codeterm-plugins/rotterdom/src/managed.ts
var MANAGED_URL = "http://127.0.0.1:18765/v1";
var root = () => host.dataDir().replace(/\\/g, "/").replace(/\/$/, "") + "/rotterdom";
var windows = () => host.platform() === "windows";
var mutating = false;
var mutation = "";
var starting = false;
var serving = null;
var leases = /* @__PURE__ */ new Map();
var leaseCounter = 0;
function* serverState() {
  const state = yield* read("server.json");
  const job = yield* read("server-job.json");
  if (job) {
    const result2 = yield* ioValue({ op: "execPoll", job: job.jobId });
    if (result2.done || result2.error) return { state: "stopped", model: state?.model };
    serving = job.jobId;
    return state || { state: "starting" };
  }
  return state;
}
function runtimeConfig() {
  const value = JSON.parse(host.settingsJson() || "{}").runtime || {};
  const idleMs = value.idleTimeoutMs ?? 6e5;
  if (!Number.isInteger(idleMs) || idleMs < 1e3 || idleMs > 864e5) throw new Error("invalid_runtime_idle_timeout");
  if (value.acceleration && !["auto", "cpu", "cuda", "vulkan", "metal"].includes(value.acceleration)) throw new Error("invalid_runtime_acceleration");
  return { idleMs, acceleration: value.acceleration || "auto" };
}
function* path(name) {
  const target = relativePath(root(), name);
  let current = root();
  const parts = ["", ...name.split("/")];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part) current += "/" + part;
    const link = yield* host.io.fs.isSymlink(current);
    if (link === true || (yield* host.io.fs.fileExists(current)) && link !== false) throw new Error("symlink_refused");
    const canonical = yield* host.io.fs.canonicalPath(current);
    if (canonical && !inside(host.dataDir(), canonical, windows())) throw new Error("instance_path_escape");
  }
  return target;
}
function* read(name) {
  const text = yield* host.io.fs.readFileHead(yield* path(name), 65537);
  if (!text) return null;
  if (text.length > 65536) throw new Error("runtime_state_too_large");
  return JSON.parse(text);
}
function* write(name, value) {
  if (!(yield* host.io.fs.writeFileAtomic(yield* path(name), JSON.stringify(value)))) throw new Error("runtime_state_write_refused");
}
function* remove(name) {
  const p = yield* path(name);
  if ((yield* host.io.fs.fileExists(p)) && !(yield* host.io.fs.removeFile(p))) throw new Error("runtime_cleanup_refused");
}
function* prepare() {
  const dirs = ["runtime", "models"];
  for (let i = 0; i < dirs.length; i++) {
    const p = yield* path(dirs[i]);
    if (!(yield* host.io.fs.makeDirs(p))) throw new Error("runtime_directory_refused");
  }
  const name = windows() ? "worker.ps1" : "worker.sh";
  const source = (windows() ? worker_ps1_default : worker_sh_default).replace(/\r\n/g, "\n");
  if (!(yield* host.io.fs.writeFileAtomic(yield* path(name), source))) throw new Error("runtime_worker_write_refused");
}
function worker(action, argument = "", env = {}) {
  return {
    bin: windows() ? "powershell.exe" : "sh",
    args: windows() ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", root() + "/worker.ps1", root(), action, argument] : [root() + "/worker.sh", root(), action, argument],
    env,
    timeoutMs: 18e5
  };
}
function checked(result2) {
  if (result2.error || result2.code !== 0) throw new Error(result2.error || result2.stderr || `runtime_worker_exit_${result2.code}`);
  return result2;
}
function* probe() {
  const script = windows() ? `$cuda=[bool](Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue); $vulkan=Test-Path -LiteralPath "$env:WINDIR/System32/vulkan-1.dll"; @{arch=if([Environment]::Is64BitOperatingSystem -and $env:PROCESSOR_ARCHITECTURE -ne 'ARM64'){'x64'}else{'unsupported'};acceleration=if($cuda){'cuda'}elseif($vulkan){'vulkan'}else{'cpu'}} | ConvertTo-Json -Compress` : `case "$(uname -m)" in x86_64|amd64) arch=x64;; aarch64|arm64) arch=arm64;; *) arch=unsupported;; esac; case "$(uname -s)" in Darwin) accel=metal;; *) accel=cpu;; esac; printf '{"arch":"%s","acceleration":"%s"}\\n' "$arch" "$accel"`;
  return JSON.parse(checked(yield* host.io.exec({
    bin: windows() ? "powershell.exe" : "sh",
    args: windows() ? ["-NoProfile", "-NonInteractive", "-Command", script] : ["-c", script],
    timeoutMs: 5e3
  })).stdout || "{}");
}
function* installedModels() {
  const models2 = [];
  const entries = yield* host.io.fs.readDir(yield* path("models"));
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry.name.endsWith(".json")) continue;
    const id = modelId(entry.name.slice(0, -5));
    const record = yield* read(`models/${id}.json`);
    if (record?.id === id && /^[a-f0-9]{64}$/.test(record.sha256) && (yield* host.io.fs.fileExists(yield* path(`models/${id}.gguf`)))) models2.push(record);
  }
  return models2;
}
function* availableManagedModels() {
  return (yield* installedModels()).map((m) => m.id);
}
function* activeModel() {
  const selected = yield* read("selected.json");
  return selected ? modelId(selected.id) : DEFAULT_MODEL;
}
function* binary() {
  const value = yield* read("binary.json");
  if (!value) return null;
  const prefix = root() + "/";
  const p = value.path.replace(/\\/g, "/");
  if (!p.startsWith(prefix) || !(yield* host.io.fs.fileExists(yield* path(p.slice(prefix.length))))) return null;
  return value;
}
function* refreshInstall() {
  const job = yield* read("install-job.json");
  if (!job) return;
  const result2 = yield* ioValue({ op: "execPoll", job: job.jobId });
  if (!result2.done && !result2.error) return;
  try {
    checked(result2);
    const progress = yield* read("progress.json");
    if (progress?.stage !== "ready") throw new Error(progress?.error || "install_incomplete");
    if (job.binary) {
      const directory = `runtime/${job.binary.sha256}`;
      const found = (yield* host.io.fs.walkDir(yield* path(directory), 8)).filter((e) => e.isFile && e.name === (windows() ? "llama-server.exe" : "llama-server"));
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
function* status() {
  yield* refreshInstall();
  const installed = yield* binary();
  let hardware;
  try {
    hardware = yield* probe();
  } catch (error) {
    hardware = { error: String(error) };
  }
  const server = yield* serverState();
  let state = server?.state || "stopped";
  if (state !== "stopped") {
    const health = yield* host.io.fetch({ url: MANAGED_URL.replace(/\/v1$/, "/health"), timeoutMs: 1e3 });
    state = health.status === 200 ? "ready" : "starting";
  }
  const lease = Number(yield* host.io.fs.readFileHead(yield* path("lease"), 32));
  return {
    binary: installed ? { installed: true, ...installed } : { installed: false, version: RELEASE },
    models: yield* installedModels(),
    catalogue: MODELS,
    activeModel: yield* activeModel(),
    server: { state, url: MANAGED_URL, model: server?.model, idleCountdownMs: state === "stopped" ? 0 : Math.max(0, lease - host.unixNowMs()) },
    acceleration: { detected: hardware, installed: installed?.acceleration || null, configured: runtimeConfig().acceleration },
    diskRequirements: { freeBytes: 5e9, defaultModelBytes: MODELS[0].bytes },
    requirements: "Windows x64: PowerShell/.NET; macOS arm64 or Linux x64/arm64: sh, curl, tar, SHA-256 utility. No LM Studio, Ollama or Python."
  };
}
function* install(args) {
  if (!args.includes("--consent")) throw new Error("consent_required: Explain the ~2.1 GB model download, ~5 GB disk requirement and local subprocesses, then obtain owner approval before runtime-install --consent. This flag is not a host permission grant.");
  const ids = args.filter((a) => a !== "--consent");
  if (args.filter((a) => a === "--consent").length !== 1 || ids.length > 1) throw new Error("usage: runtime-install [model-id] --consent");
  const model = MODELS.find((m) => m.id === (ids[0] || DEFAULT_MODEL));
  if (!model) throw new Error("unknown_remote_model: custom GGUFs use runtime-import");
  yield* prepare();
  yield* refreshInstall();
  if (yield* read("install-job.json")) throw new Error("runtime_install_busy");
  const server = yield* serverState();
  if (server && server.state !== "stopped") throw new Error("runtime_server_busy: stop before installation");
  const hardware = yield* probe();
  const acceleration = runtimeConfig().acceleration === "auto" ? hardware.acceleration : runtimeConfig().acceleration;
  const key = `${host.platform()}-${hardware.arch}-${acceleration}`;
  const chosen = BINARIES[key];
  if (!chosen) throw new Error(`unsupported_runtime_platform: ${key}`);
  const existing = yield* binary();
  const neededBinary = existing?.sha256 === chosen.sha256 ? void 0 : chosen;
  const neededModel = (yield* installedModels()).some((m) => m.id === model.id && m.sha256 === model.sha256) ? void 0 : model;
  if (!neededBinary && !neededModel) return { outcome: "already_installed", model: model.id };
  yield* remove("cancel");
  const cudart = acceleration === "cuda" && neededBinary ? BINARIES["windows-x64-cudart"] : void 0;
  yield* write("install.json", { binary: neededBinary, model: neededModel, cudart, version: RELEASE, acceleration });
  yield* write("progress.json", { stage: neededBinary ? "binary" : "model", bytesDownloaded: 0, totalBytes: (neededBinary || neededModel).bytes });
  const env = {
    R_BINARY_URL: neededBinary?.url || "",
    R_BINARY_SHA: chosen.sha256,
    R_BINARY_BYTES: String(chosen.bytes),
    R_MODEL_URL: neededModel?.url || "",
    R_MODEL_SHA: model.sha256,
    R_MODEL_BYTES: String(model.bytes),
    R_MODEL_ID: model.id
  };
  const result2 = yield* ioValue({ op: "execStart", options: worker("install", "", env) });
  if (!result2.jobId) {
    yield* write("progress.json", { stage: "error", bytesDownloaded: 0, totalBytes: 0, error: result2.error || "runtime_install_start_refused" });
    throw new Error(result2.error || "runtime_install_start_refused");
  }
  try {
    yield* write("install-job.json", { jobId: result2.jobId, binary: neededBinary, model: neededModel, acceleration });
  } catch (error) {
    yield* ioValue({ op: "execClose", job: result2.jobId });
    throw error;
  }
  return { outcome: "started", model: model.id, next: "Poll runtime-progress" };
}
function managedEndpoint(id = "managed") {
  return { id, managed: true, baseUrl: MANAGED_URL, models: [DEFAULT_MODEL] };
}
function* touchManaged(remainingMs = 0) {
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
function* acquireManaged(remainingMs) {
  const id = String(++leaseCounter);
  leases.set(id, host.unixNowMs() + remainingMs);
  try {
    yield* touchManaged();
  } catch (error) {
    leases.delete(id);
    throw error;
  }
  return id;
}
function* releaseManaged(id) {
  if (id) leases.delete(id);
  yield* touchManaged();
}
function* stopManaged() {
  yield* prepare();
  yield* serverState();
  yield* write("stop", true);
  if (serving) {
    yield* ioValue({ op: "awaitJob", job: serving });
    yield* ioValue({ op: "execClose", job: serving });
    serving = null;
  } else {
    const server = yield* read("server.json");
    if (server && server.state !== "stopped") checked(yield* host.io.exec({ ...worker("stopped"), timeoutMs: 7e3 }));
  }
  yield* write("server.json", { state: "stopped" });
  yield* remove("server-job.json");
  return { outcome: "stopped" };
}
function* ensureManaged(remainingMs = 12e4) {
  if (starting || mutation && !["runtime-start", "runtime-test"].includes(mutation)) throw new Error("runtime_start_busy");
  starting = true;
  try {
    yield* prepare();
    yield* refreshInstall();
    if (yield* read("install-job.json")) throw new Error("runtime_install_busy");
    const installed = yield* binary();
    const selected = yield* activeModel();
    if (!installed || !(yield* installedModels()).some((m) => m.id === selected)) throw new Error("runtime_not_installed: run runtime-install --consent");
    const server = yield* serverState();
    if (server && server.state !== "stopped" && server.model !== selected) throw new Error("runtime_model_busy: stop before selecting another model");
    yield* touchManaged(Math.min(remainingMs, 12e4));
    if (!server || server.state === "stopped") {
      const occupied = yield* host.io.fetch({ url: "http://127.0.0.1:18765/health", timeoutMs: 500 });
      if (occupied.status) throw new Error("runtime_port_in_use");
      yield* remove("stop");
      const token = host.unixNowMs().toString(36) + Math.random().toString(36).slice(2);
      yield* write("serve.json", { model: selected, token });
      yield* write("server.json", { state: "starting", model: selected, token });
      const result2 = yield* ioValue({ op: "execStart", options: {
        ...worker("serve", "", { R_EXECUTABLE: installed.path, R_MODEL_ID: selected, R_TOKEN: token, R_GPU_LAYERS: installed.acceleration === "cpu" ? "0" : "99" }),
        timeoutMs: 864e5
      } });
      if (!result2.jobId) {
        yield* write("server.json", { state: "stopped", model: selected });
        throw new Error(result2.error || "runtime_start_refused");
      }
      serving = result2.jobId;
      try {
        yield* write("server-job.json", { jobId: serving });
      } catch (error) {
        yield* ioValue({ op: "execClose", job: serving });
        serving = null;
        throw error;
      }
    }
    checked(yield* host.io.exec({ ...worker("wait", String(Math.max(1, Math.min(12e4, remainingMs)))), timeoutMs: Math.max(1, Math.min(125e3, remainingMs)) }));
    if (serving) {
      const running = yield* ioValue({ op: "execPoll", job: serving });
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
function* selectManaged(id) {
  if (starting) throw new Error("runtime_start_busy");
  modelId(id);
  if (!(yield* installedModels()).some((m) => m.id === id)) throw new Error("model_not_installed");
  if (yield* read("install-job.json")) throw new Error("runtime_install_busy");
  const server = yield* serverState();
  if (server && server.state !== "stopped") throw new Error("runtime_server_busy: stop before selecting");
  yield* write("selected.json", { id });
  return { activeModel: id };
}
function* importModel(source, id) {
  modelId(id);
  if (!/^(\/|[A-Za-z]:[\\/])/.test(source) || /(^|[\\/])\.\.([\\/]|$)|[\x00-\x1f]/.test(source) || /:/.test(source.replace(/^[A-Za-z]:/, "")) || source.replace(/\\/g, "/").split("/").some((p) => /^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)/i.test(p))) throw new Error("import_path_refused");
  const canonical = yield* host.io.fs.canonicalPath(source);
  if (!canonical || (yield* host.io.fs.isSymlink(source)) !== false) throw new Error("import_path_refused");
  yield* prepare();
  yield* refreshInstall();
  if (yield* read("install-job.json")) throw new Error("runtime_install_busy");
  const server = yield* serverState();
  if (server && server.state !== "stopped") throw new Error("runtime_server_busy");
  yield* write("import.json", { source: canonical, id });
  checked(yield* host.io.exec(worker("import", "", { R_SOURCE: canonical, R_MODEL_ID: id })));
  return { imported: id, next: `runtime-select ${id}` };
}
function* testModel(id) {
  if (id && id !== (yield* activeModel())) yield* selectManaged(id);
  const started = host.unixNowMs();
  const model = yield* ensureManaged();
  let out;
  try {
    const result2 = yield* host.io.fetch({
      url: MANAGED_URL + "/chat/completions",
      method: "POST",
      timeoutMs: 3e4,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: 0,
        seed: 1,
        max_tokens: 32,
        messages: [{ role: "user", content: 'Return {"ok":true}.' }],
        response_format: { type: "json_schema", json_schema: {
          name: "smoke",
          strict: true,
          schema: { type: "object", properties: { ok: { type: "boolean", enum: [true] } }, required: ["ok"], additionalProperties: false }
        } }
      })
    });
    if (result2.error || result2.status !== 200) throw new Error(result2.error || `HTTP ${result2.status}`);
    const completion = JSON.parse(result2.body || "{}");
    const value = JSON.parse(completion.choices?.[0]?.message?.content || "null");
    if (!value || value.ok !== true || Object.keys(value).length !== 1 || completion.choices?.[0]?.finish_reason === "length") throw new Error("json_schema_smoke_failed");
    out = { pass: true, latencyMs: host.unixNowMs() - started, model };
  } catch (error) {
    out = { pass: false, latencyMs: host.unixNowMs() - started, model, error: String(error) };
  }
  yield* touchManaged();
  return out;
}
function* onRuntimeCommand(ctx) {
  const args = ctx.args || [];
  if (ctx.body?.trim()) return { error: "runtime_commands_do_not_accept_body" };
  const readonly = ["help", "runtime-status", "runtime-progress"].includes(ctx.verb);
  if (!readonly && (mutating || starting)) return { error: "runtime_command_busy" };
  if (!readonly) {
    mutating = true;
    mutation = ctx.verb;
  }
  let out;
  try {
    let value;
    if (ctx.verb === "runtime-install") value = yield* install(args);
    else if (ctx.verb === "runtime-import" && args.length === 2) value = yield* importModel(args[0], args[1]);
    else if (ctx.verb === "runtime-select" && args.length === 1) value = yield* selectManaged(args[0]);
    else if (ctx.verb === "runtime-test" && args.length <= 1) value = yield* testModel(args[0]);
    else if (args.length) throw new Error("invalid_runtime_arguments");
    else if (ctx.verb === "help") value = {
      defaultModel: DEFAULT_MODEL,
      catalogue: MODELS,
      customModel: "runtime-import <absolute-local-gguf-path> domios-concierge-lora",
      commands: ["runtime-status", "runtime-install [model-id] --consent", "runtime-progress", "runtime-cancel", "runtime-select <model-id>", "runtime-import <path> <model-id>", "runtime-start", "runtime-stop", "runtime-test [model-id]", "help"],
      consent: "Obtain explicit owner approval for ~2.1 GB download, ~5 GB free disk and local subprocess execution before passing --consent. Host permission grants remain required."
    };
    else if (ctx.verb === "runtime-status") value = yield* status();
    else if (ctx.verb === "runtime-progress") {
      yield* refreshInstall();
      value = (yield* read("progress.json")) || { stage: "ready", bytesDownloaded: 0, totalBytes: 0, installed: false };
    } else if (ctx.verb === "runtime-cancel") {
      yield* write("cancel", true);
      value = { outcome: "cancellation_requested", next: "Poll runtime-progress until error: cancelled and partial files are removed" };
    } else if (ctx.verb === "runtime-start") value = { model: yield* ensureManaged(), url: MANAGED_URL };
    else if (ctx.verb === "runtime-stop") value = yield* stopManaged();
    else throw new Error("unknown_runtime_verb");
    out = { result: JSON.stringify(value) };
  } catch (error) {
    out = { error: String(error) };
  }
  if (!readonly) {
    mutating = false;
    mutation = "";
  }
  return out;
}

// ../codeterm-plugins/rotterdom/src/config.ts
function settings() {
  const value = JSON.parse(host.settingsJson() || "{}");
  if (value.endpoints === void 0 || Array.isArray(value.endpoints) && !value.endpoints.length) {
    value.endpoints = value.baseUrl ? [{ id: "local", baseUrl: value.baseUrl, models: value.model ? [value.model] : [] }] : [managedEndpoint()];
  }
  if (!Array.isArray(value.endpoints)) throw new Error("invalid endpoints");
  value.endpoints = value.endpoints.map((e) => e && (e.managed === true || !e.baseUrl) ? managedEndpoint(e.id) : e);
  if (value.profiles === void 0) {
    value.profiles = predefinedProfiles(value.endpoints[0]?.id || "", value.model || value.endpoints[0]?.models?.[0] || "", value.root || "");
    value.defaultProfile || (value.defaultProfile = "coding");
  }
  if (!Array.isArray(value.profiles)) throw new Error("invalid profiles");
  for (const group of [value.endpoints, value.profiles]) {
    const ids = /* @__PURE__ */ new Set();
    for (const item of group) {
      if (!item || typeof item.id !== "string" || !/^[a-z0-9_-]+$/.test(item.id) || ids.has(item.id)) throw new Error("invalid or duplicate config id");
      ids.add(item.id);
    }
  }
  return value;
}
function resolve(id, model, systemPrompt) {
  const s = settings();
  const p = s.profiles.find((p2) => p2.id === (id || s.defaultProfile));
  if (!p) throw new Error("unknown profile");
  const profile = {
    ...p,
    model: model || p.model,
    systemPrompt: systemPrompt === void 0 ? p.systemPrompt : systemPrompt
  };
  const endpoint = s.endpoints.find((e) => e.id === p.endpoint);
  if (!endpoint || typeof endpoint.baseUrl !== "string" || !Array.isArray(endpoint.models)) throw new Error("unknown or invalid endpoint");
  if (!profile.model || typeof profile.systemPrompt !== "string" || typeof profile.root !== "string" || !/^(\/|[A-Za-z]:[\\/])/.test(profile.root) || !Array.isArray(profile.allow) || !Array.isArray(profile.deny)) throw new Error("invalid profile");
  for (const [key, ceiling] of [["tokens", 1e6], ["turns", 100], ["deadlineMs", 36e5]]) {
    const budget = profile.budgets?.[key];
    if (!Number.isInteger(budget) || budget <= 0 || budget > ceiling) throw new Error(`invalid ${key} budget`);
  }
  if (profile.params) {
    for (const [key, value] of Object.entries(profile.params)) {
      if (!["temperature", "top_p", "seed"].includes(key) || typeof value !== "number" || !Number.isFinite(value) || key === "temperature" && (value < 0 || value > 2) || key === "top_p" && (value < 0 || value > 1) || key === "seed" && !Number.isInteger(value)) throw new Error("invalid sampling parameter");
    }
  }
  return { profile, endpoint };
}

// ../codeterm-plugins/rotterdom/src/toolwire.ts
function pairToolCalls(turns) {
  const answered = /* @__PURE__ */ new Set();
  for (const t of turns) if (t.role === "tool" && t.toolCallId) answered.add(t.toolCallId);
  const out = [];
  let open2 = /* @__PURE__ */ new Set();
  for (const t of turns) {
    if (t.role === "tool") {
      if (t.toolCallId && open2.has(t.toolCallId)) out.push({ ...t });
      continue;
    }
    if (t.role === "assistant" && t.toolCalls && t.toolCalls.length) {
      const kept = t.toolCalls.filter((c) => answered.has(c.id));
      open2 = new Set(kept.map((c) => c.id));
      const turn = { role: "assistant", content: t.content };
      if (kept.length) turn.toolCalls = kept;
      out.push(turn);
      continue;
    }
    if (t.role === "user") open2 = /* @__PURE__ */ new Set();
    out.push({ ...t });
  }
  return out;
}
function mergeToolParts(into, parts) {
  for (const part of parts) {
    const slot = into.find((x) => x.index === part.index);
    if (!slot) {
      into.push({ ...part });
      continue;
    }
    if (part.id) slot.id = part.id;
    if (part.name) slot.name = part.name;
    slot.args += part.args;
  }
}
function finishToolCalls(parts) {
  return parts.filter((x) => x.name).sort((a, b) => a.index - b.index).map((x) => ({ id: x.id || `call_${x.index}`, name: x.name, arguments: x.args.trim() || "{}" }));
}
function openAiMessage(t) {
  if (t.role === "tool") return { role: "tool", tool_call_id: t.toolCallId, content: t.content };
  if (t.role === "assistant" && t.toolCalls && t.toolCalls.length) {
    return {
      role: "assistant",
      content: t.content || null,
      tool_calls: t.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } }))
    };
  }
  return { role: t.role, content: t.content };
}

// ../codeterm-plugins/rotterdom/src/adapters.ts
function endpointRequest(endpoint, path3, key) {
  if (!/^https?:\/\/[^\s?#]+$/.test(endpoint.baseUrl) || /\/\/[^/]*@/.test(endpoint.baseUrl)) throw new Error("invalid endpoint URL");
  return {
    url: `${endpoint.baseUrl.replace(/\/+$/, "")}${path3}`,
    headers: { "content-type": "application/json", ...key ? { authorization: `Bearer ${key}` } : {} }
  };
}
function* endpointKey(endpoint) {
  const key = endpoint.secret ? yield* ioValue({ op: "secretGet", name: endpoint.secret }) : null;
  if (endpoint.secret && !key) throw new Error("endpoint secret unavailable");
  return key;
}
function* request(endpoint, profile, turns, key, remainingTokens, enableTools = true) {
  if (endpoint.managed) profile = { ...profile, model: yield* ensureManaged(profile.budgets.deadlineMs) };
  const tools = enableTools ? openAiTools(offeredTools(profile, yield* ioValue({ op: "projectWriteAllowed", root: profile.root }))) : [];
  return {
    ...endpointRequest(endpoint, "/chat/completions", key),
    ...endpoint.managed ? { managedLease: yield* acquireManaged(profile.budgets.deadlineMs) } : {},
    method: "POST",
    body: JSON.stringify({
      temperature: profile.params?.temperature,
      top_p: profile.params?.top_p,
      seed: profile.params?.seed,
      model: profile.model,
      stream: false,
      max_tokens: Math.min(4096, remainingTokens),
      messages: [{ role: "system", content: profile.systemPrompt }, ...pairToolCalls(turns).map(openAiMessage)],
      ...tools.length ? { tools, tool_choice: "auto" } : {}
    }),
    timeoutMs: profile.budgets.deadlineMs
  };
}
function response(raw) {
  const data = JSON.parse(raw);
  if (data.error) throw new Error(String(data.error.message || "endpoint error"));
  const message = data.choices?.[0]?.message;
  if (!message || message.content != null && typeof message.content !== "string") throw new Error("invalid assistant response");
  const calls = message.tool_calls;
  if (calls !== void 0 && (!Array.isArray(calls) || calls.length > 16)) throw new Error("invalid tool calls");
  const ids = /* @__PURE__ */ new Set();
  const toolCalls = (calls || []).map((raw2) => {
    if (!raw2 || typeof raw2 !== "object") throw new Error("invalid tool call");
    const c = raw2;
    if (typeof c.id !== "string" || !c.id || ids.has(c.id) || c.type !== "function" || typeof c.function?.name !== "string" || typeof c.function?.arguments !== "string") throw new Error("invalid tool call");
    ids.add(c.id);
    return { id: c.id, name: c.function.name, arguments: c.function.arguments };
  });
  const tokens = data.usage?.total_tokens;
  if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 0) throw new Error("endpoint must report token usage for the token budget");
  return { turn: { role: "assistant", content: message.content || "", ...toolCalls.length ? { toolCalls } : {} }, tokens };
}

// ../codeterm-plugins/rotterdom/src/decision.ts
var selectedModel = "";
var probability = { type: "number", minimum: 0, maximum: 1 };
function object(properties) {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}
function schema(question) {
  const type = { type: "string", enum: [question.type] };
  if (question.type === "noul") return object({ type, p: probability });
  const labels = question.type === "choice" ? Object.keys(question.options) : question.levels.map((_, i) => String(i));
  if (!labels.length) throw new Error("empty decision options");
  return object({
    type,
    ...question.type === "choice" ? { choice: { type: "string", enum: labels } } : { score: { type: "number", minimum: 0, maximum: labels.length - 1 } },
    probabilities: object(Object.fromEntries(labels.map((key) => [key, probability]))),
    confidence: { type: ["number", "null"], minimum: 0, maximum: 1 }
  });
}
function validProbability(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}
function answer(question, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid decision answer");
  const a = value;
  if (a.type !== question.type) throw new Error("wrong decision primitive");
  if (a.type === "noul") {
    if (!validProbability(a.p)) throw new Error("invalid noul probability");
    return a;
  }
  const labels = question.type === "choice" ? Object.keys(question.options) : question.type === "score" ? question.levels.map((_, i) => String(i)) : [];
  const probs = a.probabilities;
  if (!probs || typeof probs !== "object" || Array.isArray(probs) || Object.keys(probs).length !== labels.length || !labels.every((key) => Object.prototype.hasOwnProperty.call(probs, key) && validProbability(probs[key])) || Math.abs(Object.values(probs).reduce((sum, p) => sum + p, 0) - 1) > 1e-6 || a.confidence !== null && !validProbability(a.confidence)) throw new Error("invalid decision probabilities");
  if (a.type === "choice" && !labels.includes(a.choice)) throw new Error("unknown decision choice");
  if (a.type === "score" && (!Number.isFinite(a.score) || a.score < 0 || a.score > labels.length - 1)) throw new Error("invalid decision score");
  return a;
}
function config() {
  const s = settings();
  const p = s.profiles.find((p2) => p2.id === (s.decision?.profile || s.defaultProfile));
  const endpoint = s.endpoints.find((e) => e.id === p?.endpoint);
  if (!p || !endpoint) throw new Error("decision profile unavailable");
  if (!Number.isInteger(p.budgets?.deadlineMs) || p.budgets.deadlineMs <= 0 || p.budgets.deadlineMs > 36e5 || !Number.isInteger(p.budgets?.tokens) || p.budgets.tokens <= 0 || p.budgets.tokens > 1e6) throw new Error("invalid decision budget");
  return { endpoint, profile: { ...p, model: selectedModel || p.model } };
}
function* models() {
  try {
    const { endpoint, profile } = config();
    if (endpoint.managed) return (yield* availableManagedModels()).map((id) => ({ id, display_name: id }));
    return yield* ioThen(host.io.fetch({ ...endpointRequest(endpoint, "/models", yield* endpointKey(endpoint)), method: "GET", timeoutMs: Math.min(5e3, profile.budgets.deadlineMs) }), (result2) => {
      if (result2.error || !result2.status || result2.status < 200 || result2.status >= 300) return [];
      try {
        const data = JSON.parse(result2.body || "{}");
        const seen = /* @__PURE__ */ new Set();
        return Array.isArray(data.data) ? data.data.flatMap((item) => {
          if (!item || typeof item.id !== "string" || !item.id || seen.has(item.id)) return [];
          seen.add(item.id);
          return [{ id: item.id, display_name: typeof item.name === "string" ? item.name : item.id }];
        }) : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}
function* run(state, questions, remainingMs, batch, decode) {
  if (remainingMs !== void 0 && (!Number.isFinite(remainingMs) || remainingMs < 1)) return { error: "timeout" };
  let selected;
  let key;
  try {
    selected = config();
    key = yield* endpointKey(selected.endpoint);
  } catch {
    return { error: "unavailable" };
  }
  if (!selected.profile.model) return { error: "unavailable" };
  const deadline = host.unixNowMs() + Math.min(remainingMs ?? 3e4, selected.profile.budgets.deadlineMs);
  let responseSchema;
  let managedLease;
  try {
    const properties = Object.fromEntries(Object.entries(questions).map(([name, spec]) => [name, schema(spec.question)]));
    if (!Object.keys(properties).length) throw new Error("empty questions");
    responseSchema = batch ? object({ answers: object(properties) }) : properties.single;
  } catch {
    return { error: "invalid_response" };
  }
  let out;
  try {
    const profile = { ...selected.profile, budgets: { ...selected.profile.budgets, deadlineMs: Math.max(1, deadline - host.unixNowMs()) }, params: { temperature: 0 }, systemPrompt: "Return only JSON matching the supplied schema. Evaluate each question using the shared state. Probabilities must sum to one; confidence is your estimated certainty, or null when unknown." };
    const opts = yield* request(selected.endpoint, profile, [{ role: "user", content: JSON.stringify({ state, questions }) }], key, Math.min(4096, profile.budgets.tokens), false);
    managedLease = opts.managedLease;
    delete opts.managedLease;
    const body = JSON.parse(opts.body);
    body.response_format = { type: "json_schema", json_schema: { name: "domios_decision", strict: true, schema: responseSchema } };
    opts.body = JSON.stringify(body);
    opts.timeoutMs = Math.floor(deadline - host.unixNowMs());
    if (opts.timeoutMs < 1) {
      out = { error: "timeout" };
    } else {
      out = yield* ioThen(host.io.fetch(opts), (result2) => {
        if (host.unixNowMs() >= deadline || /timeout|timed out|deadline/i.test(result2.error || "")) return { error: "timeout" };
        if (result2.error || !result2.status || result2.status < 200 || result2.status >= 300) return { error: "transport" };
        try {
          const completion = JSON.parse(result2.body || "{}");
          const message = completion.choices?.[0]?.message;
          if (completion.error || typeof message?.content !== "string" || message.tool_calls?.length || completion.choices?.[0]?.finish_reason === "length") throw new Error("invalid decision completion");
          return decode(JSON.parse(message.content), completion);
        } catch {
          return { error: "invalid_response" };
        }
      });
    }
  } catch (error) {
    out = { error: host.unixNowMs() >= deadline || /timeout|timed out|deadline/i.test(String(error)) ? "timeout" : "transport" };
  }
  if (managedLease) {
    try {
      yield* releaseManaged(managedLease);
    } catch {
    }
  }
  return out;
}
var decisionModel = {
  supportsCalibratedChoiceConfidence: () => false,
  supportsQuestionBatch: () => true,
  primitives: () => ({ choice: true, noul: true, score: true }),
  models,
  *modelId() {
    let out = null;
    try {
      const c = config();
      out = c.endpoint.managed ? yield* activeModel() : c.profile.model || null;
    } catch {
      out = null;
    }
    return out;
  },
  *selectModel(id) {
    if (!id) return false;
    let ok = false;
    try {
      if (config().endpoint.managed) yield* selectManaged(id);
      else selectedModel = id;
      ok = true;
    } catch {
      ok = false;
    }
    return ok;
  },
  metadata() {
    try {
      return { display_name: "Rotterdom", server_address: config().endpoint.baseUrl };
    } catch {
      return { display_name: "Rotterdom" };
    }
  },
  *decide(input, remainingMs) {
    return yield* run(input.state, { single: { instructions: input.instructions, question: input.question } }, remainingMs, false, (value) => answer(input.question, value));
  },
  *decideQuestions(input, remainingMs) {
    return yield* run(input.state, input.questions, remainingMs, true, (value, completion) => {
      const answers = value?.answers;
      if (!answers || Object.keys(answers).length !== Object.keys(input.questions).length) throw new Error("invalid answer set");
      const decoded = Object.fromEntries(Object.entries(input.questions).map(([name, spec]) => [name, answer(spec.question, answers[name])]));
      const usage = completion.usage;
      const tokens = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
      return { answers: decoded, usage: tokens(usage?.prompt_tokens) && tokens(usage?.completion_tokens) ? { input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens } : null };
    });
  }
};
var decision_default = decisionModel;

// ../codeterm-plugins/shared/src/host-paths.ts
function stateDir(dataDir, pluginId) {
  if (!dataDir || !dataDir.trim()) throw new Error("Host data directory is unavailable");
  if (!/^[a-z][a-z0-9-]*$/.test(pluginId)) throw new Error("Invalid plugin id");
  return `${dataDir.replace(/[\\/]+$/, "")}/${pluginId}`;
}

// ../codeterm-plugins/rotterdom/src/history.ts
function claim(history, id, signature) {
  const old = history.ledger[id];
  if (old) {
    if (old.signature !== signature) return JSON.stringify({ error: "call id reused with different arguments" });
    return old.state === "completed" ? old.result : JSON.stringify({ error: "call outcome unconfirmed; never replayed" });
  }
  history.ledger[id] = { signature, state: "claimed" };
  return null;
}
function complete(history, id, result2) {
  history.ledger[id] = { ...history.ledger[id], state: "completed", result: result2 };
}
function recover(history) {
  const answered = new Set(history.turns.filter((t) => t.role === "tool").map((t) => t.toolCallId));
  for (const turn of [...history.turns]) for (const call of turn.toolCalls || []) {
    if (answered.has(call.id)) continue;
    const result2 = history.ledger[call.id];
    history.turns.push({
      role: "tool",
      toolCallId: call.id,
      content: result2?.state === "completed" ? result2.result : JSON.stringify({ error: "call outcome unconfirmed; never replayed" })
    });
    answered.add(call.id);
  }
}
function* path2(id) {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new Error("invalid session id");
  const dir = stateDir(host.dataDir(), "rotterdom");
  if (!dir || !(yield* host.io.fs.makeDirs(dir))) throw new Error("history directory unavailable");
  return `${dir}/session-${id}.json`;
}
function* save(history) {
  if (!(yield* host.io.fs.writeFileAtomic(yield* path2(history.id), JSON.stringify(history)))) throw new Error("history persistence failed; execution stopped");
}
function* load(id) {
  const raw = yield* host.io.fs.readFile(yield* path2(id));
  if (raw === null) return null;
  const h = JSON.parse(raw);
  if (h.version !== 1 || h.id !== id || !Array.isArray(h.turns) || !h.ledger || !h.profile) throw new Error("invalid persisted history");
  recover(h);
  return h;
}

// ../codeterm-plugins/rotterdom/src/instanceCli.ts
function instanceBinDir() {
  try {
    const dir = stateDir(host.dataDir(), "bin");
    if (!dir) return null;
    return dir;
  } catch {
    return null;
  }
}

// ../codeterm-plugins/rotterdom/src/domios.ts
function domiosCommand(profile, tool, a) {
  const scoped = (kind, value) => {
    if (!value || value.startsWith("-") || !profile.targets?.[kind]?.includes(value)) throw new Error(`target outside profile ${kind} scope`);
    return value;
  };
  switch (tool) {
    case "identify":
      return { args: ["identify", "--json"] };
    case "tab_list":
      return { args: ["tab", "list", "--json"] };
    case "plan_list":
      return { args: ["plan", "list", "--workspace", "--json"] };
    case "mem_search":
      return { args: ["mem", "search", "--json", "--", a.query] };
    case "blueprint_list":
      return { args: ["blueprint", "list", "--json"] };
    case "tab_read":
      return { args: ["tab", "get-text", "--tab", scoped("tabs", a.tab)] };
    case "tab_describe":
      return { args: ["tab", "describe", "--tab", scoped("tabs", a.tab), "--", a.description] };
    case "send":
      return { args: ["send", "--tab", scoped("tabs", a.tab), "--require-agent", "--from-pad", "-"], stdin: a.text };
    case "report":
      return { args: ["agent", "report", "--from-pad", "-"], stdin: a.text };
    case "plan_report":
      return { args: ["agent", "report", "--plan", scoped("plans", a.plan), "--from-pad", "-"], stdin: a.text };
    case "blueprint_input":
      return { args: ["blueprint", "input", scoped("blueprints", a.blueprint), "--from-pad", "-"], stdin: a.text };
    case "blueprint_stop":
      return { args: ["blueprint", "stop", scoped("blueprints", a.blueprint)] };
    default:
      return null;
  }
}
function* startDomios(profile, name, args, deadline) {
  const command = domiosCommand(profile, name, args);
  if (!command) return null;
  const dir = instanceBinDir();
  if (!dir) throw new Error("instance CLI directory unavailable");
  const bin = `${dir.replace(/[\\/]+$/, "")}/${host.platform() === "windows" ? "codeterm.exe" : "codeterm"}`;
  const result2 = yield* ioValue({ op: "execStart", options: { bin, ...command, timeoutMs: Math.max(1, Math.min(3e4, deadline - host.unixNowMs())) } });
  if (!result2.jobId) throw new Error(result2.error || "Domios command start failed");
  return { jobId: result2.jobId };
}

// ../codeterm-plugins/rotterdom/src/runtime.ts
var MAX_FILE = 128 * 1024;
function* confinedPath(profile, name, writing = false) {
  const root2 = yield* host.io.fs.canonicalPath(profile.root);
  if (!root2) throw new Error("root unavailable or denied by host");
  const path3 = relativePath(root2, name);
  const windows2 = host.platform() === "windows";
  const parts = path3.slice(root2.length + 1).split("/");
  let current = root2;
  for (let i = 0; i < parts.length; i++) {
    current += `/${parts[i]}`;
    const canonical = yield* host.io.fs.canonicalPath(current);
    if (!canonical) {
      if (writing && i === parts.length - 1 && !(yield* host.io.fs.fileExists(current))) return current;
      throw new Error("path unavailable or denied by host");
    }
    if (!inside(root2, canonical, windows2) || (yield* host.io.fs.isSymlink(current)) !== false) throw new Error("symlink or root escape refused");
  }
  return current;
}
function* read2(path3) {
  const content = yield* host.io.fs.readFileHead(path3, MAX_FILE + 1);
  if (content === null) throw new Error("read unavailable or denied by host");
  if (content.length > MAX_FILE || unescape(encodeURIComponent(content)).length > MAX_FILE) throw new Error("file exceeds read limit");
  return content;
}
function* execute(profile, name, raw, deadline) {
  if (!permitted(profile, name, yield* ioValue({ op: "projectWriteAllowed", root: profile.root }))) throw new Error(`tool refused: ${name}`);
  const a = checkToolArgs(name, raw);
  const domios = yield* startDomios(profile, name, a, deadline);
  if (domios) return domios;
  if (name === "shell") {
    if (!a.command || a.command.length > 32768) throw new Error("invalid shell command");
    const root2 = yield* host.io.fs.canonicalPath(profile.root);
    if (!root2) throw new Error("root unavailable or denied by host");
    const windows2 = host.platform() === "windows";
    const cmd = windows2 ? `Set-Location -LiteralPath ${host.shell.quoteFor(root2, "windows")}; if (!$?) { exit 1 }; ${a.command}` : `cd ${host.shell.quoteFor(root2, host.platform())} && ${a.command}`;
    const result2 = yield* ioValue({ op: "execStart", options: {
      bin: windows2 ? "powershell" : "sh",
      args: windows2 ? ["-NoProfile", "-NonInteractive", "-Command", cmd] : ["-c", cmd],
      timeoutMs: Math.max(1, Math.min(12e4, deadline - host.unixNowMs()))
    } });
    if (!result2.jobId) throw new Error(result2.error || "shell start failed");
    return { jobId: result2.jobId };
  }
  if (name === "read_file") return { content: yield* read2(yield* confinedPath(profile, a.path)) };
  if (name === "write_file" || name === "edit_file") {
    const path3 = yield* confinedPath(profile, a.path, name === "write_file");
    const before = (yield* host.io.fs.fileExists(path3)) ? yield* read2(path3) : "";
    if (before !== a.expected) throw new Error("stale content");
    const next = name === "edit_file" ? edited(before, a.expected, a.old, a.new) : a.content;
    if (unescape(encodeURIComponent(next)).length > MAX_FILE) throw new Error("write exceeds limit");
    const lock = yield* host.io.fs.lockFile(path3);
    if (!lock) throw new Error("file lock unavailable or denied by host");
    let failed = null;
    let hasError = false;
    try {
      const content = (yield* host.io.fs.fileExists(path3)) ? yield* read2(path3) : "";
      if (content !== a.expected) throw new Error("stale content");
      if (!(yield* host.io.fs.writeFileAtomic(path3, next))) throw new Error("write failed or denied by host");
    } catch (error) {
      failed = error;
      hasError = true;
    }
    yield* host.io.fs.unlockFile(lock);
    if (hasError) throw failed;
    return { path: a.path, written: true };
  }
  if (name === "glob" || name === "search") {
    const pattern = globPattern(a.pattern || "**/*");
    const root2 = yield* host.io.fs.canonicalPath(profile.root);
    if (!root2) throw new Error("root unavailable or denied by host");
    const files = [];
    const queue = [{ path: root2, depth: 0 }];
    let visited = 0;
    while (queue.length) {
      const dir = queue.shift();
      const entries = yield* host.io.fs.readDir(dir.path);
      for (const entry of entries.sort((a2, b) => a2.path.localeCompare(b.path))) {
        if (++visited > 2e3) throw new Error("search exceeds entry budget");
        const rel = entry.path.replace(/\\/g, "/").slice(root2.replace(/\\/g, "/").length + 1);
        try {
          yield* confinedPath(profile, rel);
        } catch {
          continue;
        }
        if (entry.isDir && dir.depth < 8) queue.push({ path: entry.path, depth: dir.depth + 1 });
        if (entry.isFile && pattern.test(rel)) files.push(rel);
      }
    }
    if (name === "glob") return { files: files.sort().slice(0, 200), truncated: files.length > 200 };
    if (!a.text || a.text.length > 4096) throw new Error("invalid search text");
    const matches = [];
    for (const file of files.sort()) {
      let content;
      try {
        content = yield* read2(yield* confinedPath(profile, file));
      } catch {
        continue;
      }
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) if (lines[i].includes(a.text)) {
        matches.push({ path: file, line: i + 1, text: lines[i].slice(0, 500) });
        if (matches.length >= 200) return { matches, truncated: true };
      }
    }
    return { matches, truncated: false };
  }
  throw new Error(`unknown tool: ${name}`);
}

// ../codeterm-plugins/rotterdom/src/transcript.ts
function transcriptTurns(rows, skipUser) {
  const turns = [];
  let reply = null;
  for (const m of rows) {
    if (m.type === "user") {
      if (skipUser(m.content)) continue;
      turns.push({ role: "user", content: m.content });
      reply = null;
    } else if (m.type === "assistant") {
      const turn = { role: "assistant", content: m.content };
      turns.push(turn);
      reply = { id: m.id, turn };
    } else if (m.type === "tool_call" && typeof m.callId === "string" && typeof m.toolName === "string") {
      const call = { id: m.callId, name: m.toolName, arguments: typeof m.toolArgs === "string" ? m.toolArgs : "{}" };
      const replyId = typeof m.replyId === "string" ? m.replyId : "";
      if (!reply || reply.id !== replyId) {
        const turn = { role: "assistant", content: "" };
        turns.push(turn);
        reply = { id: replyId, turn };
      }
      reply.turn.toolCalls = [...reply.turn.toolCalls || [], call];
    } else if (m.type === "tool_result") {
      if (typeof m.callId === "string") turns.push({ role: "tool", content: m.content, toolCallId: m.callId });
      else {
        turns.push({ role: "user", content: `tool_result:
${m.content}` });
        reply = null;
      }
    }
  }
  return turns;
}

// ../codeterm-plugins/rotterdom/src/harness.ts
var sessions = /* @__PURE__ */ new Map();
function row(s, type, content, extra = {}) {
  s.rows.push({ id: `${s.history.id}-${s.rows.length}`, type, content, ...extra });
}
function restoredRows(s) {
  for (const turn of s.history.turns) {
    row(s, turn.role === "tool" ? "tool_result" : turn.role, turn.content, { callId: turn.toolCallId });
    const replyId = s.rows[s.rows.length - 1].id;
    for (const c of turn.toolCalls || []) row(s, "tool_call", c.arguments, { callId: c.id, toolName: c.name, toolArgs: c.arguments, replyId });
  }
}
function session(id) {
  const s = sessions.get(id);
  if (!s) throw new Error("session is not open");
  return s;
}
function* open(id, profile, endpoint, resume = false) {
  if (sessions.has(id)) throw new Error("session already open");
  const old = resume ? yield* load(id) : null;
  if (resume === true && !old) throw new Error("persisted session not found");
  const history = old || { version: 1, id, profile, turns: [], ledger: {}, run: 0 };
  if (old && (old.profile.id !== profile.id || old.profile.root !== profile.root)) throw new Error("resume profile or root changed");
  history.profile = profile;
  const s = { history, rows: [], endpoint, deadline: 0, tokens: 0, rounds: 0, done: true, calls: [] };
  restoredRows(s);
  yield* save(history);
  sessions.set(id, s);
  return id;
}
function* cancel(s) {
  if (s.request) yield* ioValue({ op: "fetchStreamClose", job: s.request.job });
  if (s.request?.managedLease) yield* releaseManaged(s.request.managedLease);
  if (s.execution) yield* ioValue({ op: "execClose", job: s.execution.job });
  s.request = void 0;
  s.execution = void 0;
  s.calls = [];
}
function* stop(s, reason) {
  yield* cancel(s);
  recover(s.history);
  row(s, "assistant", reason);
  s.done = true;
  yield* save(s.history);
}
function* startRequest(s) {
  if (host.unixNowMs() >= s.deadline) throw new Error("deadline budget exhausted");
  if (++s.rounds > s.history.profile.budgets.turns) throw new Error("turn budget exhausted");
  const remaining = s.history.profile.budgets.tokens - s.tokens;
  if (remaining <= 0) throw new Error("token budget exhausted");
  const key = yield* endpointKey(s.endpoint);
  const profile = { ...s.history.profile, budgets: { ...s.history.profile.budgets, deadlineMs: s.deadline - host.unixNowMs() } };
  const opts = yield* request(s.endpoint, profile, s.history.turns, key, remaining);
  const managedLease = opts.managedLease;
  delete opts.managedLease;
  opts.timeoutMs = Math.max(1, Math.min(opts.timeoutMs, s.deadline - host.unixNowMs()));
  let job;
  try {
    if (host.unixNowMs() >= s.deadline) throw new Error("deadline budget exhausted");
    job = yield* ioValue({ op: "fetchStreamStart", options: opts });
  } catch (error) {
    if (managedLease) yield* releaseManaged(managedLease);
    throw error;
  }
  if (!job.jobId) {
    if (managedLease) yield* releaseManaged(managedLease);
    throw new Error(job.error || "request start failed");
  }
  s.request = { job: job.jobId, body: "", managedLease };
}
function* send(id, text) {
  const s = session(id);
  if (!s.done) throw new Error("session is busy");
  if (!text || text.length > 32768) throw new Error("invalid message size");
  if (s.history.turns.length > 1e3) throw new Error("history limit reached; open a new session");
  s.history.run++;
  s.history.turns.push({ role: "user", content: text });
  row(s, "user", text);
  s.deadline = host.unixNowMs() + s.history.profile.budgets.deadlineMs;
  s.rounds = 0;
  s.tokens = 0;
  s.done = false;
  yield* save(s.history);
  try {
    yield* startRequest(s);
  } catch (e) {
    yield* stop(s, String(e));
  }
}
function* result(s, call, value) {
  const raw = JSON.stringify(value).slice(0, 32768);
  complete(s.history, call.id, raw);
  s.history.turns.push({ role: "tool", toolCallId: call.id, content: raw });
  row(s, "tool_result", raw, { callId: call.id });
  yield* save(s.history);
}
function* pump(id) {
  const s = session(id);
  if (s.done) return;
  try {
    if (host.unixNowMs() >= s.deadline) throw new Error("deadline budget exhausted");
    if (s.request) {
      const current = s.request;
      const poll2 = yield* ioValue({ op: "fetchStreamPoll", job: current.job });
      current.body += (poll2.chunks || []).join("");
      if (current.body.length > 2 * 1024 * 1024) throw new Error("response exceeds limit");
      if (!poll2.done) return;
      yield* ioValue({ op: "fetchStreamClose", job: current.job });
      s.request = void 0;
      if (current.managedLease) yield* releaseManaged(current.managedLease);
      if (poll2.error || !poll2.status || poll2.status < 200 || poll2.status >= 300) throw new Error(poll2.error || `endpoint HTTP ${poll2.status || "unknown"}`);
      const { turn, tokens } = response(current.body);
      s.tokens += tokens;
      if (s.tokens > s.history.profile.budgets.tokens) throw new Error("token budget exhausted");
      s.history.turns.push(turn);
      row(s, "assistant", turn.content);
      const replyId = s.rows[s.rows.length - 1].id;
      s.calls = [...turn.toolCalls || []];
      for (const call2 of s.calls) row(s, "tool_call", call2.arguments, { callId: call2.id, toolName: call2.name, toolArgs: call2.arguments, replyId });
      yield* save(s.history);
      if (!s.calls.length) {
        s.done = true;
        return;
      }
    }
    if (s.execution) {
      const pending = s.execution;
      const polled = yield* ioValue({ op: "execPoll", job: pending.job });
      if (!polled.done) return;
      yield* ioValue({ op: "execClose", job: pending.job });
      s.execution = void 0;
      yield* result(s, pending.call, polled);
    }
    const call = s.calls.shift();
    if (call) {
      const previous = claim(s.history, call.id, `${call.name}:${call.arguments}`);
      if (previous !== null) {
        s.history.turns.push({ role: "tool", toolCallId: call.id, content: previous });
        row(s, "tool_result", previous, { callId: call.id });
        yield* save(s.history);
      } else {
        yield* save(s.history);
        let value;
        try {
          value = yield* execute(s.history.profile, call.name, JSON.parse(call.arguments), s.deadline);
        } catch (e) {
          value = { error: String(e) };
        }
        if (value && typeof value === "object" && "jobId" in value) s.execution = { job: String(value.jobId), call };
        else yield* result(s, call, value);
      }
      return;
    }
    if (!s.execution) yield* startRequest(s);
  } catch (e) {
    yield* stop(s, String(e));
  }
}
function poll(id, cursor) {
  const s = session(id);
  const index = cursor == null ? 0 : Number(cursor);
  if (!Number.isInteger(index) || index < 0 || index > s.rows.length) throw new Error("invalid cursor");
  return { messages: s.rows.slice(index), cursor: String(s.rows.length), done: s.done };
}
function* close(id) {
  const s = session(id);
  if (!s.done) yield* stop(s, "Turn cancelled; uncertain calls will not replay.");
  sessions.delete(id);
}
function info(id) {
  return { model: session(id).history.profile.model };
}
function* setModel(id, model) {
  const s = session(id);
  if (!s.done) throw new Error("session is busy");
  if (!s.endpoint.models.includes(model)) throw new Error("model is not configured on this endpoint");
  s.history.profile = { ...s.history.profile, model };
  yield* save(s.history);
}
function historyTurns(id) {
  return transcriptTurns(session(id).rows, () => false);
}

// ../codeterm-plugins/rotterdom/src/agent.ts
var runs = /* @__PURE__ */ new Map();
function* finish(runId, result2) {
  const run2 = runs.get(runId);
  run2.history.taskResult = result2;
  let failed = null;
  let hasError = false;
  try {
    yield* save(run2.history);
  } catch (error) {
    failed = error;
    hasError = true;
  }
  runs.delete(runId);
  if (hasError) throw failed;
  return result2;
}
function* abortAgentTask(runId) {
  const run2 = runs.get(runId);
  if (!run2) return;
  run2.cancelled = true;
  for (const job of run2.jobs) yield* ioValue({ op: "execClose", job });
  recover(run2.history);
  yield* finish(runId, { status: "cancelled", output: null, error: "unfinished tool effects are unconfirmed" });
}
function* runAgentTask(input) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(input.runId) || !input.task || input.task.length > 32768 || input.input.length > 32768) throw new Error("invalid agent task");
  const selected = resolve(input.profile);
  const profile = { ...selected.profile, deny: [...selected.profile.deny, "report"], budgets: {
    tokens: Math.min(selected.profile.budgets.tokens, input.maxTokens),
    turns: Math.min(selected.profile.budgets.turns, input.maxTurns),
    deadlineMs: Math.min(selected.profile.budgets.deadlineMs, input.timeoutMs)
  } };
  for (const budget of Object.values(profile.budgets)) if (!Number.isInteger(budget) || budget <= 0) throw new Error("invalid task budget");
  const id = `task_${input.runId}`;
  const previous = yield* load(id);
  if (previous) return previous.taskResult || { status: "failed", output: null, error: "existing task outcome unconfirmed; never replayed" };
  const history = { version: 1, id, profile, turns: [
    { role: "user", content: input.task },
    ...input.input ? [{ role: "user", content: input.input }] : []
  ], ledger: {}, run: 1 };
  const run2 = { history, deadline: host.unixNowMs() + profile.budgets.deadlineMs, jobs: /* @__PURE__ */ new Set(), tokens: 0, turns: 0, cancelled: false };
  yield* save(history);
  runs.set(input.runId, run2);
  const fail = function* (e) {
    return yield* finish(input.runId, { status: "failed", output: null, error: String(e) });
  };
  function* result2(call, raw) {
    complete(history, call.id, raw);
    history.turns.push({ role: "tool", toolCallId: call.id, content: raw });
    yield* save(history);
  }
  function* calls(queue) {
    if (run2.cancelled) return { status: "cancelled", output: null };
    if (host.unixNowMs() >= run2.deadline) return yield* finish(input.runId, { status: "deadline_exceeded", output: null, error: "task deadline exceeded" });
    const call = queue.shift();
    if (!call) return yield* next();
    try {
      const old = claim(history, call.id, `${call.name}:${call.arguments}`);
      if (old !== null) {
        history.turns.push({ role: "tool", toolCallId: call.id, content: old });
        yield* save(history);
        return yield* calls(queue);
      }
      yield* save(history);
      let value;
      try {
        value = yield* execute(profile, call.name, JSON.parse(call.arguments), run2.deadline);
      } catch (e) {
        value = { error: String(e) };
      }
      if (value && typeof value === "object" && "jobId" in value) {
        const job = String(value.jobId);
        run2.jobs.add(job);
        return yield* ioThen(ioValue({ op: "awaitJob", job }), function* (value2) {
          run2.jobs.delete(job);
          if (run2.cancelled) return { status: "cancelled", output: null };
          try {
            yield* result2(call, JSON.stringify(value2).slice(0, 32768));
            return yield* calls(queue);
          } catch (e) {
            return yield* fail(e);
          }
        });
      }
      yield* result2(call, JSON.stringify(value).slice(0, 32768));
      return yield* calls(queue);
    } catch (e) {
      return yield* fail(e);
    }
  }
  function* next() {
    if (run2.cancelled) return { status: "cancelled", output: null };
    if (host.unixNowMs() >= run2.deadline) return yield* finish(input.runId, { status: "deadline_exceeded", output: null, error: "task deadline exceeded" });
    if (++run2.turns > profile.budgets.turns || run2.tokens >= profile.budgets.tokens) return yield* fail("task budget exhausted");
    try {
      const key = yield* endpointKey(selected.endpoint);
      const opts = yield* request(selected.endpoint, profile, history.turns, key, profile.budgets.tokens - run2.tokens);
      opts.timeoutMs = Math.max(1, Math.min(opts.timeoutMs, run2.deadline - host.unixNowMs()));
      const started = JSON.parse(yield* ioEncoded(ioValue({ op: "fetchStart", options: opts })));
      if (!started.jobId) throw new Error(started.error || "request start failed");
      const job = started.jobId;
      run2.jobs.add(job);
      return yield* ioThen(ioValue({ op: "awaitJob", job }), function* (value) {
        run2.jobs.delete(job);
        if (run2.cancelled) return { status: "cancelled", output: null };
        try {
          if (host.unixNowMs() >= run2.deadline) return yield* finish(input.runId, { status: "deadline_exceeded", output: null, error: "task deadline exceeded" });
          if (value.error || !value.status || value.status < 200 || value.status >= 300) throw new Error(value.error || `endpoint HTTP ${value.status}`);
          const { turn, tokens } = response(value.body || "");
          run2.tokens += tokens;
          if (run2.tokens > profile.budgets.tokens) throw new Error("task token budget exhausted");
          history.turns.push(turn);
          yield* save(history);
          if (turn.toolCalls?.length) return yield* calls([...turn.toolCalls]);
          let output = turn.content;
          try {
            output = JSON.parse(turn.content);
          } catch {
          }
          if (JSON.stringify(output).length > 6e4) throw new Error("task output exceeds limit");
          return yield* finish(input.runId, { status: "done", output });
        } catch (e) {
          return yield* fail(e);
        }
      });
    } catch (e) {
      return yield* fail(e);
    }
  }
  return yield* next();
}

// ../codeterm-plugins/rotterdom/src/plugin.ts
var plugin_default = defineProviderIo({
  onAgentCommand: onRuntimeCommand,
  ...decision_default,
  runAgentTask,
  abortAgentTask,
  *openSession(ctx) {
    const config2 = ctx.config || {};
    if (ctx.mode === "watcher") throw new Error("watcher mode is unsupported");
    const selected = resolve(
      config2.profile || ctx.preset || config2.preset,
      ctx.model || config2.model,
      ctx.systemPrompt === void 0 ? config2.systemPrompt : ctx.systemPrompt
    );
    return { sessionId: yield* open(ctx.tabId, selected.profile, selected.endpoint, "auto") };
  },
  sendMessage: send,
  pump,
  poll,
  closeSession: close,
  sessionInfo: info,
  setModel,
  *listModels() {
    const s = settings();
    const ids = [];
    for (let i = 0; i < s.endpoints.length; i++) {
      const endpoint = s.endpoints[i];
      ids.push(...endpoint.managed ? yield* availableManagedModels() : endpoint.models);
    }
    return [...new Set(ids)].map((id) => ({ id, displayName: id }));
  },
  listPresets() {
    return settings().profiles.map((p) => ({ id: p.id, name: p.name }));
  },
  __test: defineProviderIo({ acquireManaged, releaseManaged, permitted, offeredTools, relativePath, inside, edited, globPattern, request, response, claim, complete, recover, finishToolCalls, mergeToolParts, predefinedProfiles, domiosCommand, historyTurns }, () => host.io),
  *profileOpen(id, profile, resume = false) {
    const selected = resolve(profile);
    return { sessionId: yield* open(id, selected.profile, selected.endpoint, resume) };
  },
  profileSend: send,
  profilePump: pump,
  profilePoll: poll,
  profileClose: close
}, () => host.io);
