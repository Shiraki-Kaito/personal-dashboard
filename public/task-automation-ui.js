import { sessionFetch as fetch } from "./session-connection.js";
import { confirmAction } from "./confirm.js";
const el = (id) => document.getElementById(id);
let view = null,
  busy = false;
const phases = {
  review: "確認待ち",
  queued: "次回処理待ち",
  confirmed: "GitHub反映照合済み",
  unknown: "結果不明・再送停止",
  conflict: "競合・上書き停止",
  "duplicate-review": "同名タスクあり・確認待ち",
  "source-changed": "登録後に元情報が変更・GitHubは未変更",
};
function text(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}
function choices(id, items, selected) {
  el(id).replaceChildren(
    ...items.map((item) => {
      const label = document.createElement("label"),
        check = document.createElement("input");
      check.type = "checkbox";
      check.value = item.id;
      check.checked = selected.includes(item.id);
      label.append(check, document.createTextNode(item.label || item.name));
      const row = document.createElement("p");
      row.append(label);
      return row;
    }),
  );
}
function diagnosticGroup(items) {
  if (!items.length) return [];
  const group = document.createElement("details");
  const failed = items.filter((item) => item.status !== "read").length;
  group.append(
    text(
      "summary",
      `資料別の確認事項 ${items.length}件（本文取得失敗 ${failed}件）`,
    ),
  );
  group.append(
    text(
      "p",
      "開くと資料ごとの理由と元資料へのリンクを確認できます。確認事項のある作業は自動登録しません。",
    ),
  );
  for (const item of items) {
    const row = document.createElement("details");
    row.append(
      text(
        "summary",
        item.name +
          (item.status === "read"
            ? "：読取済み・確認事項あり"
            : "：本文取得失敗"),
      ),
    );
    row.append(
      text(
        "p",
        item.blocking
          ? "作業を特定できない確認事項です。Drive由来の登録を停止します。"
          : "該当する作業だけを保留します。",
      ),
    );
    if (item.readAt)
      row.append(
        text(
          "small",
          "最終読取試行 " + new Date(item.readAt).toLocaleString("ja-JP"),
        ),
      );
    for (const issue of item.details ||
      (item.issues || []).map((message) => ({ message }))) {
      row.append(
        text(
          "p",
          [issue.heading, issue.task, issue.message]
            .filter(Boolean)
            .join(" · "),
        ),
      );
    }
    if (item.issueCount > (item.details || []).length)
      row.append(
        text(
          "small",
          `確認事項は全${item.issueCount}件です。先頭${item.details?.length || 0}件を表示しています。`,
        ),
      );
    if (item.sourceUrl) {
      const link = text("a", "元資料を確認する");
      link.href = item.sourceUrl;
      link.target = "_blank";
      link.rel = "noreferrer";
      row.append(link);
    }
    group.append(row);
  }
  return [group];
}
function unsupportedGroup(items) {
  if (!items.length) return [];
  const group = document.createElement("details");
  group.append(
    text("summary", `本文未調査の形式 ${items.length}件`),
    text(
      "p",
      "現在のDrive一覧にある未対応形式です。本文は取得・判定していません。元資料を開いて確認できます。最終調査時から一覧が変わった場合、調査結果の件数とは異なります。",
    ),
  );
  for (const item of items) {
    const row = document.createElement("p");
    const link = text("a", item.name || "名前なしの資料");
    link.href =
      "https://drive.google.com/file/d/" +
      encodeURIComponent(item.id) +
      "/view";
    link.target = "_blank";
    link.rel = "noreferrer";
    row.append(
      link,
      text(
        "small",
        [item.folder, item.mimeType || "形式不明"].filter(Boolean).join(" · "),
      ),
    );
    group.append(row);
  }
  return [group];
}
function render(result) {
  view = result;
  const config = view.config;
  el("automationProject").replaceChildren(
    ...view.projects.map((project) => {
      const option = text("option", project.title || project.project);
      option.value = project.project;
      return option;
    }),
  );
  if (config.project) el("automationProject").value = config.project;
  el("automationReporter").value = config.reporter;
  el("automationReporterAliases").value = (config.reporterAliases || []).join(
    "\n",
  );
  el("automationDriveMode").value = config.driveMode || "selected";
  el("automationSources").parentElement.hidden = config.driveMode === "all";
  el("automationEnabled").checked = config.enabled;
  choices("automationAccounts", view.accounts, config.accountIds);
  choices("automationSources", view.sources, config.sourceIds);
  const connection = view.connection;
  const states = {
    connected: "接続済み（ログアウト後も動作）",
    disconnected: "未接続",
    revoked: "認可失効・再接続が必要",
    "refresh-unknown": "更新結果不明・再接続が必要",
  };
  el("automationConnection").textContent =
    "無人運用用GitHub: " + (states[connection?.state] || "要確認");
  if (connection?.expiresAt)
    el("automationConnection").append(
      text(
        "small",
        " ／ 現在の有効期限 " +
          new Date(connection.expiresAt).toLocaleString("ja-JP"),
      ),
    );
  if (connection?.lastRefreshAt)
    el("automationConnection").append(
      text(
        "small",
        " ／ 自動更新成功 " +
          new Date(connection.lastRefreshAt).toLocaleString("ja-JP") +
          `（記録開始後${connection.refreshCount}回）`,
      ),
    );
  const run = view.run;
  el("automationStatus").textContent =
    (config.enabled ? "自動登録有効" : "自動登録停止中") +
    "。" +
    (run?.error ||
      (run?.lastSuccess
        ? "最終調査 " + new Date(run.lastSuccess).toLocaleString("ja-JP")
        : "未実行"));
  if (run?.lastAttempt)
    el("automationStatus").append(
      text(
        "span",
        " ／ 最終試行 " + new Date(run.lastAttempt).toLocaleString("ja-JP"),
      ),
    );
  el("automationResults").replaceChildren(
    ...(run?.lastScheduledAttempt
      ? [
          text(
            "p",
            "毎時処理：最終試行 " +
              new Date(run.lastScheduledAttempt).toLocaleString("ja-JP") +
              " ／ 最終処理成功 " +
              (run.lastScheduledSuccess
                ? new Date(run.lastScheduledSuccess).toLocaleString("ja-JP")
                : "未確認"),
          ),
        ]
      : []),
    ...(run?.nextScanAt
      ? [
          text(
            "p",
            "未調査の続きは " +
              new Date(run.nextScanAt).toLocaleString("ja-JP") +
              " 以降に自動取得します（画面を閉じても継続）。",
          ),
        ]
      : []),
    ...(run?.lastScanSuccess
      ? [
          text(
            "p",
            "続きの取得成功 " +
              new Date(run.lastScanSuccess).toLocaleString("ja-JP"),
          ),
        ]
      : []),
    ...(run?.notice || []).map((value) => text("p", value)),
    ...diagnosticGroup(run?.diagnostics || []),
    ...(config.driveMode === "all"
      ? unsupportedGroup(view.unsupportedSources || [])
      : []),
    ...(run?.candidates || []).map((item) => {
      const row = document.createElement("article");
      row.append(
        text("strong", item.title),
        text("p", (phases[item.phase] || item.phase) + " · " + item.reason),
      );
      if (item.due) row.append(text("p", "期限 " + item.due));
      if (item.sourceName || item.observedDate)
        row.append(
          text(
            "small",
            [
              item.sourceName,
              item.observedDate && "記載日 " + item.observedDate,
            ]
              .filter(Boolean)
              .join(" · "),
          ),
        );
      if (item.evidence) {
        const evidence = document.createElement("details");
        evidence.append(
          text("summary", "判定の根拠"),
          text("p", item.evidence),
        );
        row.append(evidence);
      }
      if (item.sourceUrl) {
        const link = text("a", "元情報を開く");
        link.href = item.sourceUrl;
        link.target = "_blank";
        link.rel = "noreferrer";
        row.append(link);
      }
      const project = view.projects.find(
        (project) => project.project === config.project,
      );
      if (item.itemId && project?.url) {
        const link = text("a", " GitHub Projectを開く");
        link.href = project.url;
        link.target = "_blank";
        link.rel = "noreferrer";
        row.append(link);
      }
      return row;
    }),
  );
}
async function update(body) {
  if (busy) return;
  const previousAttempt = view?.run?.lastAttempt;
  busy = true;
  for (const node of el("automationForm").elements) node.disabled = true;
  try {
    const response = await fetch(
      "/api/automation",
      body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {},
    );
    const result = await response.json();
    if (!response.ok)
      throw Error(result.error || "自動登録の状態を取得できません");
    if (result.authorizeUrl) {
      const url = new URL(result.authorizeUrl);
      if (
        url.origin !== "https://github.com" ||
        url.pathname !== "/login/oauth/authorize"
      )
        throw Error("認可先が不正です");
      window.location.assign(url.href);
      return;
    }
    render(result);
    if (
      body?.action === "run" &&
      result.config?.enabled &&
      previousAttempt &&
      result.run?.lastAttempt === previousAttempt
    ) {
      el("automationStatus").append(
        text(
          "p",
          "短時間の再実行を抑制しています。新しい調査は行っていません。前回の試行から1分以上あけてください。",
        ),
      );
    }
  } catch (error) {
    el("automationStatus").textContent = error.message;
  } finally {
    busy = false;
    for (const node of el("automationForm").elements) node.disabled = false;
  }
}
el("automationForm").onsubmit = async (event) => {
  event.preventDefault();
  if (!view || busy) return;
  const selected = (id) =>
    [...el(id).querySelectorAll("input:checked")].map((node) => node.value);
  const config = {
    ...view.config,
    enabled: el("automationEnabled").checked,
    project: el("automationProject").value,
    reporter: el("automationReporter").value,
    reporterAliases: el("automationReporterAliases")
      .value.split("\n")
      .map((value) => value.trim())
      .filter(Boolean),
    accountIds: selected("automationAccounts"),
    sourceIds:
      el("automationDriveMode").value === "all"
        ? []
        : selected("automationSources"),
    driveMode: el("automationDriveMode").value,
  };
  if (
    config.enabled &&
    !(await confirmAction(
      "選択したメール・Drive資料の対応事項と根拠の抜粋を、GitHubの非公開Projectへ自動登録します。取得対象・登録先を確認しましたか？",
      "自動登録を有効にする",
    ))
  )
    return;
  await update({ action: "configure", config });
};
el("automationRun").onclick = () => update({ action: "run" });
el("automationStop").onclick = () => update({ action: "stop" });
el("automationSettings").addEventListener("toggle", () => {
  if (el("automationSettings").open) update();
});

el("automationConnect").onclick = async () => {
  if (
    await confirmAction(
      "このアプリ専用のGitHub認可を、ログアウト後も自動登録に利用します。サーバーに更新用トークンを保存し、失効時は停止します。GitHubの認可画面へ進みますか？",
      "無人運用用GitHubを認可",
    )
  )
    await update({ action: "connect" });
};
el("automationDisconnect").onclick = async () => {
  if (
    await confirmAction(
      "自動登録を停止し、このアプリが保持する無人運用用の接続情報を削除します。GitHub側の認可自体を取り消す場合はGitHubの設定をご利用ください。",
      "接続を解除",
    )
  )
    await update({ action: "disconnect" });
};

el("automationDriveMode").onchange = () => {
  el("automationSources").parentElement.hidden =
    el("automationDriveMode").value === "all";
};
