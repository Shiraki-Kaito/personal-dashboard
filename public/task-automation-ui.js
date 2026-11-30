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
  const run = view.run;
  el("automationStatus").textContent =
    (config.enabled ? "自動登録有効" : "自動登録停止中") +
    "。" +
    (run?.error ||
      (run?.lastSuccess
        ? "最終調査 " + new Date(run.lastSuccess).toLocaleString("ja-JP")
        : "未実行"));
  el("automationResults").replaceChildren(
    ...(run?.notice || []).map((value) => text("p", value)),
    ...(run?.candidates || []).map((item) => {
      const row = document.createElement("article");
      row.append(
        text("strong", item.title),
        text("p", (phases[item.phase] || item.phase) + " · " + item.reason),
      );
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
    accountIds: selected("automationAccounts"),
    sourceIds: selected("automationSources"),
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
