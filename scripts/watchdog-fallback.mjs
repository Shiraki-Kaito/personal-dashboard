import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const workflow = "447882425";
const repo = "Shiraki-Kaito/personal-dashboard-monitor";
const graceMs = 90 * 60_000; // 毎時の予定に30分の遅延を許容
export function fallbackNeeded(runs, now) {
  if (!Array.isArray(runs) || !runs.length) throw Error("No history");
  return runs.every(run => {
    const age = now - Date.parse(run.createdAt);
    if (!Number.isFinite(age) || age < 0) throw Error("Invalid history");
    return run.status === "completed" && age >= graceMs;
  });
}

function gh(...args) {
  return execFileSync("C:/Program Files/GitHub CLI/gh.exe", args, {
    encoding:"utf8", timeout:30_000, windowsHide:true,
    stdio:["ignore","pipe","pipe"], env:{...process.env, GH_PROMPT_DISABLED:"1", GH_HOST:"github.com"}
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const runs = JSON.parse(gh("run","list","-R",repo,"--workflow",workflow,"--limit","5","--json","createdAt,status"));
    if (fallbackNeeded(runs,Date.now())) {
      gh("workflow","run",workflow,"-R",repo);
      console.log("Requested watchdog");
    } else console.log("Recent or active watchdog");
  } catch {
    console.error("Watchdog history or dispatch unavailable");
    process.exitCode = 1;
  }
}
