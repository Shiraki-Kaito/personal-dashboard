import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { kitDate } from "../src/kit-schema.js";

// Hourly polling: three missed intervals require attention, not a claim of data loss.
export const staleAfterMs = 3 * 60 * 60 * 1000;
export function localStatus(state, job, markers = {}, now = Date.now()) {
  const success = Date.parse(state?.lastSuccess);
  const attempt = Date.parse(job?.at);
  const latestFailure =
    job?.ok === false &&
    Number.isFinite(attempt) &&
    (!Number.isFinite(success) || attempt >= success);
  const notices = [];
  if (state?.supplemental && !state.supplemental.complete)
    notices.push(
      "自己点検に未確認の項目があります。確認できたIDだけを保存し、残りは保留しています。",
    );
  const invalidState =
    state &&
    (state.version !== 1 ||
      !state.items ||
      typeof state.items !== "object" ||
      Array.isArray(state.items));
  const invalidJob =
    job && (typeof job.ok !== "boolean" || !Number.isFinite(attempt));
  if (markers.invalid || invalidState || invalidJob)
    notices.push("記録を読み取れません。上書きせず確認してください。");
  if (markers.authBlocked)
    notices.push(
      "認証結果が未確認です。本人のログイン確認が必要です。自動再送は停止しています。",
    );
  if (markers.pollLock || markers.loginLock)
    notices.push(
      "処理中または前回のロックが残っています。実行状況を確認し、ロックだけを削除しないでください。",
    );
  if (latestFailure)
    notices.push(
      job.stage === "network"
        ? "大学ポータルへの通信に失敗しました。現在の回線で直接接続できるか確認してください。VPNが必要とは断定していません。"
        : job.stage === "login"
          ? "直近のログイン処理が失敗しました。通信と本人認証を確認してください。"
          : "直近の取得ジョブが失敗しました。保存済み課題は保持しています。",
    );
  if (state?.error)
    notices.push(
      state.error === "restored-needs-refresh"
        ? "バックアップを復元しました。最新の提出状況・締切を再取得するまで、保存時点の情報を表示しています。"
        : "直近の課題取得は不完全です。前回の成功データを表示しています。",
    );
  const stale =
    !Number.isFinite(success) || now - success > staleAfterMs || success > now;
  if (stale)
    notices.push(
      "最終成功から3時間以上経過、または成功日時を確認できません。PCの起動・ログオン・回線・タスク実行を確認してください。",
    );
  // 最終取得に含まれない履歴は削除・提出扱いにしない。
  const rows = Object.values(state?.items || {});
  const retained = rows.filter(item => item?.lastSeen && item.lastSeen !== state.lastSuccess);
  const from = state?.coverage?.requested?.from;
  return {
    lastReceived: state?.history?.findLast(entry => entry.ok)?.count ?? null,
    retainedOnly: retained.length,
    beforeRange: retained.filter(item => kitDate(from) && kitDate(item.row?.deadline?.slice(0,10)) && item.row.deadline.slice(0,10) < from).length,
    requestedRange:
      kitDate(state?.coverage?.requested?.from) &&
      kitDate(state?.coverage?.requested?.to)
        ? state.coverage.requested
        : null,
    unresolvedRanges: Array.isArray(state?.coverage?.unresolved)
      ? state.coverage.unresolved.length
      : null,
    scopeNote:
      "ポータルの既定種別・指定期間内のみ。全学期・全種別の取得ではありません。",
    status: notices.length ? "attention" : "ok",
    count: Object.keys(state?.items || {}).length,
    lastSuccess: Number.isFinite(success)
      ? new Date(success).toISOString()
      : null,
    lastJobAttempt: Number.isFinite(attempt)
      ? new Date(attempt).toISOString()
      : null,
    stale,
    notices,
  };
}
async function main() {
  const root = join(process.env.LOCALAPPDATA, "personal-dashboard-kit");
  let invalid = false;
  const read = async (name) => {
    try {
      return JSON.parse(
        (await readFile(join(root, name), "utf8")).replace(/^\uFEFF/, ""),
      );
    } catch (e) {
      if (e.code !== "ENOENT") invalid = true;
      return null;
    }
  };
  const state = await read("direct-poll-state.json"),
    job = await read("direct-job-result.json");
  const exists = async (name) => {
    try {
      await readFile(join(root, name));
      return true;
    } catch (e) {
      if (e.code !== "ENOENT") invalid = true;
      return false;
    }
  };
  const authBlocked = await exists("session/login-blocked"),
    pollLock = await exists("direct-poll.lock"),
    loginLock = await exists("session/auto-login.lock");
  console.log(
    JSON.stringify(
      localStatus(state, job, { invalid, authBlocked, pollLock, loginLock }),
      null,
      2,
    ),
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    console.error("KIT状態確認を完了できません。秘密値は表示しません。");
    process.exitCode = 1;
  });
