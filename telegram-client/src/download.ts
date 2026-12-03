import { FILE_MAX_MIB, baseName, parentDir } from "./messages";

export type DownloadArgs = {
  chat: string;
  messageId: string;
  out?: string;
  outIsDir: boolean;
  maxBytes?: number;
};

export type DownloadTarget = {
  path: string;
  root: string;
  mode: "dir" | "auto";
};

export type DownloadFailureKind =
  | "invalid-request"
  | "path-not-allowed"
  | "chat-not-found"
  | "not-logged-in"
  | "reauth-needed"
  | "message-not-found"
  | "no-media"
  | "file-too-large"
  | "rate-limited"
  | "upstream-rejected";

const DOWNLOAD_USAGE =
  "Usage: download <chat-id-or-name> <message-id> [--out <path> | --dir <dir>] [--max-bytes <bytes>].";
const MAX_ALLOWED_BYTES = FILE_MAX_MIB * 1024 * 1024;

export function parseDownloadArgs(args: string[]): DownloadArgs | { error: string } {
  if (args.length < 2) return { error: DOWNLOAD_USAGE };
  const chat = String(args[0] || "").trim();
  const messageId = String(args[1] || "").trim();
  if (!chat) return { error: DOWNLOAD_USAGE };
  if (!/^[1-9][0-9]{0,19}$/.test(messageId) || !Number.isSafeInteger(Number(messageId))) {
    return { error: `Message id must be a positive integer. ${DOWNLOAD_USAGE}` };
  }
  let out: string | undefined;
  let outIsDir = false;
  let maxBytes: number | undefined;
  for (let i = 2; i < args.length; i += 2) {
    const flag = String(args[i] ?? "");
    const value = args[i + 1];
    if (flag !== "--out" && flag !== "--dir" && flag !== "--max-bytes") {
      return { error: `Unexpected argument ${JSON.stringify(flag)}. ${DOWNLOAD_USAGE}` };
    }
    if (value === undefined || value === "") {
      return { error: `${flag} needs a value. ${DOWNLOAD_USAGE}` };
    }
    if (flag === "--out" || flag === "--dir") {
      if (out !== undefined) {
        return { error: `Specify at most one of --out or --dir. ${DOWNLOAD_USAGE}` };
      }
      if (/[\0\r\n]/.test(value)) {
        return { error: `${flag} must not contain control characters.` };
      }
      out = value;
      outIsDir = flag === "--dir";
    } else {
      if (maxBytes !== undefined) {
        return { error: `--max-bytes may be given once. ${DOWNLOAD_USAGE}` };
      }
      if (!/^[1-9][0-9]{0,15}$/.test(value)) {
        return { error: `--max-bytes must be a positive integer up to ${MAX_ALLOWED_BYTES}. ${DOWNLOAD_USAGE}` };
      }
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_ALLOWED_BYTES) {
        return { error: `--max-bytes must be a positive integer up to ${MAX_ALLOWED_BYTES}. ${DOWNLOAD_USAGE}` };
      }
      maxBytes = parsed;
    }
  }
  return { chat, messageId, out, outIsDir, maxBytes };
}

function hasTraversalSegment(raw: string): boolean {
  return raw.split(/[\\/]/).some((segment) => segment === "..");
}

function isWindowsDeviceOrUnc(raw: string): boolean {
  return /^\\\\[?.][\\/]/.test(raw) || /^\/\/[?.][\\/]/.test(raw) || /^\\\\/.test(raw) || /^\/\//.test(raw);
}

function isWindowsDriveAbsolute(raw: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(raw);
}

function isWindowsDriveRelative(raw: string): boolean {
  return /^[A-Za-z]:(?![\\/])/.test(raw);
}

export function normalizeAbsolutePath(raw: string, isWindows: boolean): { path: string } | { error: string } {
  if (!raw || /[\0\r\n]/.test(raw)) {
    return { error: "Path must be non-empty and free of control characters." };
  }
  if (hasTraversalSegment(raw)) {
    return { error: 'Path traversal ("..") is not allowed.' };
  }
  if (isWindows) {
    if (isWindowsDeviceOrUnc(raw)) {
      return { error: "Device and UNC paths are not allowed." };
    }
    if (isWindowsDriveRelative(raw)) {
      return { error: "Drive-relative paths are not allowed." };
    }
    if (!isWindowsDriveAbsolute(raw)) {
      return { error: "Path must be an absolute path with a drive letter." };
    }
    const drive = raw.slice(0, 2).toUpperCase();
    const rest = raw.slice(2);
    if (rest.includes(":")) {
      return { error: "Alternate data streams and embedded colons are not allowed." };
    }
    const segments = rest.split(/[\\/]+/).filter((part) => part !== "" && part !== ".");
    return { path: `${drive}\\${segments.join("\\")}` };
  }
  if (!raw.startsWith("/")) {
    return { error: "Path must be absolute." };
  }
  const segments = raw.split(/\/+/).filter((part) => part !== "" && part !== ".");
  return { path: `/${segments.join("/")}` };
}

