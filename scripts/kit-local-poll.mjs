import { readFile, writeFile, rename, open, unlink } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fetchAssignmentsWithIdentity } from "./kit-mcp-assignments.mjs";
import { mergeLocalPoll, auditSourceRows } from "./kit-local-state.mjs";
import { collectKitRange, defaultKitRange } from "./kit-range.mjs";
import { parseLocalState, saveLocalState } from "./kit-local-storage.mjs";
import { renderLocalReport } from "./kit-local-maintenance.mjs";
import { partitionSupplemental } from "./kit-supplemental.mjs";
import { enrichReportFormats } from "./kit-report-formats.mjs";
import { finishKitPoll } from "./kit-poll-result.mjs";

const root = join(process.env.LOCALAPPDATA, "personal-dashboard-kit");
process.env.KIT_PORTAL_MCP_HOME = join(root, "session");
let lock, session, previous;
const file = join(root, "direct-poll-state.json");
const save = async (data) => {
  await saveLocalState(file, data);
};
// Crash/timeout leaves the exclusive lock for review instead of spawning concurrent browsers.
const watchdog = setTimeout(() => process.exit(1), 420000);
try {
  lock = await open(join(root, "direct-poll.lock"), "wx", 0o600);
  try {
    previous = parseLocalState(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const { PortalSession, PORTAL_NAVI } = await import(
    pathToFileURL(
      join(dirname(resolve(process.env.KIT_BASE_MCP_ENTRY)), "browser.js"),
    )
  );
  session = new PortalSession();
  if (!(await session.isLoggedIn())) throw Error("login-required");
  const range = defaultKitRange();
  const audits = [];
  const data = await collectKitRange(range, (part) =>
    fetchAssignmentsWithIdentity(
      session,
      PORTAL_NAVI,
      part,
      (raw, links, result) => {
        audits.push(auditSourceRows(raw, links, result));
      },
    ),
  );
  let supplemental = {
    at: new Date().toISOString(),
    complete: false,
    count: 0,
    review: [],
    error: "not-collected",
  };
  if (data.complete) {
    try {
      let partition;
      const extra = await fetchAssignmentsWithIdentity(
        session,
        PORTAL_NAVI,
        { ...range, types: ["自己点検"] },
        (raw, links, result) => {
          partition = partitionSupplemental(raw, links, result);
        },
      );
      if (!extra.complete || extra.failedCourses !== 0) throw Error("partial");
      supplemental = {
        at: new Date().toISOString(),
        complete: partition.review.length === 0,
        count: extra.count,
        verified: partition.verified.length,
        review: partition.review,
        error: null,
      };
      data.assignments.push(...partition.verified);
      data.count = data.assignments.length;
    } catch {
      supplemental = {
        ...(previous?.supplemental || supplemental),
        at: new Date().toISOString(),
        complete: false,
        error: "fetch-or-verification-failed",
      };
    }
  }
  if (data.complete) {
    try { await enrichReportFormats(data.assignments, previous, range, session); }
    catch { console.error("KIT report format lookup unavailable"); }
  }
  const state = finishKitPoll(
    previous,
    data,
    supplemental,
    new Date().toISOString(),
  );
  await save(state);
  await writeFile(
    join(root, "direct-report.html"),
    renderLocalReport(state, null),
    { mode: 0o600 },
  );
  await writeFile(
    join(root, "direct-source-audit.json"),
    JSON.stringify({
      at: state.lastAttempt,
      ...data.coverage,
      audits,
      complete: !state.error,
    }),
    { mode: 0o600 },
  );
  console.log(
    JSON.stringify({
      status: state.error ? "incomplete" : "complete",
      coverage: data.coverage,
      ...state.history.at(-1),
    }),
  );
  if (state.error) process.exitCode = 1;
} catch {
  if (
    lock &&
    (previous ||
      !(await readFile(file, "utf8").then(
        () => true,
        () => false,
      )))
  ) {
    await save(mergeLocalPoll(previous, null, new Date().toISOString())).catch(
      () => {},
    );
  }
  console.error(
    "KIT local poll stopped; previous complete data retained. Check connection, login or local lock.",
  );
  process.exitCode = 1;
} finally {
  try {
    await session?.close();
  } finally {
    if (lock) {
      await lock.close();
      await unlink(join(root, "direct-poll.lock"));
    }
    clearTimeout(watchdog);
  }
}
