import { completeLines, stripAnsi } from "./login-qr";

export type LoginStepKind = "password" | "code" | "phone" | "input";
export type LoginInputSlot = "login_password" | "login_code" | "login_phone";
export type LoginInputKind = "password" | "code" | "token";

export type LoginStep = {
  kind: LoginStepKind;
  prompt: string;
  hint: string | null;
  retry: boolean;
  submittable: boolean;
  liveStdin?: boolean;
};

export type LoginOutcome =
  | { phase: "input-required"; step: LoginStep }
  | { phase: "failed"; failure: string }
  | { phase: "running" };

export type NextLoginAction =
  | "done"
  | "show-qr"
  | "wait"
  | "ask-phone"
  | "ask-code"
  | "ask-password"
  | "unsupported-step"
  | "fix-credentials"
  | "start-login";

const PROMPT_LABEL = /^(.*\S)\s*:\s*$/;
// With piped stdin (no TTY echo), tg writes consecutive prompts on the same stderr line
// without an intervening newline (e.g. "Phone (...): Code (sent via Telegram): ").
const LIVE_2FA_PROMPT = /(?:^|:\s+)2FA password:\s*$/i;
const LIVE_CODE_PROMPT = /(?:^|:\s+)(Code(?:\s*\((sent via [^)]+)\))?):\s*$/i;
const LIVE_PHONE_PROMPT = /(?:^|:\s+)(Phone(?:\s*\([^)]+\))?):\s*$/i;
const INVALID_PASSWORD_RETRY = /(?:^|:\s+)Invalid password,\s*try again\.?$/i;
const TRAILING_KNOWN_PROMPT = /(?:^|:\s+)((?:2FA password|Code(?:\s*\([^)]+\))?|Phone(?:\s*\([^)]+\))?)):\s*$/i;

export function inputSlotForStep(step: LoginStep | null | undefined): { slot: LoginInputSlot; kind: LoginInputKind } | null {
  if (!step || !step.submittable) return null;
  if (step.kind === "password") return { slot: "login_password", kind: "password" };
  if (step.kind === "code") return { slot: "login_code", kind: "code" };
  if (step.kind === "phone") return { slot: "login_phone", kind: "token" };
  return null;
}

function stepForPrompt(label: string, retry: boolean, liveStdin: boolean): LoginStep {
  if (/^2FA password$/i.test(label)) {
    return {
      kind: "password",
      prompt: "Enter your two-step verification password",
      hint: retry ? "Telegram rejected that password. Enter it again." : null,
      retry,
      submittable: true,
      ...(liveStdin ? { liveStdin: true } : {}),
    };
  }
  if (/^Code\b/i.test(label)) {
    const via = label.match(/\(sent via ([^)]+)\)/i);
    return {
      kind: "code",
      prompt: via ? `Enter the code sent via ${via[1]}` : "Enter the login code",
      hint: null,
      retry,
      submittable: liveStdin,
      ...(liveStdin ? { liveStdin: true } : {}),
    };
  }
  if (/^Phone\b/i.test(label)) {
    return {
      kind: "phone",
      prompt: "Enter the account phone number",
      hint: null,
      retry,
      submittable: liveStdin,
      ...(liveStdin ? { liveStdin: true } : {}),
    };
  }
  return { kind: "input", prompt: label, hint: null, retry, submittable: false };
}

function matchLivePrompt(line: string, prevCompleteLine: string): LoginStep | null {
  const clean = stripAnsi(line).trim();
  if (!clean) return null;
  if (LIVE_2FA_PROMPT.test(clean)) {
    const retry = INVALID_PASSWORD_RETRY.test(stripAnsi(prevCompleteLine).trim());
    return stepForPrompt("2FA password", retry, true);
  }
  const codeMatch = clean.match(LIVE_CODE_PROMPT);
  if (codeMatch) {
    return stepForPrompt(codeMatch[1], false, true);
  }
  const phoneMatch = clean.match(LIVE_PHONE_PROMPT);
  if (phoneMatch) {
    return stepForPrompt(phoneMatch[1], false, true);
  }
  return null;
}

