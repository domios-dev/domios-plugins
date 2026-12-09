import { ioValue, type HostIoSteps } from "@codeterm/plugin-sdk";
import { stateDir } from "../../shared/src/host-paths";
import type { ChatTurn, ImageAttachmentRef, IncomingImageAttachment, Profile } from "./types";
import { digestCallSignature } from "./history";
import { confinedPath, ownPadDir } from "./runtime";
import { inside } from "./policy";
import { headUnits } from "./textCut";

export const MAX_IMAGE_ATTACHMENTS_PER_TURN = 16;
export const MAX_INBOUND_ATTACHMENT_BYTES = 8 * 1024 * 1024;
/** Maximum uncached image files hydrated per model request so image hydration never approaches the 256-step host ceiling. */
export const MAX_HYDRATE_IMAGES_PER_CALL = 32;
/** Approximate prompt token cost of one live image_url content part for context budgeting. */
export const IMAGE_ATTACHMENT_ESTIMATED_TOKENS = 1_024;

export interface CachedImagePayload {
  mimeType: string;
  base64: string;
}

export type ImageDataCache = Map<string, CachedImagePayload>;

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  svg: "image/svg+xml",
};

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

export function parseDataUri(raw: string): { mimeType: string; base64: string } | null {
  const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw.trim());
  if (!match) return null;
  return {
    mimeType: match[1].toLowerCase(),
    base64: match[2].replace(/\s+/g, ""),
  };
}

