import type { HostIoSteps } from "@codeterm/plugin-sdk";

const HUGGINGFACE_BASE = "https://huggingface.co/";
export const WORKER = "runtime/parakeet.py";
export const RUNTIME = "runtime-py312-sherpa-2.0.2";
export const INSTALL_TIMEOUT_MS = 900_000;
export const TEST_TIMEOUT_MS = 20_000;
export const RUNTIME_DISK_ESTIMATE = "~1.5 GB";
export const RUNTIME_PYTHON_REQUIREMENT = "64-bit Python 3.12";

export const REQUIRED_MODEL_FILES = [
  "encoder.int8.onnx",
  "decoder.int8.onnx",
  "joiner.int8.onnx",
  "tokens.txt",
] as const;

export interface ModelFileSpec {
  readonly remote: string;
  readonly local: string;
  readonly bytes: number;
  readonly sha256: string;
}

export const root = () => host.dataDir() + "/transcriber/live-dictation";
export const selectionPath = () => root() + "/selected";
export const dictionaryPath = () => root() + "/dictionary.json";
export const python = () => host.path.isWindows ? "python.exe" : "python3.12";
export const runtimePython = () => root() + "/" + RUNTIME + (host.path.isWindows ? "/Scripts/python.exe" : "/bin/python3.12");

export const MODELS = [
  {
    id: "parakeet-tdt-0.6b-v3-int8",
    label: "Parakeet TDT 0.6B v3",
    languages: "25 European languages, including Russian and English",
    size: "671 MB",
    bytes: 670761392,
    repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
    revision: "ed5d745623472f97cfc2e6c2916ee248798fc5a8",
    sha256: "a42a35d6e5fb2cc498f1721053dcabfd8b5eea2da7a233fcf39379fe7e1bd8ff",
    legacySha256: "1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9",
    sample: "en.wav",
    files: [
      {
        remote: "encoder.int8.onnx",
        local: "encoder.int8.onnx",
        bytes: 652282294,
        sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479",
      },
      {
        remote: "decoder.int8.onnx",
        local: "decoder.int8.onnx",
        bytes: 11845274,
        sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
      },
      {
        remote: "joiner.int8.onnx",
        local: "joiner.int8.onnx",
        bytes: 6355277,
        sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
      },
      {
        remote: "tokens.txt",
        local: "tokens.txt",
        bytes: 93939,
        sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
      },
      {
        remote: "test_wavs/en.wav",
        local: "en.wav",
        bytes: 184608,
        sha256: "148b936b43ce7c546a866e64da059f0458aee2d65e617f16e9d94f06e8d99ed6",
      },
    ] as readonly ModelFileSpec[],
  },
  {
    id: "parakeet-tdt-0.6b-v2-int8",
    label: "Parakeet TDT 0.6B v2",
    languages: "English",
    size: "662 MB",
    bytes: 661526490,
    repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
    revision: "84b478d541cdbf0c296a7ab5f1e20a6f8f998114",
    sha256: "e092279f04ad46a9ed5a1dd1bb3b74b1b695425946ec349a12ffd838870451c4",
    legacySha256: "6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714",
    sample: "0.wav",
    files: [
      {
        remote: "encoder.int8.onnx",
        local: "encoder.int8.onnx",
        bytes: 652282309,
        sha256: "92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b",
      },
      {
        remote: "decoder.int8.onnx",
        local: "decoder.int8.onnx",
        bytes: 7257753,
        sha256: "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41",
      },
      {
        remote: "joiner.int8.onnx",
        local: "joiner.int8.onnx",
        bytes: 1739080,
        sha256: "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428",
      },
      {
        remote: "tokens.txt",
        local: "tokens.txt",
        bytes: 9384,
        sha256: "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d",
      },
      {
        remote: "test_wavs/0.wav",
        local: "0.wav",
        bytes: 237964,
        sha256: "5fceacff0315d49cb59fcc505bcecf1ed5f2f35c2897b1e65a59f30e5d922150",
      },
    ] as readonly ModelFileSpec[],
  },
] as const;

export type Model = typeof MODELS[number];
export const DEFAULT_MODEL: Model = MODELS[0];
export const DEFAULT_MODEL_ID: Model["id"] = MODELS[0].id;

export function findModel(id: string): Model | undefined {
  return MODELS.find((model) => model.id === id);
}

export const modelSourceBaseUrl = (model: Model) =>
  HUGGINGFACE_BASE + model.repo + "/resolve/" + model.revision;
export const modelPath = (model: Model) => root() + "/" + model.id + "-" + model.sha256.slice(0, 12);
export const legacyModelPath = (model: Model) => root() + "/" + model.id + "-" + model.legacySha256.slice(0, 12);

export function* hasExplicitSelection(): HostIoSteps<boolean> {
  const selected = (yield* host.io.fs.readFile(selectionPath()))?.trim();
  return Boolean(selected && findModel(selected));
}

export function* selectedModel(): HostIoSteps<Model> {
  const selected = (yield* host.io.fs.readFile(selectionPath()))?.trim();
  return (selected ? findModel(selected) : undefined) ?? DEFAULT_MODEL;
}

export function* hasRuntime(): HostIoSteps<boolean> {
  return yield* host.io.fs.fileExists(runtimePython());
}

function* isVerifiedModelDir(path: string, expectedSha256: string): HostIoSteps<boolean> {
  if ((yield* host.io.fs.readFile(path + "/.verified"))?.trim() !== expectedSha256) return false;
  for (const file of REQUIRED_MODEL_FILES) {
    if (!(yield* host.io.fs.fileExists(path + "/" + file))) return false;
  }
  return true;
}

export function* installedModelPath(model: Model): HostIoSteps<string | null> {
  const current = modelPath(model);
  if (yield* isVerifiedModelDir(current, model.sha256)) return current;
  const legacy = legacyModelPath(model);
  if (yield* isVerifiedModelDir(legacy, model.legacySha256)) return legacy;
  return null;
}

export function* hasModel(model: Model): HostIoSteps<boolean> {
  return (yield* installedModelPath(model)) !== null;
}
