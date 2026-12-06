import { ioValue, type HostIoSteps, type HostIoResult } from "@codeterm/plugin-sdk";
import type { Profile } from "./types";
import { checkToolArgs } from "./toolspec";
import { edited, globPattern, inside, permitted, relativePath } from "./policy";
import { EffectUnconfirmed } from "./history";
import { startDomios } from "./domios";
import { parseExternalToolRef } from "./specializations";

export type Pending = { jobId: string; domios?: true };
const MAX_FILE = 128 * 1024;

export function* confinedPath(profile: Profile, name: string, writing = false): HostIoSteps<string> {
  const root = yield* host.io.fs.canonicalPath(profile.root);
  if (!root) throw new Error("root unavailable or denied by host");
  const path = relativePath(root, name);
  const windows = host.platform() === "windows";
  const parts = path.slice(root.length + 1).split("/");
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current += `/${parts[i]}`;
    const canonical = yield* host.io.fs.canonicalPath(current);
    if (!canonical) {
      if (writing && i === parts.length - 1 && !(yield* host.io.fs.fileExists(current))) return current;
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
  if (content.length > MAX_FILE || unescape(encodeURIComponent(content)).length > MAX_FILE) {
    throw new Error("file exceeds read limit");
  }
  return content;
}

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
    const root = yield* host.io.fs.canonicalPath(profile.root);
    if (!root) throw new Error("root unavailable or denied by host");
    const windows = host.platform() === "windows";
    const cmd = windows
      ? `Set-Location -LiteralPath ${host.shell.quoteFor(root, "windows")}; if (!$?) { exit 1 }; ${a.command}`
      : `cd ${host.shell.quoteFor(root, host.platform())} && ${a.command}`;
    let result: HostIoResult<"execStart">;
    try {
      result = yield* ioValue<HostIoResult<"execStart">>({
        op: "execStart",
        options: {
          bin: windows ? "powershell" : "sh",
          args: windows ? ["-NoProfile", "-NonInteractive", "-Command", cmd] : ["-c", cmd],
          timeoutMs: Math.max(1, Math.min(120000, deadline - host.unixNowMs())),
        },
      });
    } catch {
      throw new EffectUnconfirmed();
    }
    if (!result.jobId) throw new EffectUnconfirmed();
    return { jobId: result.jobId };
  }
  if (name === "read_file") return { content: yield* read(yield* confinedPath(profile, a.path)) };
  if (name === "write_file" || name === "edit_file") {
    const path = yield* confinedPath(profile, a.path, name === "write_file");
    const before = (yield* host.io.fs.fileExists(path)) ? (yield* read(path)) : "";
    const expected = a.expected !== undefined ? a.expected : before;
    if (before !== expected) throw new Error("stale content");
    const next = name === "edit_file" ? edited(before, expected, a.old, a.new) : a.content;
    if (unescape(encodeURIComponent(next)).length > MAX_FILE) throw new Error("write exceeds limit");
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
      return { path: a.path, written: true };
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
    const root = yield* host.io.fs.canonicalPath(profile.root);
    if (!root) throw new Error("root unavailable or denied by host");
    const normRoot = root.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "");
    const SKIP_DIRS = new Set(["node_modules", ".git", "target", "dist", ".next", ".turbo", ".venv", "__pycache__"]);
    const maxDepth = rawPattern.includes("**") ? 8 : Math.min(8, rawPattern.split("/").length - 1);
    const files: string[] = [];
    const queue = [{ path: root, depth: 0 }];
    let visited = 0;
    let budgetExceeded = false;
    while (queue.length && !budgetExceeded) {
      const dir = queue.shift()!;
      const entries = yield* host.io.fs.readDir(dir.path);
      if (!Array.isArray(entries)) continue;
      for (const entry of entries.sort((x, y) => x.path.localeCompare(y.path))) {
        const normEntry = entry.path.replace(/^\\\\\?\\/, "").replace(/\\/g, "/");
        const rel = normEntry.startsWith(`${normRoot}/`) ? normEntry.slice(normRoot.length + 1) : normEntry.slice(normRoot.length + 1);
        const seg = entry.name || rel.split("/").pop() || "";
        if (entry.isDir && SKIP_DIRS.has(seg) && !rawPattern.includes(seg)) continue;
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
    if (!a.text || a.text.length > 4096) throw new Error("invalid search text");
    const matches: { path: string; line: number; text: string }[] = [];
    for (const file of files.sort()) {
      let content: string;
      try {
        content = yield* read(yield* confinedPath(profile, file));
      } catch {
        continue;
      }
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes(a.text)) {
          matches.push({ path: file, line: i + 1, text: lines[i].slice(0, 500) });
          if (matches.length >= 200) return { matches, truncated: true };
        }
      }
    }
    return { matches, truncated: false };
  }
  throw new Error(`unknown tool: ${name}`);
}
