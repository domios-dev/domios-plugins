import { ioValue, type HostIoSteps, type HostIoResult } from "@codeterm/plugin-sdk";
import type { Profile } from "./types";
import { checkToolArgs, type EditOp } from "./toolspec";
import { applyEdits, globPattern, inside, permitted, relativePath } from "./policy";
import { EffectUnconfirmed } from "./history";
import { startDomios } from "./domios";
import { parseExternalToolRef } from "./specializations";
import { headUnits, utf8Length } from "./textCut";

export type Pending = { jobId: string; domios?: true };
export const MAX_FILE = 128 * 1024;
/** The host refuses a pump past 256 continuations; a file tool keeps well clear of it. */
const IO_BUDGET = 160;
const SEARCH_WALK_BUDGET = 64;
const SEARCH_TIMEOUT_MS = 30000;
const MAX_MATCHES = 200;
const SKIP_DIRS = ["node_modules", ".git", "target", "dist", ".next", ".turbo", ".venv", "__pycache__"];

/** Counts the host continuations of the steps it runs. */
class IoBudget {
  used = 0;
  constructor(readonly limit: number) {}
  left(): number {
    return this.limit - this.used;
  }
  *run<T>(steps: HostIoSteps<T>): HostIoSteps<T> {
    let next = steps.next();
    while (!next.done) {
      this.used++;
      let reply: unknown;
      try {
        reply = yield next.value;
      } catch (error) {
        next = steps.throw(error);
        continue;
      }
      next = steps.next(reply);
    }
    return next.value;
  }
}

type SearchMatch = { path: string; line: number; text: string; before?: string[]; after?: string[] };
interface SearchQuery {
  text: string;
  regex: boolean;
  ci: boolean;
  context: number;
  rawPattern: string;
  pattern: RegExp;
  skipped: string[];
  root: string;
  normRoot: string;
  timeoutMs: number;
}

function searchArgs(backend: "rg" | "git", q: SearchQuery): string[] {
  const mode = q.regex ? [] : ["-F"];
  const ci = q.ci ? ["-i"] : [];
  const context = q.context ? ["-C", String(q.context)] : [];
  if (backend === "rg") {
    const globs = [
      ...(q.rawPattern === "**/*" ? [] : ["-g", q.rawPattern]),
      ...q.skipped.flatMap((dir) => ["-g", `!${dir}/`]),
    ];
    return [
      "--no-config", "--null", "--line-number", "--column", "--no-heading", "--color", "never", "--hidden",
      "--max-filesize", `${MAX_FILE / 1024}K`, "--max-columns", "500", "--max-columns-preview",
      "--max-count", String(MAX_MATCHES), ...mode, ...ci, ...context, ...globs, "-e", q.text, "--", q.normRoot,
    ];
  }
  return [
    "-c", "core.quotepath=off", "-C", q.normRoot, "grep", "-z", "-n", "--column", "-I", "--untracked", "--no-color",
    ...(q.regex ? ["-E"] : mode), ...ci, ...context, "-e", q.text, "--", `:(glob)${q.rawPattern}`,
  ];
}

/**
 * Runs `rg` (or `git grep`) once over the root. Returns null when the tool is unavailable or refused, so the
 * caller falls back; a real search error (a bad regex) is the tool result. Output past the host's capture
 * limit is kept as far as it is whole and the result is marked truncated.
 */
