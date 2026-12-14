import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseLocalState } from "./kit-local-storage.mjs";

const timestamp = (value) =>
  typeof value === "string" ? Date.parse(value) : NaN;
// Compare pending records independently of display order, without exposing their titles.
const canonical = (value) => JSON.stringify(value, Object.keys(value).sort());
const pendingSignature = (rows) => rows.map(canonical).sort().join("\n");

export function sleepEvidence(events, baseline) {
  const opened = new Map(),
    pairs = [];
  const after = timestamp(baseline.RecordedAt);
  for (const event of [...events].sort(
    (a, b) => timestamp(a.at) - timestamp(b.at),
  )) {
    if (!(timestamp(event.at) > after)) continue;
    const kernel = event.provider === "Microsoft-Windows-Kernel-Power";
    const entering = kernel && [42, 506].includes(event.id);
    const modern = kernel && [506, 507].includes(event.id);
    const exiting =
      (kernel && event.id === 507) ||
      (event.provider === "Microsoft-Windows-Power-Troubleshooter" &&
        event.id === 1);
    if (!entering && !exiting) continue;
    const mode = modern ? "modern-standby" : "traditional-sleep";
    if (entering) opened.set(mode, event.at);
    else if (opened.has(mode)) {
      if (timestamp(event.at) > timestamp(opened.get(mode)))
        pairs.push({ sleepAt: opened.get(mode), wakeAt: event.at, mode });
      opened.delete(mode);
    }
  }
  const scheduled = timestamp(baseline.NextRunTime);
  return (
    pairs
      .filter(
        (p) =>
          timestamp(p.sleepAt) <= scheduled && scheduled <= timestamp(p.wakeAt),
      )
      .at(-1) ||
    pairs.at(-1) ||
    {}
  );
}

export function checkResume(baseline, state, job, evidence, now = Date.now()) {
  if (
    !Array.isArray(baseline?.Keys) ||
    baseline.Keys.some((k) => typeof k !== "string") ||
    new Set(baseline.Keys).size !== baseline.Keys.length ||
    !Array.isArray(baseline.Pending) ||
    !Number.isFinite(timestamp(baseline.RecordedAt))
  )
    throw Error("Invalid baseline");
  // Reuse the storage contract before trusting counts or IDs.
  parseLocalState(JSON.stringify(state));
  const currentKeys = Object.keys(state.items);
  const current = new Set(currentKeys);
  const original = new Set(baseline.Keys);
  const missing = baseline.Keys.filter((k) => !current.has(k)).length;
  const added = currentKeys.filter((k) => !original.has(k)).length;
  const pending = state.supplemental?.review;
  const pendingUnchanged =
    Array.isArray(pending) &&
    pendingSignature(pending) === pendingSignature(baseline.Pending);
  const sleep = timestamp(evidence?.sleepAt),
    wake = timestamp(evidence?.wakeAt);
  const slept =
    sleep > timestamp(baseline.RecordedAt) && wake > sleep && wake <= now;
  const scheduled = timestamp(baseline.NextRunTime);
  const missedScheduledTime = slept && scheduled >= sleep && scheduled <= wake;
  const success = timestamp(state.lastSuccess),
    completed = timestamp(job?.at);
  const refreshed =
    slept &&
    success > wake &&
    success <= now &&
    job?.ok === true &&
    completed >= success &&
    completed <= now &&
    !state.error;
  const duringStandby =
    slept &&
    missedScheduledTime &&
    evidence.mode === "modern-standby" &&
    success >= scheduled &&
    success < wake &&
    completed >= success &&
    completed <= wake &&
    job?.ok === true &&
    !state.error;
  const reasons = [];
  if (!slept) reasons.push("sleep-evidence-missing");
  if (slept && !missedScheduledTime) reasons.push("scheduled-time-not-covered");
  if (!refreshed && !duringStandby)
    reasons.push("post-resume-success-not-confirmed");
  if (missing) reasons.push("previous-items-missing");
  if (!pendingUnchanged) reasons.push("pending-items-changed");
  return {
    status: reasons.length ? "unconfirmed" : "verified",
    reasons,
    beforeCount: original.size,
    currentCount: current.size,
    missingCount: missing,
    addedCount: added,
    pendingCount: Array.isArray(pending) ? pending.length : null,
    pendingUnchanged,
    sleepObserved: slept,
    missedScheduledTime,
    postResumeSuccess: refreshed,
    acquisitionTiming: refreshed
      ? "after-resume"
      : duringStandby
        ? "during-standby"
        : "not-confirmed",
    lastSuccess: state.lastSuccess || null,
    scope:
      "Local data and sleep timing only; scheduler trigger cause requires separate event inspection.",
  };
}

async function main() {
  const name = process.argv[2];
  if (!/^sleep-baseline-\d{8}-\d{6}\.json$/.test(name || ""))
    throw Error("baseline filename");
  const root = join(process.env.LOCALAPPDATA, "personal-dashboard-kit");
  const json = async (name) =>
    JSON.parse(
      (await readFile(join(root, name), "utf8")).replace(/^\uFEFF/, ""),
    );
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 16384) throw Error("evidence size"); // At most 64 event headers, no event contents.
  }
  const baseline = await json(name);
  const evidence = JSON.parse(input.replace(/^\uFEFF/, ""));
  const result = checkResume(
    baseline,
    await json("direct-poll-state.json"),
    await json("direct-job-result.json"),
    sleepEvidence(evidence.events || [], baseline),
  );
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "verified") process.exitCode = 2;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    console.error("KIT resume check unavailable; existing data unchanged.");
    process.exitCode = 1;
  });