export function isFilesystemRoot(normalizedPath: string, isWindows: boolean): boolean {
  return isWindows ? /^[A-Z]:\\$/i.test(normalizedPath) : normalizedPath === "/";
}

function comparablePath(normalizedPath: string, isWindows: boolean): string {
  return isWindows ? normalizedPath.toLowerCase() : normalizedPath;
}

export function isPathInsideRoot(
  candidateRaw: string,
  rootRaw: string,
  isWindows: boolean,
  allowEqualRoot = false,
): boolean {
  const candidate = normalizeAbsolutePath(candidateRaw, isWindows);
  const root = normalizeAbsolutePath(rootRaw, isWindows);
  if ("error" in candidate || "error" in root) return false;
  if (isFilesystemRoot(root.path, isWindows)) return false;
  const candCmp = comparablePath(candidate.path, isWindows);
  const rootCmp = comparablePath(root.path, isWindows);
  if (candCmp === rootCmp) return allowEqualRoot;
  const sep = isWindows ? "\\" : "/";
  const prefix = rootCmp.endsWith(sep) ? rootCmp : `${rootCmp}${sep}`;
  return candCmp.startsWith(prefix);
}

export function parseAllowedRoots(
  uploadsDir: string,
  extraDirs: string | string[] | undefined,
  isWindows: boolean,
): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return;
    const norm = normalizeAbsolutePath(trimmed, isWindows);
    if ("error" in norm) return;
    if (isFilesystemRoot(norm.path, isWindows)) return;
    const key = comparablePath(norm.path, isWindows);
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(norm.path);
  };
  add(uploadsDir);
  const rawExtras = Array.isArray(extraDirs)
    ? extraDirs
    : typeof extraDirs === "string"
      ? extraDirs.split(/[\r\n]+/)
      : [];
  for (const item of rawExtras) add(item);
  return roots;
}

function isRelativeInput(raw: string, isWindows: boolean): boolean {
  if (isWindows) {
    return !isWindowsDriveAbsolute(raw) && !isWindowsDriveRelative(raw) && !isWindowsDeviceOrUnc(raw) && !raw.startsWith("\\") && !raw.startsWith("/");
  }
  return !raw.startsWith("/");
}

function joinUnderRoot(root: string, relative: string, isWindows: boolean): { path: string } | { error: string } {
  if (!relative || /[\0\r\n]/.test(relative)) {
    return { error: "Output path must not be empty or contain control characters." };
  }
  if (relative.startsWith("~")) {
    return { error: "Home-relative (~) paths are not allowed; use a path inside uploadsDir." };
  }
  if (hasTraversalSegment(relative)) {
    return { error: 'Path traversal ("..") is not allowed.' };
  }
  if (isWindows && relative.includes(":")) {
    return { error: "Alternate data streams and colons are not allowed in relative paths." };
  }
  const sep = isWindows ? "\\" : "/";
  const segments = relative.split(/[\\/]+/).filter((part) => part !== "" && part !== ".");
  if (!segments.length) return { path: root };
  const combined = `${root.replace(/[\\/]+$/, "")}${sep}${segments.join(sep)}`;
  return normalizeAbsolutePath(combined, isWindows);
}