function* searchWith(backend: "rg" | "git", q: SearchQuery): HostIoSteps<{ matches: SearchMatch[]; truncated: boolean } | null> {
  let res: HostIoResult<"execPoll"> | null;
  try {
    res = yield* host.io.exec({ bin: backend, args: searchArgs(backend, q), timeoutMs: q.timeoutMs });
  } catch {
    return null;
  }
  if (!res || typeof res.code !== "number") return null;
  const clipped = Boolean(res.outputTooLarge || res.truncated);
  if (res.error && !clipped) return null;
  const stdout = res.stdout || "";
  // rg: 0 found, 1 none, 2 error (possibly with partial results). git grep: 0, 1, 128 not a repository.
  if (backend === "git" && res.code !== 0 && res.code !== 1) return null;
  if (backend === "rg" && res.code !== 0 && res.code !== 1 && !stdout.trim()) {
    const detail = (res.stderr || "").trim().split(/\r?\n/)[0] || `exit ${res.code}`;
    throw new Error(`search failed: ${headUnits(detail, 300)}`);
  }
  const windows = host.platform() === "windows";
  const prefix = `${q.normRoot}/`;
  const files = new Map<string, Map<number, { text: string; hit: boolean }>>();
  const lines = stdout.split("\n");
  if (clipped && !stdout.endsWith("\n")) lines.pop();
  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const cut = line.indexOf("\0");
    if (cut < 0) continue;
    let path = line.slice(0, cut);
    const rest = line.slice(cut + 1);
    let no: number;
    let text: string;
    let hit: boolean;
    if (backend === "rg") {
      const m = /^(\d+):\d+:/.exec(rest) || /^(\d+)-/.exec(rest);
      if (!m) continue;
      no = Number(m[1]);
      text = rest.slice(m[0].length);
      hit = m[0].endsWith(":");
      if (windows) path = path.replace(/\\/g, "/");
      const head = path.slice(0, prefix.length);
      if (!(windows ? head.toLowerCase() === prefix.toLowerCase() : head === prefix)) continue;
      path = path.slice(prefix.length);
    } else {
      const parts = rest.split("\0");
      if (parts.length < 2 || !/^\d+$/.test(parts[0])) continue;
      no = Number(parts[0]);
      hit = parts.length >= 3;
      text = hit ? parts.slice(2).join("\0") : parts[1];
    }
    try {
      relativePath(q.root, path);
    } catch {
      continue;
    }
    const segments = path.split("/");
    if (!q.pattern.test(path) || segments.slice(0, -1).some((seg) => q.skipped.includes(seg))) continue;
    let file = files.get(path);
    if (!file) files.set(path, (file = new Map()));
    file.set(no, { text: headUnits(text, 500), hit });
  }
  const matches: SearchMatch[] = [];
  let truncated = clipped;
  for (const path of [...files.keys()].sort()) {
    const file = files.get(path)!;
    for (const no of [...file.keys()].sort((x, y) => x - y)) {
      if (!file.get(no)!.hit) continue;
      if (matches.length >= MAX_MATCHES) {
        truncated = true;
        break;
      }
      const hit: SearchMatch = { path, line: no, text: file.get(no)!.text };
      if (q.context > 0) {
        hit.before = [];
        for (let n = Math.max(1, no - q.context); n < no; n++) if (file.has(n)) hit.before.push(file.get(n)!.text);
        hit.after = [];
        for (let n = no + 1; n <= no + q.context && file.has(n); n++) hit.after.push(file.get(n)!.text);
      }
      matches.push(hit);
    }
    if (truncated && matches.length >= MAX_MATCHES) break;
  }
  return { matches, truncated };
}

export function ownPadDir(profile: Profile): string | null {
  const tabId = profile.ownTab?.id || profile.identity?.tabId;
  if (!tabId || !/^[A-Za-z0-9_-]{4,64}$/.test(tabId)) return null;
  const dataDir = typeof host.dataDir === "function" ? host.dataDir() : "";
  if (!dataDir) return null;
  return `${dataDir.replace(/[\\/]+$/, "")}/runtime/agent-pads/${tabId}`;
}

function matchOwnPadRelative(padRoot: string, name: string, windows: boolean): string | null {
  if (name.startsWith("pad:")) return name.slice(4).replace(/^[\\/]+/, "");
  const norm = (s: string) => s.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "");
  const pNorm = windows ? norm(padRoot).toLowerCase() : norm(padRoot);
  const nNorm = windows ? norm(name).toLowerCase() : norm(name);
  if (nNorm.startsWith(`${pNorm}/`)) return norm(name).slice(norm(padRoot).length + 1);
  return null;
}

