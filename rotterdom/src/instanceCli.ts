import { stateDir } from "../../shared/src/host-paths";

export function instanceBinDir(): string | null {
  try {
    const dir = stateDir(host.dataDir(), "bin");
    if (!dir) return null;
    return dir;
  } catch {
    return null;
  }
}