export function normalizeImageMimeType(rawMime?: string, path?: string): string | null {
  const cleaned = typeof rawMime === "string" ? rawMime.split(";")[0].trim().toLowerCase() : "";
  if (cleaned.startsWith("image/")) {
    return cleaned === "image/jpg" ? "image/jpeg" : cleaned;
  }
  if (cleaned) return null;
  if (typeof path === "string" && path) {
    const ext = path.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase() ?? "";
    if (ext && MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  return null;
}

export function isImageAttachment(raw: IncomingImageAttachment): boolean {
  const mime = raw.mimeType ?? raw.mime_type;
  if (typeof raw.data === "string") {
    const parsed = parseDataUri(raw.data);
    if (parsed) return parsed.mimeType.startsWith("image/");
  }
  if (typeof raw.url === "string") {
    const parsed = parseDataUri(raw.url);
    if (parsed) return parsed.mimeType.startsWith("image/");
  }
  return normalizeImageMimeType(mime, raw.path) !== null;
}

export function imageRefCacheKey(ref: ImageAttachmentRef): string {
  return ref.path || ref.sha256 || ref.url || ref.id;
}

export function imageRefLabel(ref: ImageAttachmentRef): string {
  if (ref.path) return ref.path;
  if (ref.url && !ref.url.startsWith("data:")) return ref.url;
  if (ref.sha256) return `sha256:${ref.sha256.slice(0, 12)}`;
  return ref.id;
}

export function formatImagePlaceholder(ref: ImageAttachmentRef): string {
  return `[image: ${imageRefLabel(ref)}]`;
}

/** Drops live image attachments on a turn down to compact `[image: <path>]` text markers. */
export function dropTurnImageParts(turn: ChatTurn): ChatTurn {
  if (!turn.attachments?.length) return turn;
  const markers = turn.attachments.map(formatImagePlaceholder).join("\n");
  const content = turn.content ? `${turn.content}\n${markers}` : markers;
  const { attachments: _dropped, ...rest } = turn;
  return { ...rest, content };
}

function safeFileSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "image";
}

function extensionForMime(mimeType: string): string {
  return EXT_BY_MIME[mimeType.toLowerCase()] ?? "png";
}

function isPathInWorkingArea(profile: Profile, candidatePath: string): boolean {
  const windows = host.platform() === "windows";
  const padDir = ownPadDir(profile);
  if (padDir && inside(padDir, candidatePath, windows)) return true;
  if (profile.root && inside(profile.root, candidatePath, windows)) return true;
  return false;
}

/** Extracts raw base64 payload + mimeType from an incoming attachment when inline bytes were provided. */
export function extractIncomingImageBytes(
  raw: IncomingImageAttachment,
): { mimeType: string; base64: string } | null {
  const declaredMime = normalizeImageMimeType(raw.mimeType ?? raw.mime_type, raw.path);
  if (typeof raw.data === "string" && raw.data.trim()) {
    const uri = parseDataUri(raw.data);
    if (uri) {
      if (!uri.mimeType.startsWith("image/")) return null;
      return uri;
    }
    const base64 = raw.data.replace(/\s+/g, "");
    if (!base64) return null;
    return { mimeType: declaredMime ?? "image/png", base64 };
  }
  if (typeof raw.url === "string" && raw.url.trim()) {
    const uri = parseDataUri(raw.url);
    if (uri && uri.mimeType.startsWith("image/")) return uri;
  }
  return null;
}

function* writeWorkingAreaImage(
  profile: Profile,
  sessionId: string,
  fileName: string,
  mimeType: string,
  base64: string,
): HostIoSteps<string> {
  const payload = `data:${mimeType};base64,${base64}`;
  // Prefer the session's own agent pad, then writable project root, then plugin data state dir.
  if (ownPadDir(profile)) {
    try {
      const target = yield* confinedPath(profile, `pad:attachments/${fileName}`, true);
      if (yield* host.io.fs.writeFileAtomic(target, payload)) {
        return target;
      }
    } catch {
      // Fall through to project root or state dir.
    }
  }
  try {
    const writable = yield* ioValue<boolean>({ op: "projectWriteAllowed", root: profile.root });
    if (writable) {
      const target = yield* confinedPath(profile, `.rotterdom-attachments/${fileName}`, true);
      if (yield* host.io.fs.writeFileAtomic(target, payload)) {
        return target;
      }
    }
  } catch {
    // Fall through to plugin data dir.
  }
  const manifest = typeof host.manifestJson === "function" ? host.manifestJson() : null;
  const parsedId: unknown = manifest ? (JSON.parse(manifest) as { id?: unknown }).id : null;
  const pluginId = typeof parsedId === "string" && /^[a-z][a-z0-9-]*$/.test(parsedId) ? parsedId : "rotterdom";
  const dir = `${stateDir(host.dataDir(), pluginId)}/attachments/${safeFileSegment(sessionId)}`;
  yield* host.io.fs.makeDirs(dir);
  const fallbackTarget = `${dir}/${fileName}`;
  yield* host.io.fs.writeFileAtomic(fallbackTarget, payload);
  return fallbackTarget;
}

/**
 * Resolves incoming image attachments into persisted reference-only `ImageAttachmentRef` entries
 * (never storing base64 inline in history). Caches live base64 payloads in `imageCache` when
 * `vision` is enabled, or ensures each image has a saved file path in the session's working area
 * when `vision` is disabled.
 */
export function* prepareIncomingImages(params: {
  profile: Profile;
  sessionId: string;
  run: number;
  attachments: readonly IncomingImageAttachment[];
  vision: boolean;
  imageCache: ImageDataCache;
}): HostIoSteps<{ refs: ImageAttachmentRef[]; savedPaths: string[] }> {
  const { profile, sessionId, run, attachments, vision, imageCache } = params;
  const refs: ImageAttachmentRef[] = [];
  const savedPaths: string[] = [];
  const limited = attachments.slice(0, MAX_IMAGE_ATTACHMENTS_PER_TURN);

  for (let i = 0; i < limited.length; i++) {
    const raw = limited[i];
    if (!raw || typeof raw !== "object" || !isImageAttachment(raw)) continue;

    const extracted = extractIncomingImageBytes(raw);
    const mimeType =
      extracted?.mimeType ?? normalizeImageMimeType(raw.mimeType ?? raw.mime_type, raw.path) ?? "image/png";
    const id = typeof raw.id === "string" && raw.id.trim() ? headUnits(raw.id.trim(), 256) : `img_${run}_${i}`;
    const sha256 = extracted ? digestCallSignature(extracted.base64) : undefined;
    const rawPath = typeof raw.path === "string" && raw.path.trim() ? raw.path.trim() : undefined;
    const rawUrl =
      typeof raw.url === "string" && raw.url.trim() && !raw.url.trim().toLowerCase().startsWith("data:")
        ? raw.url.trim()
        : undefined;

    let persistedPath = rawPath;
    const ext = extensionForMime(mimeType);
    const fileName = `${safeFileSegment(id)}-${(sha256 ?? safeFileSegment(`${run}_${i}`)).slice(0, 12)}.${ext}`;

    if (!vision) {
      // Non-vision model: guarantee a saved file path in the session's working area.
      // If the host already staged a readable file on disk (e.g. pad inbox or cwd), preserve it losslessly.
      const hostStaged =
        Boolean(persistedPath) &&
        (isPathInWorkingArea(profile, persistedPath!) || (yield* host.io.fs.fileExists(persistedPath!)));
      if (!hostStaged) {
        if (extracted) {
          persistedPath = yield* writeWorkingAreaImage(profile, sessionId, fileName, mimeType, extracted.base64);
        } else if (!persistedPath && rawUrl) {
          persistedPath = yield* writeWorkingAreaImage(profile, sessionId, `${safeFileSegment(id)}.txt`, "text/plain", rawUrl);
        }
      }
      if (persistedPath) savedPaths.push(persistedPath);
    } else if (!persistedPath && extracted) {
      // Vision model with inline base64 and no host path: save by reference so history never carries inline base64.
      persistedPath = yield* writeWorkingAreaImage(profile, sessionId, fileName, mimeType, extracted.base64);
    }

    const ref: ImageAttachmentRef = {
      id,
      mimeType,
      ...(persistedPath ? { path: persistedPath } : {}),
      ...(sha256 ? { sha256 } : {}),
      ...(rawUrl ? { url: rawUrl } : {}),
    };

    if (extracted) {
      imageCache.set(imageRefCacheKey(ref), { mimeType, base64: extracted.base64 });
      if (sha256) imageCache.set(sha256, { mimeType, base64: extracted.base64 });
      if (persistedPath) imageCache.set(persistedPath, { mimeType, base64: extracted.base64 });
    }
    refs.push(ref);
  }

  return { refs, savedPaths };
}

/** Resolves a persisted `ImageAttachmentRef` to an OpenAI `image_url` string when vision is active and payload is available. */
export function resolveImageUrlForWire(
  ref: ImageAttachmentRef,
  vision: boolean,
  imageCache?: ImageDataCache,
): string | null {
  if (!vision) return null;
  if (imageCache) {
    const hit =
      imageCache.get(imageRefCacheKey(ref)) ??
      (ref.path ? imageCache.get(ref.path) : undefined) ??
      (ref.sha256 ? imageCache.get(ref.sha256) : undefined) ??
      imageCache.get(ref.id);
    if (hit) {
      return `data:${hit.mimeType};base64,${hit.base64}`;
    }
  }
  if (ref.url && /^https?:\/\//i.test(ref.url)) {
    return ref.url;
  }
  return null;
}

const loggedImageCap = new WeakSet<ImageDataCache>();

/** Counts uncached image attachment paths across user turns (optionally skipping already-attempted paths). */
export function countUncachedImagePaths(
  turns: readonly ChatTurn[],
  imageCache: ImageDataCache,
  attempted?: ReadonlySet<string>,
): number {
  const seen = new Set<string>();
  for (const turn of turns) {
    if (turn.role !== "user" || !turn.attachments?.length) continue;
    for (const ref of turn.attachments) {
      if (resolveImageUrlForWire(ref, true, imageCache)) continue;
      if (!ref.path || attempted?.has(ref.path)) continue;
      seen.add(ref.path);
    }
  }
  return seen.size;
}

/** Hydrates cached data-URI files saved in the working area back into `imageCache` when needed (e.g., after session reload). */
export function* hydrateCachedImages(
  turns: readonly ChatTurn[],
  vision: boolean,
  imageCache: ImageDataCache,
  attempted?: Set<string>,
): HostIoSteps<{ hydrated: number; remaining: number }> {
  if (!vision) return { hydrated: 0, remaining: 0 };
  let reads = 0;
  let hydrated = 0;
  const remainingPaths = new Set<string>();
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn.role !== "user" || !turn.attachments?.length) continue;
    for (const ref of turn.attachments) {
      if (resolveImageUrlForWire(ref, true, imageCache)) continue;
      if (!ref.path || attempted?.has(ref.path)) continue;
      if (reads >= MAX_HYDRATE_IMAGES_PER_CALL) {
        remainingPaths.add(ref.path);
        continue;
      }
      reads++;
      attempted?.add(ref.path);
      try {
        const text = yield* host.io.fs.readFile(ref.path);
        if (!text) continue;
        const parsed = parseDataUri(text);
        if (parsed) {
          imageCache.set(imageRefCacheKey(ref), parsed);
          imageCache.set(ref.path, parsed);
          if (ref.sha256) imageCache.set(ref.sha256, parsed);
          hydrated++;
        }
      } catch {
        // Best-effort hydration: unavailable files degrade cleanly to `[image: <path>]`.
      }
    }
  }
  const remaining = remainingPaths.size;
  if (remaining > 0 && !attempted && !loggedImageCap.has(imageCache)) {
    loggedImageCap.add(imageCache);
    try {
      host.log(
        "warn",
        `[rotterdom.images] ${remaining} older image attachment(s) exceeded per-call hydration cap (${MAX_HYDRATE_IMAGES_PER_CALL}); sending as [image: <path>] placeholders`,
      );
    } catch {
      /* logging is best effort */
    }
  }
  return { hydrated, remaining };
}