export function* confinedPath(profile: Profile, name: string, writing = false): HostIoSteps<string> {
  const windows = host.platform() === "windows";
  const padDir = ownPadDir(profile);
  const padRel = padDir ? matchOwnPadRelative(padDir, name, windows) : null;
  let root: string | null;
  let relName: string;
  if (padDir && padRel !== null) {
    if (writing) yield* host.io.fs.makeDirs(padDir);
    root = yield* host.io.fs.canonicalPath(padDir);
    if (!root) throw new Error("agent pad unavailable or denied by host");
    relName = padRel;
  } else {
    root = yield* host.io.fs.canonicalPath(profile.root);
    if (!root) throw new Error("root unavailable or denied by host");
    relName = name;
  }
  const path = relativePath(root, relName);
  const parts = path.slice(root.length + 1).split("/");
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current += `/${parts[i]}`;
    const canonical = yield* host.io.fs.canonicalPath(current);
    if (!canonical) {
      if (writing && !(yield* host.io.fs.fileExists(current))) {
        if (i < parts.length - 1) {
          yield* host.io.fs.makeDirs(current);
          const created = yield* host.io.fs.canonicalPath(current);
          if (!created || !inside(root, created, windows) || (yield* host.io.fs.isSymlink(current)) !== false) {
            throw new Error("symlink or root escape refused");
          }
          continue;
        }
        return current;
      }
      throw new Error("path unavailable or denied by host");
    }
    if (!inside(root, canonical, windows) || (yield* host.io.fs.isSymlink(current)) !== false) {
      throw new Error("symlink or root escape refused");
    }
  }
  return current;
}

function* read(path: string): HostIoSteps<string> {
  const content = yield* host.io.fs.readFileHead(path, MAX_FILE + 1);
  if (content === null) throw new Error("read unavailable or denied by host");
  if (content.length > MAX_FILE || utf8Length(content) > MAX_FILE) {
    throw new Error("file exceeds read limit");
  }
  return content;
}

/**
 * Windows PowerShell prelude of every shell command: `Start-Process` opens its child hidden. The exec shell itself
 * has no window, but Start-Process without -NoNewWindow gives its child a new, visible console (a Windows Terminal
 * window popping up for every `Start-Process node ...`). A plain `$PSDefaultParameterValues` WindowStyle default
 * cannot be used: Windows PowerShell 5.1 then refuses an explicit -NoNewWindow ("Parameters -NoNewWindow and
 * -WindowStyle cannot be specified at the same time"), and a script-block default cannot leave it unset. So a
 * function shadows the cmdlet (aliases `start`/`saps` resolve to it too) and adds `-WindowStyle Hidden` only when
 * the call names neither -NoNewWindow (any prefix, or -nnw) nor -WindowStyle. It prints nothing and leaves exit
 * codes and the call's output (-PassThru) as they were.
 */
export const WINDOWS_HIDDEN_START_PROCESS =
  "function Start-Process { if (@($args | Where-Object { $_ -is [string] -and $_ -match '^-(nnw|no\\w*|wi\\w*)(:.*)?$' }).Count) " +
  "{ Microsoft.PowerShell.Management\\Start-Process @args } else { Microsoft.PowerShell.Management\\Start-Process @args -WindowStyle Hidden } }; ";

