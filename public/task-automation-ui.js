import { sessionFetch as fetch } from "./session-connection.js";
import { confirmAction } from "./confirm.js";
const el = (id) => document.getElementById(id);
let view = null,
  busy = false;
const phases = {
  held:"保留中", linked:"既存タスクに関連付け済み", kept:"変更を見送り",
  "apply-pending":"次回調査で再照合", "due-updated":"期限反映済み",
  excluded: "対応不要・登録対象外",
  approved: "本人確認済み・登録待ち",
  "fields-pending": "状態・期限の反映確認待ち",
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
function renderKitPreview(preview) {
  if (!preview) return [];
  const summary = text("p", `未登録候補 ${preview.candidates.length}件 · 登録済み ${preview.registered?.length || 0}件 · 登録結果の確認待ち ${preview.recovery?.length || 0}件 · 要確認 ${preview.review.length}件 · 提出済み ${preview.excluded.submitted}件 · 期限切れ ${preview.excluded.expired}件 · ID保留 ${preview.held + preview.excluded.identity}件 · 状態不明 ${preview.excluded.unknown}件`);
  const note = text("p", "候補ごとに内容を確認して1件だけ登録できます。一括登録の設定は変わりません。提出済み・期限切れ・ID保留は候補から除外しています。");
  const date = (value) => value ? new Date(value).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) + "（日本時間）" : "未確定";
  const group = (label, rows) => {
    const details = document.createElement("details");
    details.append(text("summary", `${label} ${rows.length}件`));
    for (const row of rows) {
      const card = document.createElement("article");
      card.append(text("strong", row.title), text("p", row.course), text("p", "提出受付終了：" + date(row.deadline)));
      const requirements = document.createElement("details");
      requirements.append(text("summary","提出条件"),text("p","提出形式：" + (row.formats?.join("・") || "未確認")));
      if (row.formatCheckedAt) requirements.append(text("small","形式欄の確認：" + date(row.formatCheckedAt)));
      card.append(requirements);
      if (row.reason) card.append(text("p", row.reason));
      if (row.outsideScope) card.append(text("p", "現在の取得範囲外です。期限・タイトルは登録時の記録で、現在の提出状況は未確認です。自動完了・削除はしません。"));
      if (row.checkedAt) card.append(text("small", "最終照合：" + date(row.checkedAt)));
      if (row.registrationPhase) card.append(text("p", row.registrationPhase === "confirmed" ? "前回の照合：登録済み" : "以前の登録結果は要確認です"));
      if (!row.reason) {
        const button = text("button", row.registrationPhase ? "GitHubの登録結果だけ再照合" : "この1件の登録内容を確認");
        button.type = "button";
        const status = text("p", "");
        button.onclick = () => confirmKitItem(row, button, status);
        card.append(button, status);
      }
      details.append(card);
    }
    if (!rows.length) details.append(text("p", "該当する課題はありません。"));
    return details;
  };
  return [summary, note, ...(preview.historyLimited ? [text("p", "登録履歴は先頭1000件です。全件表示ではありません。保存記録は削除していません。")] : []), text("small", "判定時刻：" + date(preview.evaluatedAt)),
    group("未登録候補（締切が近い順）", preview.candidates),
    group("登録結果の確認待ち", preview.recovery || []), group("登録済み（前回の照合結果）", preview.registered || []), group("締切・取得状況の確認待ち", preview.review)];
}
async function confirmKitItem(row, button, status) {
  if (busy) return;
  busy = true;
  button.disabled = true;
  const call = async (body) => {
    const response = await fetch("/api/automation", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "操作に失敗しました");
    return result;
  };
  try {
    if (row.registrationPhase) {
      const result = await call({ action: "kit-reconcile", id: row.id });
      row.registrationPhase = result.phase;
      status.textContent = result.message;
      return;
    }
    const plan = await call({ action: "kit-preview", key: row.key });
    const approved = await confirmAction(
      `登録先：${plan.project}\n${plan.title}\n\n${plan.body}\n\nこの1件だけを登録・照合します。`,
      "この1件を登録・照合",
    );
    if (approved) status.textContent = (await call({ action: "kit-register", token: plan.token })).message;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    busy = false;
    button.disabled = false;
  }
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
function reviewControls(item, config) {
  const panel = document.createElement("details");
  panel.append(
    text(
      "summary",
      item.reviewRevision
        ? "保存した判断を見直す"
        : "担当・状態・期限を確認する",
    ),
  );
  panel.append(
    text(
      "p",
      "本人の担当で、現在も必要な作業か確認してください。「保存」は判断の保存だけです。有効な自動登録は次回処理でGitHubへ反映します。内容が変わった場合は再確認します。",
    ),
  );
  if (item.reviewChanged)
    panel.append(
      text(
        "p",
        "前回確認後に元情報または設定が変わりました。元情報を開いて再確認してください。",
      ),
    );
  const field = (caption, node) => {
    const label = document.createElement("label");
    label.append(text("span", caption), node);
    const row = document.createElement("p");
    row.append(label);
    panel.append(row);
    return node;
  };
  const title = field("タスク名", document.createElement("input"));
  title.value = item.title;
  title.maxLength = 180;
  const status = field("GitHubの状態", document.createElement("select"));
  status.append(text("option", "状態を選択"));
  status.firstChild.value = "";
  for (const option of view.reviewOptions || []) {
    const node = text("option", option.name);
    node.value = option.id;
    status.append(node);
  }
  if (item.status) status.value = item.status;
  const due = field("期限（空欄は期限なし）", document.createElement("input"));
  due.type = "date";
  due.value = item.due || "";
  const checked = field(
    "自分の担当・未完了の作業で、状態と期限を確認した",
    document.createElement("input"),
  );
  checked.type = "checkbox";
  const perform = async (decision, linkedItem=null) => {
    if (busy) return;
    if (
      decision === "accept" &&
      (!checked.checked || !status.value || !title.value.trim())
    ) {
      el("automationStatus").textContent =
        "担当・未完了の確認、タスク名、状態を入力してください";
      return;
    }
    const message =
      decision === "hold" ? "元情報が変わるまで自動登録を保留します。" : decision === "link" ? "選択した既存タスクに関連付け、新規登録を止めます。GitHubの内容は変更しません。" : decision === "accept"
        ? `「${title.value}」を本人確認済みとして保存します。状態：${status.selectedOptions[0].textContent}、期限：${due.value || "なし"}。自動登録が有効なら次回処理で非公開GitHub Projectへ登録します。`
        : decision === "ignore"
          ? "この候補を対応不要として保存し、同じ内容の自動登録を止めます。元メール・Drive資料は変更しません。"
          : "保存した判断を解除し、元情報からの判定に戻します。";
    if (!(await confirmAction(message, "判断を保存"))) return;
    await update({
      action: "review", linkedItem, separate: decision==="accept" && item.kind!=="kit" && item.phase==="duplicate-review",
      id: item.id,
      version: item.version,
      reviewRevision: item.reviewRevision,
      configRevision: config.revision,
      decision,
      title: title.value,
      status: status.value,
      due: due.value || null,
    });
  };
  const accept = text("button", "本人確認済みとして保存");
  accept.type = "button";
  accept.disabled = !(view.reviewOptions || []).length;
  accept.onclick = () => perform("accept");
  const ignore = text("button", "対応不要として保存");
  ignore.type = "button";
  ignore.onclick = () => perform("ignore");
  const hold=text("button","保留");
  hold.type="button";hold.onclick=()=>perform("hold");
  if(item.phase==="duplicate-review" && item.kind!=="kit"){
    accept.textContent="名前を変えて別件として保存";
    for(const match of item.duplicates || []){
      const link=text("button","既存にまとめる · "+match.title);
      link.type="button";link.onclick=()=>perform("link",match.id);
      panel.append(link);
    }
  }
  panel.append(accept,hold,ignore);
  if (view.reviewOptionsError) panel.append(text("p", view.reviewOptionsError));
  if (item.reviewRevision) {
    const reset = text("button", "判断を解除");
    reset.type = "button";
    reset.onclick = () => perform("reset");
    panel.append(reset);
  }
  return panel;
}
function kitHealth(kit) {
  const messages={
    dns:"大学ポータルの名前解決に失敗",
    tls:"証明書・暗号化通信を確認できません。警告を無視せず大学の接続設定を確認してください",
    timeout:"大学ポータルの応答待ちがタイムアウト",
    http:"大学ポータルが正常に応答していません",
    network:"大学ポータルに接続できません",
    login:"ポータルのログインを確認してください",
    lock:"前回の取得処理が終了したかPCで確認してください",
    runtime:"PCの実行環境を確認してください",
    poll:"課題の読み取りが完了していません",
    upload:"本人限定サイトへの取込結果を確認できません"
  };
  const clock=value=>value?new Date(value).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"}):"未取得";
  const stage=kit.failure?.stage;
  const status=stage?"取得に注意":kit.stale?"未取得・期限超過":kit.verifiedSubset?"一部保留":"受信済み";
  const title="KIT課題 · "+status+" ／ 保存 "+(kit.assignments?.length||0)+"件 · 保留 "+(kit.unresolvedIdentityCount||0)+"件";
  const lines=["最終取得 "+clock(kit.lastSuccess)+" ／ サイト受信 "+clock(kit.last?.receivedAt)+"（日本時間）"];
  if(kit.freshUntil && !kit.stale){
    lines.push("自動登録に使える取得期限 "+clock(kit.freshUntil)+"（日本時間）");
  }
  if(stage)lines.push(clock(kit.failure.at)+" · "+(messages[stage]||"PCの動作を確認してください"));
  if(["network","dns","timeout","http"].includes(stage))
    lines.push("学内回線または大学指定のVPNに接続してください。PCにログオン中は疎通回復後に再取得します。");
  if(kit.stale)lines.push("6時間以内の取得を確認できないため自動登録を停止。PCの起動・通信・定期実行を確認してください。");
  return {title,lines};
}
function render(result) {
  view = result;
  const inbox=el("taskInboxList");
  if(inbox){
    const rows=(result.run?.candidates || []).filter(item=>!["confirmed","excluded","kept","linked","due-updated"].includes(item.phase));
    inbox.replaceChildren(...candidateGroups(rows,result.config));
    el("taskInboxStatus").textContent=(result.run?.error || "")+" 今回の確認対象 "+rows.length+"件（保留含む）";
  }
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
  el("automationKitEnabled").checked = config.kitEnabled === true;
  const kit = view.kit || {};
  const health=kitHealth(kit);
  el("kitHealthTitle").textContent=health.title;
  el("kitHealthBody").replaceChildren(...health.lines.map(line=>text("p",line)));
  el("automationKitStatus").replaceChildren(
    ...health.lines.map(line=>text("p",line)),
    text(
      "p",
      `${kit.configured ? "取込設定済み" : "外部取込は未設定"} · ${kit.identityVerified ? "無人登録の識別設定済み" : "無人登録の識別設定は未有効"} · ${kit.stale ? "古い情報または未取得" : "保存情報あり"} · IDなし ${kit.unknownIdentity || 0}件`,
    ),
    text(
      "p",
      `最終試行：${kit.last?.collectedAt || "なし"} / 結果：${kit.last?.outcome || "未取得"} / 障害：${kit.last?.errorCode || "なし"} / 最終利用可能取得：${kit.lastSuccess || "なし"}。直近の受信 ${kit.last?.count || 0}件（IDなし ${kit.last?.unknownIdentity || 0}件）。通信・ページ欠落による部分取得は保存済み一覧を置き換えません。ID未確定だけが残る場合は、読取完了を確認できた課題のみ更新します。`,
    ),
    text(
      "p",
      `提出期間の検索範囲：${kit.range ? kit.range.from + " ～ " + kit.range.to : "未設定"}。範囲外の消失を完了扱いにはしません。`,
    ),
    text(
      "p",
      `ID確認待ち ${kit.unresolvedIdentityCount || 0}件。${kit.verifiedSubset ? "確認済みの課題だけを利用中です。保留項目は登録しません。" : ""}`,
    ),
      ...renderKitPreview(kit.preview),
    );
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
    text(
      "p",
      `保存済み判断：登録確認 ${view.savedReviews?.accept || 0}件・対応不要 ${view.savedReviews?.ignore || 0}件（今回の一覧外も含む）`,
    ),
    ...executionHistory(view.history || []),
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
    ...candidateGroups(run?.candidates || [], config),
  );
  const resultNodes = [...el("automationResults").children];
  const detail = document.createElement("details");
  detail.append(text("summary", "取得範囲・資料別の確認事項・実行履歴"), ...resultNodes.slice(1, -1));
  el("automationResults").replaceChildren(resultNodes[0], resultNodes.at(-1), detail);
}
function executionHistory(history) {
  const details = document.createElement("details");
  details.append(text("summary", `実行履歴 ${history.length}件（最大48件）`));
  details.append(
    text(
      "p",
      "処理終了は全件登録完了を意味しません。確認待ち・結果不明は候補一覧で確認してください。新規試行には、同名検出で作成を止めたものも含みます。",
    ),
  );
  if (!history.length)
    details.append(
      text(
        "p",
        "履歴記録開始後の実行はまだありません。以前の実行結果は推測で補いません。",
      ),
    );
  for (const run of [...history].reverse()) {
    details.append(
      text(
        "p",
        `${new Date(run.at).toLocaleString("ja-JP")} · ${run.scheduled ? "実Cron" : "手動"} · ${run.failed ? "取得・処理失敗" : "処理終了"} · 新規登録試行 ${run.registrationsAttempted} · 登録再照合 ${run.retriesAttempted}（解決 ${run.retriesResolved}） · 状態・期限照合 ${run.fieldsAttempted}（完了 ${run.fieldsCompleted}） · ${Object.entries(
          run.phases,
        )
          .map(([phase, count]) => (phases[phase] || phase) + " " + count)
          .join("、")}`,
      ),
    );
  }
  return [details];
}
function candidateGroups(items, config) {
  const active = [],
    excluded = document.createElement("details");
  const ignored = items.filter((item) => item.phase === "excluded");
  excluded.append(text("summary", `対応不要として保存 ${ignored.length}件`));
  for (const item of items) {
    const row = document.createElement("article");
    row.append(
      text("strong", item.title),
      text("p", (phases[item.phase] || item.phase) + " · " + item.reason),
    );
    if(item.previousTitle && item.previousTitle!==item.title)row.append(text("p","登録時の名前 · "+item.previousTitle));
    if(item.previousDue!==undefined && item.previousDue!==item.due)row.append(text("p","前回の期限 "+(item.previousDue||"未確認")+" → "+(item.due||"記載なし")));
    if(item.itemId && ["source-changed","held","kept","apply-pending"].includes(item.phase)){
      for(const [choice,label] of [["apply","期限を反映"],["keep","現在のまま"],["hold","保留"]]){
        if(choice==="apply"&&!item.canApply)continue;
        const button=text("button",label);
        button.type="button";
        button.onclick=async()=>{
          const prompt=choice==="apply"?"次回の調査で元情報とGitHubを再照合し、期限を "+item.due+" に更新します。":"この版の自動更新を止めます。元情報が変われば再確認します。";
          if(await confirmAction(prompt,label))await update({action:"change",id:item.id,version:item.version,configRevision:config.revision,changeRevision:item.changeRevision,choice});
        };
        row.append(button);
      }
    }
    if (item.due) row.append(text("p", "期限 " + item.due));
    if (item.kind === "kit")
      row.append(
        text("p", `提出締切：${item.deadlineAt || "未確定"}（Asia/Tokyo）`),
      );
    if (item.sourceName || item.observedDate)
      row.append(
        text(
          "small",
          [item.sourceName, item.observedDate && "記載日 " + item.observedDate]
            .filter(Boolean)
            .join(" · "),
        ),
      );
    if (item.evidence) {
      const evidence = document.createElement("details");
      evidence.append(text("summary", "判定の根拠"), text("p", item.evidence));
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
    if (
      (!item.itemId || item.phase==="linked") &&
      !["unknown", "conflict", "source-changed"].includes(item.phase)
    )
      row.append(reviewControls(item, config));
    if (item.phase === "excluded") excluded.append(row);
    else active.push(row);
  }
  const container = document.createElement("div");
  container.className = "automation-candidates";
  const search = document.createElement("input");
  search.type = "search";
  search.placeholder = "タスク名・資料名で絞り込み";
  search.setAttribute("aria-label", "自動タスク候補を検索");
  const count = text("p", "");
  count.setAttribute("role", "status");
  const pending = document.createElement("details");
  const saved = document.createElement("details");
  const registered = document.createElement("details");
  const groups = [pending, registered, saved, excluded];
  const names = ["確認が必要", "登録済み・登録結果の確認", "本人確認済み・次回処理待ち", "対応不要として保存"];
  const ignoredRows = [...excluded.querySelectorAll(":scope > article")];
  for (let i = 0; i < groups.length; i++) groups[i].replaceChildren(text("summary", names[i]));
  for (let i = 0, activeIndex = 0; i < items.length; i++) {
    const item = items[i];
    // 対応不要も検索できるよう同じ分類内で管理する。
    if (item.phase === "excluded") continue;
    const row = active[activeIndex++];
    const group = ["source-changed","duplicate-review","held","apply-pending"].includes(item.phase) ? pending : item.itemId || ["confirmed", "unknown", "conflict", "source-changed", "fields-pending"].includes(item.phase)
      ? registered : item.humanConfirmed && !item.reviewChanged ? saved : pending;
    group.append(row);
  }
  // 元の対応不要行はreplaceChildrenで消さず、構築時に保持する。
  for (const row of ignoredRows) excluded.append(row);
  const filter = () => {
    const term = search.value.normalize("NFKC").toLocaleLowerCase().trim();
    let shown = 0;
    groups.forEach((group, index) => {
      const rows = [...group.querySelectorAll(":scope > article")];
      let visible = 0;
      for (const row of rows) {
        row.hidden = !!term && !row.textContent.normalize("NFKC").toLocaleLowerCase().includes(term);
        if (!row.hidden) visible++;
      }
      group.firstElementChild.textContent = `${names[index]} ${visible}件`;
      group.hidden = visible === 0;
      if (term && visible) group.open = true;
      shown += visible;
    });
    count.textContent = `${shown} / ${items.length}件。保存した判断は次回取得にも使います。元情報の変更時は再確認します。`;
  };
  search.addEventListener("input", filter);
  container.append(search, count, ...groups);
  filter();
  return [container];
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
    el("kitHealthTitle").textContent="KIT課題 · 状態を取得できません";
    el("kitHealthBody").replaceChildren(text("p","通信状態を確認し、開き直してください。"));
    if(el("taskInboxStatus")) el("taskInboxStatus").textContent=error.message;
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
    kitEnabled: el("automationKitEnabled").checked,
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
      "選択したメール・Drive資料・KIT課題の対応事項と根拠を、GitHubの非公開Projectへ自動登録します。取得対象・登録先を確認しましたか？",
      "自動登録を有効にする",
    ))
  )
    return;
  await update({ action: "configure", config });
};
el("automationRun").onclick = () => update({ action: "run" });
el("automationRefresh").onclick = () => update();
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

// タスク画面で初めて見えた時に読み込む。繰り返しのスクロールで編集内容を消さない。
if(typeof IntersectionObserver==="function" && el("kitHealth")){
  const observer=new IntersectionObserver(entries=>{
    if(!entries.some(entry=>entry.isIntersecting))return;
    observer.disconnect();
    if(!view && !busy)update();
  });
  observer.observe(el("kitHealth"));
}
el("kitHealth")?.addEventListener("toggle",()=>{
  if(el("kitHealth").open) update();
});
el("taskInbox")?.addEventListener("toggle",()=>{
  if(el("taskInbox").open) update();
});
