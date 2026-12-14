import { renderRegistrationPreview } from "./kit-registration-view.mjs";
import { readFile, writeFile, rename, open, unlink } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { parseLocalState, maximumStateBytes } from "./kit-local-storage.mjs";
import { localStatus } from "./kit-local-status.mjs";
import { taskOverview } from "./kit-task-overview.mjs";

export function restorationPlan(current, backup) {
  const state = parseLocalState(backup);
  return {
    count: Object.keys(state.items).length,
    confirmation: createHash("sha256")
      .update(current)
      .update("\0")
      .update(backup)
      .digest("hex"),
  };
}
export async function restoreSnapshot(file, backup, confirmation) {
  const current = await readFile(file, "utf8");
  if (restorationPlan(current, backup).confirmation !== confirmation)
    throw Error("Reconfirm changed data");
  // Preserve the original, even if malformed. Restore does not delete current task data.
  await writeFile(file + ".before-restore-" + randomUUID(), current, {
    mode: 0o600,
    flag: "wx",
  });
  const state = parseLocalState(backup);
  state.error = "restored-needs-refresh";
  await writeFile(file + ".tmp", JSON.stringify(state), { mode: 0o600 });
  await rename(file + ".tmp", file);
  return Object.keys(state.items).length;
}

// The caller owns the collection lock. Report failure must not hide a completed restore.
export async function restoreWithReport(file, backup, confirmation) {
  const restored = await restoreSnapshot(file, backup, confirmation);
  const report = join(dirname(file), "direct-report.html");
  try {
    const state = parseLocalState(await readFile(file, "utf8"));
    await writeFile(report + ".tmp", renderLocalReport(state, null), {
      mode: 0o600,
    });
    await rename(report + ".tmp", report);
    return { restored, refreshRequired: true, reportUpdated: true };
  } catch {
    return { restored, refreshRequired: true, reportUpdated: false };
  }
}
const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export function renderLocalReport(state, job, now = Date.now()) {
  const status = localStatus(state, job, {}, now);
  const overview = taskOverview(state, now);
  const overviewLabels = {
    overdue: "期限超過・提出状況を確認",
    upcoming: "今から7日以内",
    later: "7日より先",
    unknown: "締切・提出状況を確認",
    unverified: "今回の取得範囲では未確認",
  };
  const overviewHtml = Object.entries(overview)
    .map(
      ([key, entries]) =>
        `<details${key === "upcoming" ? " open" : ""}><summary>${overviewLabels[key]}（${entries.length}件）</summary><ul>${entries.map(({ row }) => `<li><strong>${escape(row.title)}</strong> — ${escape(row.course)}<br>締切：${escape(row.deadline ? new Date(row.deadline).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) + " JST" : "未確認")} ／ ${escape(row.status)}</li>`).join("") || "<li>該当する課題はありません。</li>"}</ul></details>`,
    )
    .join("");
  const records = Object.entries(state.items);
  const stageLabels = {
    complete: "完了",
    network: "通信",
    login: "認証",
    poll: "課題取得",
    runtime: "実行環境",
    lock: "並行実行",
  };
  const jobHistory = (job?.history || [])
    .slice(-24)
    .reverse()
    .map(
      (entry) =>
        `<li>${escape(new Date(entry.at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }))} JST：${entry.ok ? "成功" : "停止"}（${escape(stageLabels[entry.stage] || "不明")}）</li>`,
    )
    .join("");
  const stale = records.filter(
    ([, v]) => v.lastSeen !== state.lastSuccess,
  ).length;
  const itemRows = records
    .map(
      ([, v]) =>
        `<tr><td>${escape(v.row.course)}</td><td>${escape(v.row.title)}</td><td>${escape(v.row.deadline ? new Date(v.row.deadline).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "未確認")}</td><td>${escape(v.row.status)}</td><td>${v.lastSeen === state.lastSuccess ? "最終成功時に取得" : "今回の範囲では未確認"}</td></tr>`,
    )
    .join("");
  const changes = (state.changes || [])
    .slice()
    .reverse()
    .map(
      (c) =>
        `<li>${escape(c.at)} — ${escape(state.items[c.key]?.row.title || "課題")}<ul>${Object.entries(
          c.fields,
        )
          .map(
            ([key, v]) =>
              `<li>${escape(key)}：${escape(v.before)} → ${escape(v.after)}</li>`,
          )
          .join("")}</ul></li>`,
    )
    .join("");
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>KIT ローカル取得状況</title><style>body{font:16px/1.65 "Yu Gothic UI",Meiryo,sans-serif;max-width:1100px;margin:12px auto;padding:16px;color:#183344}table{border-collapse:collapse;width:100%;table-layout:fixed}details{margin:16px 0;border:1px solid #dde5e8;border-radius:10px;overflow:hidden}h1{font-size:26px}details>p,details>ul{padding:0 16px}summary:focus-visible{outline:3px solid #168a79}td:nth-child(2){font-weight:600}@media(max-width:600px){table{font-size:13px}td,th{padding:6px!important}h1{font-size:23px}}td,th{padding:12px;border-bottom:1px solid #ccd;text-align:left;overflow-wrap:anywhere}summary{cursor:pointer;padding:14px;background:#eef4f5}li{margin:10px 0;overflow-wrap:anywhere}details>ul{padding-left:36px;padding-right:16px}</style><h1>KIT ローカル取得状況</h1><p>生成時点の静的な確認画面です。外部通信・変更操作はありません。</p><p>${escape(status.status === "ok" ? "取得正常" : "確認が必要")} ／ ${records.length}件 ／ 保存済みで今回未確認 ${stale}件 ／ ID確認待ち ${state.supplemental?.review?.length ?? 0}件</p><p>最終成功：${escape(state.lastSuccess ? new Date(state.lastSuccess).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) + " JST" : "未取得")}</p><p>対象期間：${escape(state.coverage?.requested?.from)} 〜 ${escape(state.coverage?.requested?.to)}</p><p>未確認範囲：${state.coverage?.unresolved?.length ?? "不明"}。既定種別のみ。PD等の未対応種別・全学期を網羅していません。</p><ul>${status.notices.map((n) => `<li>${escape(n)}</li>`).join("")}</ul><section aria-label="締切の確認"><h2>提出・締切の確認</h2><p>画面生成時点：${escape(new Date(now).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }))} JST。最終成功時の提出状況による分類です。期限超過を提出不可・対応不要とは判断しません。開いたままの画面は自動更新されません。</p>${overviewHtml}</section>${renderRegistrationPreview(state, job, now)}<details><summary>自己点検の確認状況</summary><p>照会 ${escape(state.supplemental?.count ?? "未取得")}件 ／ 照合済み ${escape(state.supplemental?.verified ?? 0)}件 ／ 保留 ${state.supplemental?.review?.length ?? 0}件。元リンクを確認できない項目へIDを推測で付けません。</p><ul>${(state.supplemental?.review || []).map((r) => `<li>${escape(r.course)} — ${escape(r.title)}：${escape(r.reason === "missing-title-link" ? "授業ページに一致する課題リンクが見つかりません" : "原画面との一致を確認できません")}</li>`).join("")}</ul></details><details open><summary>変更履歴（${state.changes?.length || 0}件）</summary><p>保持上限1000件、上限外の過去変更 ${state.omittedChanges || 0}件。課題本体は削除しません。</p><ul>${changes || "<li>記録開始後の変更はありません。</li>"}</ul></details><details><summary>取得ジョブの履歴</summary><p>保存は直近168回、表示は直近24回です。</p><ul>${jobHistory || "<li>履歴は次の取得から記録します。</li>"}</ul></details><details><summary>取得済み課題一覧</summary><table><tr><th>授業</th><th>課題</th><th>締切（JST）</th><th>提出状況</th><th>取得状況</th></tr>${itemRows}</table></details><p>台帳 ${Buffer.byteLength(JSON.stringify(state))} / ${maximumStateBytes} bytes。上限到達時は削除せず停止します。</p></html>`;
}
async function main() {
  const root = join(process.env.LOCALAPPDATA, "personal-dashboard-kit"),
    file = join(root, "direct-poll-state.json");
  const action = process.argv[2];
  if (!["report", "backup", "restore-preview", "restore"].includes(action))
    throw Error("action");
  const lock = await open(join(root, "direct-poll.lock"), "wx", 0o600);
  try {
    const current = await readFile(file, "utf8");
    const backupFile = join(root, "direct-manual-backup.json");
    if (action === "backup") {
      parseLocalState(current);
      await writeFile(backupFile + ".tmp", current, { mode: 0o600 });
      await rename(backupFile + ".tmp", backupFile);
      console.log("本人専用ローカルフォルダにバックアップを保存しました。");
    }
    if (action === "restore-preview" || action === "restore") {
      const backup = await readFile(backupFile, "utf8");
      if (action === "restore-preview")
        console.log(JSON.stringify(restorationPlan(current, backup)));
      else {
        const result = await restoreWithReport(file, backup, process.argv[3]);
        console.log(JSON.stringify(result));
        if (!result.reportUpdated) process.exitCode = 1;
      }
    }
    if (action === "report") {
      let job = null;
      try {
        job = JSON.parse(
          (
            await readFile(join(root, "direct-job-result.json"), "utf8")
          ).replace(/^\uFEFF/, ""),
        );
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      await writeFile(
        join(root, "direct-report.html"),
        renderLocalReport(parseLocalState(current), job),
        { mode: 0o600 },
      );
      console.log(
        "本人専用ローカルフォルダに direct-report.html を作成しました。",
      );
    }
  } finally {
    await lock.close();
    await unlink(join(root, "direct-poll.lock"));
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    console.error(
      "KITローカル操作を停止しました。取得中・保存形式・復元確認値を確認してください。",
    );
    process.exitCode = 1;
  });