export function* execute(profile: Profile, name: string, raw: unknown, deadline: number): HostIoSteps<unknown | Pending> {
  if (!permitted(profile, name, yield* ioValue<boolean>({ op: "projectWriteAllowed", root: profile.root }))) {
    throw new Error(`tool refused: ${name}`);
  }
  if (parseExternalToolRef(name)?.kind === "plugin") {
    const ext = yield* startDomios(profile, name, raw, deadline);
    if (ext) return ext;
  }
  const a = checkToolArgs(name, raw);
  const domios = yield* startDomios(profile, name, a, deadline);
  if (domios) return domios;
  if (name === "shell") {
    if (!a.command || a.command.length > 32768) throw new Error("invalid shell command");
    const workdir = a.cwd
      ? yield* confinedPath(profile, a.cwd)
      : yield* host.io.fs.canonicalPath(profile.root);
    if (!workdir) throw new Error("root unavailable or denied by host");
    const windows = host.platform() === "windows";
    const cmd = windows
      ? `${WINDOWS_HIDDEN_START_PROCESS}Set-Location -LiteralPath ${host.shell.quoteFor(workdir, "windows")}; if (!$?) { exit 1 }; ${a.command}`
      : `cd ${host.shell.quoteFor(workdir, host.platform())} && ${a.command}`;
    const reqTimeout = typeof a.timeout_ms === "number" ? Math.max(1000, Math.min(300000, a.timeout_ms)) : 120000;
    let result: HostIoResult<"execStart">;
    try {
      result = yield* ioValue<HostIoResult<"execStart">>({
        op: "execStart",
        options: {
          bin: windows ? "powershell" : "sh",
          args: windows ? ["-NoProfile", "-NonInteractive", "-Command", cmd] : ["-c", cmd],
          timeoutMs: Math.max(1, Math.min(reqTimeout, deadline - host.unixNowMs())),
        },
      });
    } catch {
      throw new EffectUnconfirmed();
    }
    if (!result.jobId) throw new EffectUnconfirmed();
    return { jobId: result.jobId };
  }
  if (name === "read_file") {
    const rawContent = yield* read(yield* confinedPath(profile, a.path));
    const lines = rawContent.split(/\r?\n/);
    const totalLines = lines.length;
    const hasRange = a.offset !== undefined || a.limit !== undefined || a.numbered !== undefined;
    if (!hasRange) return { content: rawContent, totalLines };
    const startLine = Math.max(1, Math.min(totalLines, typeof a.offset === "number" ? a.offset : 1));
    const maxLines = Math.max(1, Math.min(2000, typeof a.limit === "number" ? a.limit : 400));
    const endLine = Math.min(totalLines, startLine + maxLines - 1);
    const slice = lines.slice(startLine - 1, endLine);
    const numbered = a.numbered !== false;
    const content = numbered ? slice.map((line, idx) => `${startLine + idx}: ${line}`).join("\n") : slice.join("\n");
    return { content, startLine, endLine, totalLines, truncated: endLine < totalLines };
  }
  if (name === "write_file" || name === "edit_file") {
    const path = yield* confinedPath(profile, a.path, name === "write_file");
    const before = (yield* host.io.fs.fileExists(path)) ? (yield* read(path)) : "";
    const expected = a.expected !== undefined ? a.expected : before;
    if (before !== expected) throw new Error("stale content");
    let next: string;
    let replacements = 0;
    if (name === "edit_file") {
      const ops: EditOp[] = Array.isArray(a.edits)
        ? a.edits
        : [{ old: a.old, new: a.new, ...(a.replace_all ? { replace_all: true } : {}) }];
      const applied = applyEdits(before, expected, ops);
      next = applied.next;
      replacements = applied.replacements;
    } else {
      next = a.content;
    }
    if (utf8Length(next) > MAX_FILE) throw new Error("write exceeds limit");
    const windows = host.platform() === "windows";
    const lockPath = windows ? `${path}.rotterdom.lock` : path;
    const lock = yield* host.io.fs.lockFile(lockPath);
    if (!lock) throw new Error("file lock unavailable or denied by host");
    let attempted = false;
    try {
      const content = (yield* host.io.fs.fileExists(path)) ? (yield* read(path)) : "";
      if (content !== expected) throw new Error("stale content");
      attempted = true;
      if (!(yield* host.io.fs.writeFileAtomic(path, next))) throw new Error("write failed or denied by host");
      return name === "edit_file" ? { path: a.path, written: true, replacements } : { path: a.path, written: true };
    } catch (error) {
      if (attempted) throw new EffectUnconfirmed();
      throw error;
    } finally {
      try {
        yield* host.io.fs.unlockFile(lock);
        if (windows) yield* host.io.fs.removeFile(lockPath);
      } catch (error) {
        if (attempted) throw new EffectUnconfirmed();
        throw error;
      }
    }
  }
  if (name === "glob" || name === "search") {
    const rawPattern = a.pattern || "**/*";
    const pattern = globPattern(rawPattern);
    if (name === "search" && (!a.text || a.text.length > 4096)) throw new Error("invalid search text");
    const budget = new IoBudget(IO_BUDGET);
    const root = yield* budget.run(host.io.fs.canonicalPath(profile.root));
    if (!root) throw new Error("root unavailable or denied by host");
    const normRoot = root.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "");
    const skipped = SKIP_DIRS.filter((dir) => !rawPattern.includes(dir));
    if (name === "search") {
      // One subprocess continuation instead of a directory walk plus a read per file.
      const query: SearchQuery = {
        text: a.text,
        regex: a.regex === true,
        ci: a.case_insensitive === true,
        context: typeof a.context === "number" ? Math.max(0, Math.min(5, a.context)) : 0,
        rawPattern,
        pattern,
        skipped,
        root,
        normRoot,
        timeoutMs: Math.max(1000, Math.min(SEARCH_TIMEOUT_MS, deadline - host.unixNowMs())),
      };
      for (const backend of ["rg", "git"] as const) {
        const found = yield* budget.run(searchWith(backend, query));
        if (found) return found;
      }
    }
    const maxDepth = rawPattern.includes("**") ? 8 : Math.min(8, rawPattern.split("/").length - 1);
    const files: string[] = [];
    const queue = [{ path: root, depth: 0 }];
    let visited = 0;
    let budgetExceeded = false;
    // A search walk leaves most of the budget for confined reads; a glob walk may spend all of it.
    const walkLimit = name === "glob" ? IO_BUDGET : SEARCH_WALK_BUDGET;
    while (queue.length && !budgetExceeded) {
      if (budget.used >= walkLimit) {
        budgetExceeded = true;
        break;
      }
      const dir = queue.shift()!;
      const entries = yield* budget.run(host.io.fs.readDir(dir.path));
      if (!Array.isArray(entries)) continue;
      for (const entry of entries.sort((x, y) => x.path.localeCompare(y.path))) {
        const normEntry = entry.path.replace(/^\\\\\?\\/, "").replace(/\\/g, "/");
        const rel = normEntry.startsWith(`${normRoot}/`) ? normEntry.slice(normRoot.length + 1) : normEntry.slice(normRoot.length + 1);
        const seg = entry.name || rel.split("/").pop() || "";
        if (entry.isDir && skipped.includes(seg)) continue;
        if (++visited > 2000) {
          budgetExceeded = true;
          break;
        }
        try {
          relativePath(root, rel);
        } catch {
          continue;
        }
        if (entry.isDir && dir.depth < maxDepth) queue.push({ path: entry.path, depth: dir.depth + 1 });
        if (entry.isFile && pattern.test(rel)) files.push(rel);
      }
    }
    if (name === "glob") return { files: files.sort().slice(0, 200), truncated: budgetExceeded || files.length > 200 };
    const useRegex = a.regex === true;
    const ci = a.case_insensitive === true;
    const ctxLines = typeof a.context === "number" ? Math.max(0, Math.min(5, a.context)) : 0;
    let matcher: (line: string) => boolean;
    if (useRegex) {
      let re: RegExp;
      try {
        re = new RegExp(a.text, ci ? "i" : "");
      } catch (err) {
        throw new Error(`invalid regex: ${String(err)}`);
      }
      matcher = (line) => re.test(line);
    } else if (ci) {
      const needle = a.text.toLowerCase();
      matcher = (line) => line.toLowerCase().includes(needle);
    } else {
      matcher = (line) => line.includes(a.text);
    }
    const matches: { path: string; line: number; text: string; before?: string[]; after?: string[] }[] = [];
    for (const file of files.sort()) {
      // Worst case for one confined read: root, a canonical + symlink check per segment, the read itself.
      if (budget.left() < 2 * file.split("/").length + 2) return { matches, truncated: true };
      let content: string;
      try {
        content = yield* budget.run(read(yield* budget.run(confinedPath(profile, file))));
      } catch {
        continue;
      }
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (matcher(lines[i])) {
          const hit: { path: string; line: number; text: string; before?: string[]; after?: string[] } = {
            path: file,
            line: i + 1,
            text: headUnits(lines[i], 500),
          };
          if (ctxLines > 0) {
            hit.before = lines.slice(Math.max(0, i - ctxLines), i).map((l) => headUnits(l, 500));
            hit.after = lines.slice(i + 1, Math.min(lines.length, i + 1 + ctxLines)).map((l) => headUnits(l, 500));
          }
          matches.push(hit);
          if (matches.length >= 200) return { matches, truncated: true };
        }
      }
    }
    return { matches, truncated: budgetExceeded };
  }
  throw new Error(`unknown tool: ${name}`);
}