export function resolveDownloadTarget(
  uploadsDir: string,
  extraDirs: string | string[] | undefined,
  out: string | undefined,
  outIsDir: boolean,
  isWindows: boolean,
): DownloadTarget | { error: string } {
  const roots = parseAllowedRoots(uploadsDir, extraDirs, isWindows);
  if (!roots.length) {
    return { error: "path-not-allowed: The plugin uploadsDir is unavailable." };
  }
  const defaultRoot = roots[0];
  if (out === undefined) {
    return { path: defaultRoot, root: defaultRoot, mode: "dir" };
  }
  const trimmed = out.trim();
  if (!trimmed || /[\0\r\n]/.test(out)) {
    return { error: "path-not-allowed: Output path must be non-empty and free of control characters." };
  }
  if (hasTraversalSegment(trimmed)) {
    return { error: `path-not-allowed: Path traversal ("..") is refused. Save files inside ${defaultRoot}.` };
  }
  const trailingSep = /[\\/]$/.test(trimmed);
  let resolved: { path: string } | { error: string };
  if (isRelativeInput(trimmed, isWindows)) {
    resolved = joinUnderRoot(defaultRoot, trimmed, isWindows);
  } else {
    resolved = normalizeAbsolutePath(trimmed, isWindows);
  }
  if ("error" in resolved) {
    return { error: `path-not-allowed: ${resolved.error} Save files inside ${defaultRoot}.` };
  }
  const matchedRoot = roots.find((root) => isPathInsideRoot(resolved.path, root, isWindows, true));
  if (!matchedRoot) {
    return {
      error: `path-not-allowed: ${resolved.path} is outside the allowed download directories. Save files inside ${defaultRoot}${roots.length > 1 ? " (or a configured allowed download directory)" : ""}.`,
    };
  }
  const isEqualRoot = comparablePath(resolved.path, isWindows) === comparablePath(matchedRoot, isWindows);
  const canonicalizedPath = isEqualRoot
    ? matchedRoot
    : `${matchedRoot}${resolved.path.slice(matchedRoot.length)}`;
  return {
    path: canonicalizedPath,
    root: matchedRoot,
    mode: outIsDir || trailingSep || isEqualRoot ? "dir" : "auto",
  };
}

export function ancestorDirsWithinRoot(targetPath: string, root: string, isWindows: boolean): string[] {
  const target = normalizeAbsolutePath(targetPath, isWindows);
  const normRoot = normalizeAbsolutePath(root, isWindows);
  if ("error" in target || "error" in normRoot) return [];
  if (!isPathInsideRoot(target.path, normRoot.path, isWindows, true)) return [];
  if (comparablePath(target.path, isWindows) === comparablePath(normRoot.path, isWindows)) return [normRoot.path];
  const sep = isWindows ? "\\" : "/";
  const suffix = target.path.slice(normRoot.path.length).replace(/^[\\/]+/, "");
  const parts = suffix.split(/[\\/]+/).filter(Boolean);
  const chain = [normRoot.path];
  let current = normRoot.path;
  for (const part of parts) {
    current = `${current}${sep}${part}`;
    chain.push(current);
  }
  return chain;
}

export function verifyDownloadedFilePath(
  reportedPath: string | null | undefined,
  targetPath: string,
  targetMode: "dir" | "file",
  matchedRoot: string,
  isWindows: boolean,
): { path: string; name: string } | { error: string } {
  const raw = typeof reportedPath === "string" ? reportedPath.trim() : "";
  let candidate: { path: string } | { error: string };
  if (raw) {
    if (hasTraversalSegment(raw)) {
      return { error: `path-not-allowed: Downloaded path contained traversal ("..") and was refused.` };
    }
    if (isRelativeInput(raw, isWindows)) {
      const base = targetMode === "dir" ? targetPath : parentDir(targetPath);
      candidate = joinUnderRoot(base, raw, isWindows);
    } else {
      candidate = normalizeAbsolutePath(raw, isWindows);
    }
  } else if (targetMode === "file") {
    candidate = normalizeAbsolutePath(targetPath, isWindows);
  } else {
    return { error: "upstream-rejected: tg download did not report the saved file path." };
  }
  if ("error" in candidate) {
    return { error: `path-not-allowed: Downloaded path was rejected (${candidate.error}).` };
  }
  if (!isPathInsideRoot(candidate.path, matchedRoot, isWindows, false)) {
    return {
      error: `path-not-allowed: Downloaded path ${candidate.path} is outside the allowed download root ${matchedRoot}.`,
    };
  }
  const canonicalPath = `${matchedRoot}${candidate.path.slice(matchedRoot.length)}`;
  const name = baseName(canonicalPath);
  if (!name || name === "." || name === "..") {
    return { error: "path-not-allowed: Downloaded file name is invalid." };
  }
  return { path: canonicalPath, name };
}