function classifyFinalLine(last: string): LoginOutcome | null {
  if (!last) return null;
  const prompted = last.match(/^(.*?:)\s*tg: (.*)$/);
  if (prompted && prompted[1].trim()) {
    const failure = prompted[2].trim();
    if (/\bEOF\b/.test(failure)) {
      const prefix = prompted[1].trim();
      const known = prefix.match(TRAILING_KNOWN_PROMPT);
      if (known) return { phase: "input-required", step: stepForPrompt(known[1], false, false) };
      const label = prefix.match(PROMPT_LABEL);
      if (label) return { phase: "input-required", step: stepForPrompt(label[1], false, false) };
    }
    if (/2fa password/i.test(failure) && /invalid password|PASSWORD_HASH_INVALID/i.test(failure)) {
      return { phase: "input-required", step: stepForPrompt("2FA password", true, false) };
    }
    return { phase: "failed", failure };
  }
  if (/^tg: /.test(last)) {
    const failure = last.slice(4).trim();
    if (/2fa password/i.test(failure) && /invalid password|PASSWORD_HASH_INVALID/i.test(failure)) {
      return { phase: "input-required", step: stepForPrompt("2FA password", true, false) };
    }
    return { phase: "failed", failure };
  }
  return null;
}

// tg writes prompts to stderr (`fmt.Fprint`) and reads stdin (`ReadString('\n')`):
// - With an open stdin pipe (Domios 1.24 / Reaper), tg blocks right after writing the
//   complete prompt token (`2FA password: `, `Code (sent via Telegram): `, `Phone (...): `),
//   which may sit on a complete line or as the exact prompt at the end of stderr.
// - With closed stdin (older hosts), tg immediately gets EOF and exits, ending the log with
//   `<Label>: tg: <error>EOF` on one line.
export function classifyLoginOutput(
  output: string,
  opts?: { liveStdin?: boolean; exited?: boolean },
): LoginOutcome {
  const raw = String(output || "");
  const liveStdin = opts?.liveStdin === true;
  const exited = opts?.exited === true;

  const doneLines = completeLines(raw).map((line) => stripAnsi(line).trim()).filter(Boolean);
  const lastNewline = raw.lastIndexOf("\n");
  const trailing = stripAnsi(lastNewline >= 0 ? raw.slice(lastNewline + 1) : raw).trim();

  if (trailing) {
    if (liveStdin && !exited) {
      const live = matchLivePrompt(trailing, doneLines[doneLines.length - 1] || "");
      if (live) return { phase: "input-required", step: live };
      return { phase: "running" };
    }
    if (exited || doneLines.length === 0) {
      return classifyFinalLine(trailing) || { phase: "running" };
    }
    return { phase: "running" };
  }

  const last = doneLines[doneLines.length - 1] || "";
  const final = classifyFinalLine(last);
  if (final) return final;

  if (liveStdin && !exited && last) {
    const prev = doneLines.length > 1 ? doneLines[doneLines.length - 2] : "";
    const live = matchLivePrompt(last, prev);
    if (live) return { phase: "input-required", step: live };
  }

  return { phase: "running" };
}

export function loginStateForStep(step: LoginStep): string {
  return step.kind === "password" ? "password-required" : "input-required";
}

export function nextLoginAction(current: {
  state?: string;
  done?: boolean;
  qr?: boolean;
  step?: LoginStep | null;
  credentialsRejected?: boolean;
}): NextLoginAction {
  if (current.state === "logged-in") return "done";
  if (current.step) {
    if (!current.step.submittable) return "unsupported-step";
    if (current.step.kind === "password") return "ask-password";
    if (current.step.kind === "code") return "ask-code";
    if (current.step.kind === "phone") return "ask-phone";
    return "unsupported-step";
  }
  if (current.credentialsRejected) return "fix-credentials";
  if (current.state === "login-in-progress") return current.qr ? "show-qr" : "wait";
  return "start-login";
}

export function maskPhone(phone: unknown): string | null {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length <= 5) return `+${"•".repeat(digits.length)}`;
  return `+${digits.slice(0, 3)}${"•".repeat(digits.length - 5)}${digits.slice(-2)}`;
}
