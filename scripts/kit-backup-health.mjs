import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseLocalState, maximumStateBytes } from "./kit-local-storage.mjs";
export async function backupHealth(root) {
  const results = [];
  for (const name of [
    "direct-poll-state.json",
    "direct-poll-state.json.previous",
    "direct-manual-backup.json",
  ]) {
    try {
      const info = await stat(join(root, name));
      if (info.size > maximumStateBytes) throw Error("capacity");
      const state = parseLocalState(await readFile(join(root, name), "utf8"));
      results.push({
        file: name,
        status: "valid",
        count: Object.keys(state.items).length,
        bytes: info.size,
        nearLimit: info.size > maximumStateBytes * 0.8,
        lastSuccess: state.lastSuccess || null,
        modifiedAt: info.mtime.toISOString(),
      });
    } catch (e) {
      results.push({
        file: name,
        status: e.code === "ENOENT" ? "missing" : "invalid",
      });
    }
  }
  return { localOnly: true, offDeviceProtection: false, files: results };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  backupHealth(join(process.env.LOCALAPPDATA, "personal-dashboard-kit"))
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch(() => {
      console.error("Backup inspection failed.");
      process.exitCode = 1;
    });