export function effectiveDownloadMaxBytes(configuredMaxBytes: number, requestedMaxBytes?: number): number {
  const safeConfigured = Math.max(1, Math.min(MAX_ALLOWED_BYTES, Math.floor(configuredMaxBytes)));
  if (requestedMaxBytes === undefined) return safeConfigured;
  return Math.max(1, Math.min(safeConfigured, Math.floor(requestedMaxBytes)));
}

export function downloadTimeoutMs(maxBytes: number): number {
  return Math.min(10 * 60_000, 60_000 + Math.ceil(Math.max(1, maxBytes) / (256 * 1024)) * 1000);
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  flac: "audio/flac",
  aac: "audio/aac",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  zip: "application/zip",
  gz: "application/gzip",
  tar: "application/x-tar",
  "7z": "application/x-7z-compressed",
  rar: "application/vnd.rar",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function inferMimeType(fileName: string, upstreamMime?: string | null): string {
  const cleanUpstream = typeof upstreamMime === "string" ? upstreamMime.trim() : "";
  if (cleanUpstream && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(cleanUpstream)) {
    return cleanUpstream.toLowerCase();
  }
  const dot = fileName.lastIndexOf(".");
  if (dot > 0 && dot < fileName.length - 1) {
    const ext = fileName.slice(dot + 1).toLowerCase();
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  return "application/octet-stream";
}

export function scrubDownloadSecrets(text: string, values: string[]): string {
  let out = String(text || "");
  for (const value of values) {
    if (value) out = out.split(value).join("[redacted]");
  }
  out = out.replace(/\b(?:bot)?[0-9]{6,15}:[A-Za-z0-9_-]{20,}\b/g, "[redacted]");
  out = out.replace(/(tg:\/\/login\?token=)[A-Za-z0-9_=-]+/gi, "$1[redacted]");
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[redacted]");
  return out;
}

export type HistoryMedia = {
  type: string;
  size: number | null;
  name: string | null;
};

function cleanOptionalSize(value: unknown): number | null {
  const num = Number(value);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

function cleanOptionalName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function historyMediaMarker(raw: any): HistoryMedia | null {
  if (!raw || raw.media === undefined || raw.media === null) return null;
  if (typeof raw.media === "string") {
    const type = raw.media.trim();
    if (!type) return null;
    return {
      type,
      size: cleanOptionalSize(raw.media_size ?? raw.file_size ?? raw.size),
      name: cleanOptionalName(raw.media_name ?? raw.file_name ?? raw.filename),
    };
  }
  if (typeof raw.media === "object") {
    const type = cleanOptionalName(raw.media.type ?? raw.media.kind);
    if (!type) return null;
    return {
      type,
      size: cleanOptionalSize(raw.media.size ?? raw.media.file_size ?? raw.media_size),
      name: cleanOptionalName(raw.media.name ?? raw.media.file_name ?? raw.media.filename ?? raw.media_name),
    };
  }
  return null;
}

export function classifyDownloadFailure(message: string): { kind: DownloadFailureKind; detail: string } {
  const text = String(message || "").trim();
  if (/not authorized|auth_key_unregistered|session_revoked|session_expired|user_deactivated|authorization key/i.test(text)) {
    return {
      kind: "reauth-needed",
      detail: "Telegram authorization expired or was revoked. Complete login in Telegram Client before downloading again.",
    };
  }
  if (/not logged in|no active session|run tg login/i.test(text)) {
    return {
      kind: "not-logged-in",
      detail: "Sign in to Telegram Client before downloading files.",
    };
  }
  const flood = text.match(/FLOOD_WAIT_(\d+)/i) || text.match(/wait of\s+(\d+)\s+seconds/i);
  if (flood) {
    return {
      kind: "rate-limited",
      detail: `Telegram asked this account to wait ${flood[1]} seconds before downloading again.`,
    };
  }
  if (/message\s+#?\d+\s+not found|MESSAGE_ID_INVALID|MSG_ID_INVALID/i.test(text)) {
    return {
      kind: "message-not-found",
      detail: text || "The requested message was not found in this chat.",
    };
  }
  if (/no downloadable media|has no media|no media/i.test(text)) {
    return {
      kind: "no-media",
      detail: text || "The message has no downloadable media attachment.",
    };
  }
  if (/FILE_TOO_BIG|file is too big|too large|exceeds.*size.*limit/i.test(text)) {
    return {
      kind: "file-too-large",
      detail: text || "The file exceeds Telegram's download size limit.",
    };
  }
  return {
    kind: "upstream-rejected",
    detail: text || "Telegram download did not complete.",
  };
}
