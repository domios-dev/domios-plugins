import type { Profile } from "./types";
import { TOOL_SPECS } from "./toolspec";
import { indexPluginVerbs, parseExternalToolRef } from "./specializations";

export function permitted(profile: Profile, name: string, rootWritable = true): boolean {
  if (profile.decisionOnly) return false;
  if (!profile.allow.includes(name) || profile.deny.includes(name) || profile.deny.includes("*")) return false;

  const spec = TOOL_SPECS.find((tool) => tool.name === name);
  if (spec) {
    if (spec.effect === "write" && profile.readOnly) return false;
    if (!rootWritable && (name === "shell" || name === "write_file" || name === "edit_file")) return false;
    if (spec.domios) {
      if (!profile.ownTab?.bindingNonce) return false;
      if (spec.target && !profile.targets?.[spec.target]?.length) return false;
      if (spec.effect === "write" && (!rootWritable || profile.deny.includes("shell"))) return false;
    }
    return true;
  }

  const ref = parseExternalToolRef(name);
  if (ref?.kind === "plugin") {
    if (!profile.ownTab?.bindingNonce) return false;
    const verb = indexPluginVerbs(profile.pluginVerbs).get(name);
    if (!verb) return false;
    if (profile.readOnly && !verb.readOnly) return false;
    return true;
  }

  return false;
}

export function offeredTools(profile: Profile, rootWritable = true): string[] {
  if (profile.decisionOnly) return [];
  const out: string[] = [];
  const seen = new Set<string>();

  if (profile.toolPolicy === "exclusive") {
    // Exclusive mode offers strictly the declared allowlist minus deny/host/readOnly restrictions.
    for (const name of profile.allow) {
      if (seen.has(name)) continue;
      if (permitted(profile, name, rootWritable)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  }

  for (const spec of TOOL_SPECS) {
    if (permitted(profile, spec.name, rootWritable)) {
      seen.add(spec.name);
      out.push(spec.name);
    }
  }
  for (const name of profile.allow) {
    if (seen.has(name)) continue;
    if (parseExternalToolRef(name)?.kind === "plugin" && permitted(profile, name, rootWritable)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

export function inside(root: string, path: string, windows = false): boolean {
  const norm = (s: string) => {
    const value = s.replace(/\\/g, "/").replace(/\/+$/, "");
    return windows ? value.toLowerCase() : value;
  };
  const r = norm(root), p = norm(path);
  return p === r || p.startsWith(`${r}/`);
}

export function relativePath(root: string, path: string): string {
  if (!path || /[\x00-\x1f]/.test(path) || /^[\\/]|^[A-Za-z]:/.test(path)) throw new Error("path must be root-relative");
  const parts = path.replace(/\\/g, "/").split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || /[:]/.test(p)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p) || /[. ]$/.test(p))) throw new Error("unsafe path");
  return `${root.replace(/[\\/]+$/, "")}/${parts.join("/")}`;
}

export function edited(content: string, expected: string, old: string, replacement: string): string {
  if (content !== expected) throw new Error("stale content");
  if (!old || content.indexOf(old) < 0 || content.indexOf(old) !== content.lastIndexOf(old)) throw new Error("edit requires one unique match");
  return content.replace(old, () => replacement);
}

export function applyEdits(
  content: string,
  expected: string,
  ops: readonly { old: string; new: string; replace_all?: boolean }[],
): { next: string; replacements: number } {
  if (content !== expected) throw new Error("stale content");
  let current = content;
  let replacements = 0;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op.old) throw new Error(`edit[${i}] requires non-empty old text`);
    if (op.replace_all) {
      const parts = current.split(op.old);
      if (parts.length < 2) throw new Error(`edit[${i}] target not found`);
      replacements += parts.length - 1;
      current = parts.join(op.new);
    } else {
      const first = current.indexOf(op.old);
      if (first < 0) throw new Error(`edit[${i}] target not found`);
      if (first !== current.lastIndexOf(op.old)) throw new Error(`edit[${i}] requires one unique match (or set replace_all: true)`);
      current = current.slice(0, first) + op.new + current.slice(first + op.old.length);
      replacements += 1;
    }
  }
  return { next: current, replacements };
}

export function globPattern(pattern: string): RegExp {
  if (pattern.length > 256) throw new Error("glob too long");
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === "*" && pattern[i + 1] === "*") {
      i++;
      if (pattern[i + 1] === "/") { i++; out += "(?:.*/)?"; } else out += ".*";
    } else if (pattern[i] === "*") out += "[^/]*";
    else if (pattern[i] === "?") out += "[^/]";
    else if (pattern[i] === "{") {
      const close = pattern.indexOf("}", i + 1);
      if (close > i + 1 && !pattern.slice(i + 1, close).includes("{")) {
        const alts = pattern.slice(i + 1, close).split(",").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        out += `(?:${alts.join("|")})`;
        i = close;
        continue;
      }
      out += "\\{";
    } else out += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}
