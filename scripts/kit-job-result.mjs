import { readFile, writeFile, rename, open, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseLocalState } from "./kit-local-storage.mjs";
import { renderLocalReport } from "./kit-local-maintenance.mjs";
export const jobHistoryLimit = 168;
const stages = ["complete", "lock", "runtime", "network", "login", "poll"];
export function appendJobResult(previous, ok, stage, at) {
  if (
    typeof ok !== "boolean" ||
    !stages.includes(stage) ||
    !Number.isFinite(Date.parse(at))
  )
    throw Error("Invalid result");
  const history = Array.isArray(previous?.history)
    ? previous.history
    : previous
      ? [previous]
      : [];
  const clean = history
    .filter(
      (r) =>
        typeof r.ok === "boolean" &&
        stages.includes(r.stage || "complete") &&
        Number.isFinite(Date.parse(r.at)),
    )
    .map((r) => ({ at: r.at, ok: r.ok, stage: r.stage || "complete" }));
  const entry = { at, ok, stage };
  return { ...entry, history: [...clean, entry].slice(-jobHistoryLimit) };
}
export async function recordJobResult(
  root,
  ok,
  stage,
  at = new Date().toISOString(),
) {
  const file = join(root, "direct-job-result.json");
  let previous = null;
  try {
    previous = JSON.parse(
      (await readFile(file, "utf8")).replace(/^\uFEFF/, ""),
    );
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const result = appendJobResult(previous, ok, stage, at);
  await writeFile(file + ".tmp", JSON.stringify(result), { mode: 0o600 });
  await rename(file + ".tmp", file);
  let lock;
  try {
    lock = await open(join(root, "direct-poll.lock"), "wx", 0o600);
    const state = parseLocalState(
      await readFile(join(root, "direct-poll-state.json"), "utf8"),
    );
    await writeFile(
      join(root, "direct-report.html.tmp"),
      renderLocalReport(state, result),
      { mode: 0o600 },
    );
    await rename(
      join(root, "direct-report.html.tmp"),
      join(root, "direct-report.html"),
    );
    return { recorded: true, reportUpdated: true };
  } catch {
    return { recorded: true, reportUpdated: false };
  } finally {
    if (lock) {
      await lock.close();
      await unlink(join(root, "direct-poll.lock"));
    }
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [status, stage] = process.argv.slice(2);
  if (!["success", "failure"].includes(status)) {
    process.exitCode = 1;
  } else
    recordJobResult(
      join(process.env.LOCALAPPDATA, "personal-dashboard-kit"),
      status === "success",
      stage,
    )
      .then((r) => {
        if (!r.reportUpdated) {
          console.error(
            "KIT result saved; local report refresh requires attention.",
          );
          process.exitCode = 1;
        }
      })
      .catch(() => {
        console.error("KIT result recording failed; existing files preserved.");
        process.exitCode = 1;
      });
}
