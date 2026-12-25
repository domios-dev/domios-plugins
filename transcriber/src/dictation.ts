import type { DictationLaunch, HostIoSteps } from "@codeterm/plugin-sdk";
import { configuredDictionaryRules } from "./dictionary";
import { dictionaryPath, hasRuntime, installedModelPath, runtimePython, selectedModel, WORKER } from "./models";

export function* dictationLaunch(): HostIoSteps<DictationLaunch> {
  const model = yield* selectedModel();
  const mPath = yield* installedModelPath(model);
  if (!(yield* hasRuntime()) || !mPath) {
    return { state: "setup", reason: model.label + " and its local CPU runtime need to be installed." };
  }
  const args = ["stream", mPath];
  const rules = configuredDictionaryRules();
  if (rules.length) {
    const path = dictionaryPath();
    const ok = yield* host.io.fs.writeFileAtomic(path, JSON.stringify(rules));
    if (ok !== false) args.push(path);
  }
  return { state: "ready", bin: runtimePython(), script: WORKER, args };
}
