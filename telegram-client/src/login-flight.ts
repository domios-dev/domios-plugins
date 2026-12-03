export type LoginMethod = "code" | "qr";

export type PersistedLoginJob = {
  schema: 1;
  accountLabel: string;
  jobId: string;
  logFile: string;
  method: LoginMethod;
  interactiveStdin: boolean;
  startedAt: number;
  answeredLogLength?: number;
  answeredStepKind?: string;
};

export type SingleFlightDecision =
  | { action: "start-fresh" }
  | {
      action: "cancel-then-start";
      cancelJobId: string;
      cancelLogFile: string | null;
      reason: "replace-active" | "replace-persisted";
    }
  | { action: "busy"; message: string };

export function decideLoginFlight(input: {
  lockAcquired: boolean;
  accountLabel: string;
  inMemoryJob: { jobId: string; logFile: string | null } | null;
  persistedJob: PersistedLoginJob | null;
}): SingleFlightDecision {
  if (!input.lockAcquired) {
    return {
      action: "busy",
      message: `busy: another login operation is already updating account ${input.accountLabel}; retry in a moment.`,
    };
  }
  if (input.inMemoryJob) {
    return {
      action: "cancel-then-start",
      cancelJobId: input.inMemoryJob.jobId,
      cancelLogFile: input.inMemoryJob.logFile,
      reason: "replace-active",
    };
  }
  if (input.persistedJob && input.persistedJob.accountLabel === input.accountLabel && input.persistedJob.jobId) {
    return {
      action: "cancel-then-start",
      cancelJobId: input.persistedJob.jobId,
      cancelLogFile: input.persistedJob.logFile || null,
      reason: "replace-persisted",
    };
  }
  return { action: "start-fresh" };
}

export type ReloadAdoptionDecision =
  | { action: "adopt"; job: PersistedLoginJob }
  | { action: "finalize-logged-in"; job: PersistedLoginJob }
  | { action: "surface-pending-step"; job: PersistedLoginJob }
  | { action: "cleanup-stale"; job: PersistedLoginJob };

export function decideReloadAdoption(input: {
  persistedJob: PersistedLoginJob;
  hostRunning: boolean;
  hasIdentityInLog: boolean;
  hasPersistedEofStep: boolean;
}): ReloadAdoptionDecision {
  if (input.hostRunning) {
    return { action: "adopt", job: input.persistedJob };
  }
  if (input.hasIdentityInLog) {
    return { action: "finalize-logged-in", job: input.persistedJob };
  }
  if (input.hasPersistedEofStep) {
    return { action: "surface-pending-step", job: input.persistedJob };
  }
  return { action: "cleanup-stale", job: input.persistedJob };
}

export function isExecWriteUnsupportedError(error: unknown): boolean {
  const text = String(error && typeof error === "object" && "message" in error ? (error as { message?: unknown }).message : error || "");
  return /unknown variant.*execWrite|unknown op.*execWrite|no host operation.*execWrite|execWrite.*not (?:supported|implemented)|unsupported.*execWrite/i.test(text);
}

export function isJobUnavailableError(error: unknown): boolean {
  const text = String(error && typeof error === "object" && "message" in error ? (error as { message?: unknown }).message : error || "");
  return /unavailable|not found|missing job|unknown job|no such job|belongs to another invocation|foreign|already closed|no longer running/i.test(text);
}

export function isPollStillRunning(polled: { done?: boolean; error?: string } | null | undefined): boolean {
  return !!(polled && polled.done === false && !polled.error);
}

export function isMissingConfigError(error: unknown): boolean {
  const text = String(error && typeof error === "object" && "message" in error ? (error as { message?: unknown }).message : error || "");
  return /no config at .*tg init|run [`'"]?tg init[`'"]? first/i.test(text);
}

export type ConfigInitDecision =
  | { action: "ready" }
  | { action: "probe" }
  | { action: "init" }
  | { action: "error"; error: string };

export function decideConfigInit(input: {
  configFileExists: boolean;
  accountsProbed?: boolean;
  accountsProbeError?: string | null;
}): ConfigInitDecision {
  if (input.configFileExists) return { action: "ready" };
  if (!input.accountsProbed) return { action: "probe" };
  if (!input.accountsProbeError) return { action: "ready" };
  if (isMissingConfigError(input.accountsProbeError)) return { action: "init" };
  return { action: "error", error: input.accountsProbeError };
}

export function chooseLoginMethod(input: {
  requested: "auto" | LoginMethod;
  execWriteSupported: boolean;
}): { ok: true; method: LoginMethod } | { ok: false; error: string } {
  if (input.requested === "qr") return { ok: true, method: "qr" };
  if (input.requested === "code") {
    if (!input.execWriteSupported) {
      return {
        ok: false,
        error: "Phone-code login requires Domios 1.24 (interactive stdin via execWrite), which this host does not support. Use QR login (`login --qr`); if the account has two-step verification, store `login_password` before starting `login` so one scan is enough.",
      };
    }
    return { ok: true, method: "code" };
  }
  return { ok: true, method: input.execWriteSupported ? "code" : "qr" };
}

export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = String(text || "");
  for (const raw of secrets) {
    if (!raw) continue;
    out = out.split(raw).join("[redacted]");
    const trimmed = raw.trim();
    if (trimmed && trimmed !== raw) out = out.split(trimmed).join("[redacted]");
  }
  return out;
}

export function parsePersistedLoginJob(raw: unknown): PersistedLoginJob | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== 1) return null;
  if (typeof obj.accountLabel !== "string" || !obj.accountLabel) return null;
  if (typeof obj.jobId !== "string" || !obj.jobId) return null;
  if (typeof obj.logFile !== "string" || !obj.logFile) return null;
  const method: LoginMethod = obj.method === "code" ? "code" : "qr";
  const interactiveStdin = obj.interactiveStdin === true;
  const startedAt = Number(obj.startedAt);
  const job: PersistedLoginJob = {
    schema: 1,
    accountLabel: obj.accountLabel,
    jobId: obj.jobId,
    logFile: obj.logFile,
    method,
    interactiveStdin,
    startedAt: Number.isFinite(startedAt) ? startedAt : 0,
  };
  if (typeof obj.answeredLogLength === "number" && Number.isFinite(obj.answeredLogLength) && obj.answeredLogLength >= 0) {
    job.answeredLogLength = obj.answeredLogLength;
  }
  if (typeof obj.answeredStepKind === "string" && obj.answeredStepKind) {
    job.answeredStepKind = obj.answeredStepKind;
  }
  return job;
}
