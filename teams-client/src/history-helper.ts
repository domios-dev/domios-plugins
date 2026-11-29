import type { HostIoSteps } from "@codeterm/plugin-sdk";
import historySource from "./history-page.go.txt";
import { EXO_MODULE, EXO_MODULE_SUM, EXO_VERSION } from "./constants";
import { sha256Hex } from "./message-utils";
import { classifyAuthFailure, microsoftMessage, parseJson } from "./parse";
import { readOutput } from "./read-output";
import type { ChatPage } from "./chat-history";

const MOD = `module ${EXO_MODULE}/domios-history\n\ngo 1.25.0\n\nrequire ${EXO_MODULE} ${EXO_VERSION}\n`;
const SUM = `${EXO_MODULE} ${EXO_VERSION} ${EXO_MODULE_SUM}\n${EXO_MODULE} ${EXO_VERSION}/go.mod h1:NSoFSTw325Pl6tJjjAgQ6zsMq4iUPZEsI1RMUMoqCCs=\n`;
const REVISION = sha256Hex(MOD + SUM + historySource).slice(0, 16);

type Result = { ok: true; stdout: string; stderr: string } | { ok: false; error: string; stdout: string; stderr: string };
type Run = (bin: string, args: string[], env: Record<string, string>, timeout: number) => HostIoSteps<Result>;
type HelperOptions = {
  runtime: string; root: string; goBinary: string; goEnv: Record<string, string>; exoEnv: Record<string, string>;
  powershell: string | null;
};

function* buildHelper(dir: string, bin: string, options: HelperOptions, run: Run): HostIoSteps<string | undefined> {
  let error: string | undefined;
  try {
    if (!(yield* host.io.fs.fileExists(bin))) {
      if (!(yield* host.io.fs.makeDirs(dir)) ||
          !(yield* host.io.fs.writeFileAtomic(`${dir}/go.mod`, MOD)) ||
          !(yield* host.io.fs.writeFileAtomic(`${dir}/go.sum`, SUM)) ||
          !(yield* host.io.fs.writeFileAtomic(`${dir}/main.go`, historySource))) {
        throw new Error("Could not stage the bounded history helper.");
      }
      const native = host.path.toNative;
      const built = yield* run(native(options.goBinary),
        ["-C", native(dir), "build", "-mod=readonly", "-o", native(bin), "."],
        { ...options.goEnv, GOWORK: "off", GOPROXY: "off" }, 90_000);
      if (!built.ok || !(yield* host.io.fs.fileExists(bin))) {
        error = `history-helper-unavailable: Could not build with the installed Go toolchain and verified exo-teams cache.${built.ok ? "" : ` ${microsoftMessage(built.error)}`}`;
      }
    }
  } catch {
    error = "history-helper-unavailable: Could not prepare the bounded Teams history helper in private plugin storage.";
  }
  return error;
}

export function* readChatPage(options: HelperOptions, run: Run, chat: string, next: string, timeout: number): HostIoSteps<ChatPage | { error: string }> {
  const dir = `${options.runtime}/history-${REVISION}`;
  const bin = `${dir}/teams-history${options.powershell ? ".exe" : ""}`;
  if (!(yield* host.io.fs.fileExists(bin))) {
    const lock = yield* host.io.fs.lockFile(`${options.runtime}/history-build`);
    if (!lock) return { error: "busy: Another invocation is preparing the bounded Teams history helper." };
    const error = yield* buildHelper(dir, bin, options, run);
    yield* host.io.fs.unlockFile(lock);
    if (error) return { error };
  }
  const result = yield* readOutput(host.path.toNative(bin), [chat],
    { ...options.exoEnv, CT_TEAMS_CONTINUATION: next }, options.root, options.powershell, timeout, run);
  if (!result.ok) {
    const text = `${result.error}\n${result.stderr}`;
    const auth = classifyAuthFailure(text);
    return { error: auth
      ? `${auth.state === "logged-out" ? "not-logged-in" : "reauth-needed"}: ${auth.message}`
      : `upstream-rejected: Could not read the Teams chat page. ${microsoftMessage(text)}` };
  }
  const page = parseJson<ChatPage>(result.stdout);
  if (!page || (page.messages !== null && !Array.isArray(page.messages)) || typeof page.next !== "string" || page.next.length > 8192) {
    return { error: "upstream-rejected: The Teams history helper returned an unreadable page." };
  }
  return { messages: page.messages ?? [], next: page.next };
}
