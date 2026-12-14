import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseLocalState } from "./kit-local-storage.mjs";
import { localStatus } from "./kit-local-status.mjs";
import { kitDeadlineNeedsReview } from "../src/kit-sources.js";

// ローカルの登録候補確認のみ。送信・登録台帳への書込みは行わない。
export function registrationPreview(state, job, now = Date.now()) {
  parseLocalState(JSON.stringify(state));
  if (!Number.isFinite(now)) throw Error("Invalid preview time");
  const status = localStatus(state, job, {}, now);
  const jobAt = Date.parse(job?.at);
  const blockedReasons = [];
  if (status.stale)
    blockedReasons.push("取得情報が古い、または成功日時が不正です");
  if (state.error)
    blockedReasons.push("取得失敗・不完全取得・復元後の再取得待ちです");
  // 前回ジョブの成功を、まだ完了していない今回の取得の証拠にしない。
  if (
    job?.ok !== true ||
    job?.stage !== "complete" ||
    !Number.isFinite(jobAt) ||
    jobAt < Date.parse(state.lastSuccess) ||
    jobAt > now
  )
    blockedReasons.push("今回の取得に対応するジョブの正常終了を確認できません");
  if (state.supplemental?.error !== null)
    blockedReasons.push("自己点検の取得完了を確認できません");
  if (
    !Array.isArray(state.coverage?.unresolved) ||
    state.coverage.unresolved.length > 0
  )
    blockedReasons.push("取得範囲に未確認の部分があります");
  const blocked = blockedReasons.length > 0;
  const rows = Object.entries(state.items).map(([id, entry]) => {
    const row = entry.row;
    const reason = blocked
      ? "collection-unverified"
      : entry.lastSeen !== state.lastSuccess
        ? "outside-latest-scope"
        : row.submitted
          ? "submitted"
          : kitDeadlineNeedsReview(row.title)
            ? "deadline-in-title"
            : Date.parse(row.deadline) < now
              ? "deadline-passed"
              : "candidate";
    return { id, reason };
  });
  rows.sort(
    (a, b) =>
      Date.parse(state.items[a.id].row.deadline) -
        Date.parse(state.items[b.id].row.deadline) || a.id.localeCompare(b.id),
  );
  const counts = {};
  for (const row of rows) counts[row.reason] = (counts[row.reason] || 0) + 1;
  return {
    localOnly: true,
    registrationEnabled: false,
    blockedReasons,
    pendingIdentityCount: state.supplemental?.review?.length ?? 0,
    counts,
    rows,
  };
}

async function main() {
  const root = join(process.env.LOCALAPPDATA, "personal-dashboard-kit");
  const state = parseLocalState(
    await readFile(join(root, "direct-poll-state.json"), "utf8"),
  );
  const job = JSON.parse(
    (await readFile(join(root, "direct-job-result.json"), "utf8")).replace(
      /^\uFEFF/,
      "",
    ),
  );
  const { rows, ...summary } = registrationPreview(state, job);
  console.log(JSON.stringify({ ...summary, count: rows.length }));
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    console.error(
      "KIT登録候補のローカル検査を停止しました。台帳は変更していません。",
    );
    process.exitCode = 1;
  });
