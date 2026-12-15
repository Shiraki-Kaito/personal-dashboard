import { confirmAction } from "./confirm.js";
import { sessionFetch as fetch } from "./session-connection.js";
const el = (id) => document.getElementById(id);
const labels = {
  ok: "取得成功",
  error: "取得失敗",
  stale: "古い情報",
  never: "未取得",
  disconnected: "未接続・停止",
  running: "取得中",
  queued: "順番待ち",
  retrying: "再試行待ち",
  interrupted: "取得未完了",
  limited: "取得成功・確認範囲に制限",
};
const time = (value) =>
  value ? new Date(value).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "記録なし";
let healthRequest = null;
function text(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}
function openButton(source) {
  const button = text("button", source.accountId ? source.recovery?.label || "対象アカウントを開く" : "対象の画面へ");
  button.type = "button";
  button.className = "button button-small";
  button.onclick = () => {
    if(source.service === "automation") {
      document.dispatchEvent(new CustomEvent("dashboard:settings-page", {detail:"automation"}));
      el("automationSettings").open=true;
      el("automationSettings").scrollIntoView({block:"nearest"});
      el("settings-page-automation").focus();return;
    }
    el("settingsDialog").close();
    document.dispatchEvent(new CustomEvent(
      source.accountId ? "dashboard:open-connection" : "dashboard:show-panel",
      { detail: source.accountId
        ? { accountId: source.accountId, service: source.service, recoveryKind: source.recovery?.kind }
        : { panel: source.panel } },
    ));
  };
  if (source.service === "slack" && source.state === "disconnected") {
    button.disabled = true;
    button.textContent = "現行版では保留中";
  }
  return button;
}
function gmailLink(url, label) {
  try {
    const target = new URL(url);
    if (target.protocol !== "https:" || target.hostname !== "mail.google.com") return null;
    const link = text("a", label);
    link.href = target.href;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.className = "button button-small";
    return link;
  } catch { return null; }
}
function appendCoverage(row, coverage) {
  if (!coverage) return;
  if (!coverage.hasSnapshot) {
    row.append(text("p", "確認範囲：取得成功の記録がありません。続きの有無・本文の確認状況は不明です。"));
    return;
  }
  row.append(text("p", "前回成功の保存範囲：" + time(coverage.snapshotAt) + "。現在も同じ内容・件数とは限りません。"));
  row.append(text("p", `取得範囲：通常 ${coverage.standardCount}件・重要候補 ${coverage.priorityCount}件（通常枠外 ${coverage.extraCount}件）。本文の確認範囲に制限 ${coverage.bodyLimitedCount}件。`));
  if (coverage.bodyExcludedCount) row.append(text("p", `うち ${coverage.bodyExcludedCount}件は重要条件に未一致のため本文を保存していません（取得障害ではありません）。必要なメールは個別に再取得できます。`));
  row.append(text("p", `通常の続き：${coverage.standardHasMore ? "未取得あり" : "取得済み範囲の末尾まで"} ／ 重要候補の続き：${!coverage.standardHasMore ? "通常範囲に続きなし・補完不要" : coverage.priorityHasMore ? "未取得あり" : coverage.supplementCurrent ? "補完済み・検索条件の範囲内" : "補完の再確認が必要"}`));
  if (coverage.notice) row.append(text("p", coverage.notice));
  if (coverage.standardHasMore) {
    const link = gmailLink(coverage.standardUrl, "Gmailで通常検索を開く（未取得分を含む）");
    if (link) row.append(link);
  }
  if (coverage.standardHasMore || coverage.priorityHasMore) {
    const link = gmailLink(coverage.priorityUrl, "Gmailで重要候補の検索を開く");
    if (link) row.append(link);
  }
}
function refreshHealth() {
  healthRequest ??= loadHealth().finally(()=>{healthRequest=null;});
  return healthRequest;
}
async function loadHealth() {


  el("healthRefresh").disabled = true;
  el("healthSources").setAttribute("aria-busy", "true");
  for (const button of document.querySelectorAll("#healthSources button,#healthPending button")) button.disabled = true;
  try {
    const response = await fetch("/api/health");
    if (!response.ok)
      throw Error(
        "接続状況を取得できません。本人のログイン状態を確認してください",
      );
    const result = await response.json();
    let monitor = el("securityMonitoring");
    if (!monitor) {
      monitor = document.createElement("details");
      monitor.id = "securityMonitoring";
      el("healthSummary").after(monitor);
    }
    const monitoring = result.monitoring;
    const deliveryLabels = {pending:"通知待ち",unknown:"送信結果不明・自動再送停止",accepted:"送信サービス受付済み・到達未確認",failed:"再試行上限・要確認"};
    monitor.replaceChildren(text("summary", "セキュリティ・障害通知"),text("p",monitoring?.configured ? "通知経路は設定済みです。受信箱への到達確認とは異なります。" : "現在、外部通知を送信できません。検知記録はこの画面で確認できます。"));
    if (monitoring) {
      if (monitoring.warning) {
        monitor.querySelector("summary").textContent += " · " + monitoring.warning;
      }
      if(monitoring.cron) monitor.append(text("p",(monitoring.cron.overdue?"要確認 · ":"")+"毎時処理の最終完走 "+time(monitoring.cron.completedAt)+" ／ 停止判定予定 "+time(monitoring.cron.nextAt)));
      monitor.append(text("p",monitoring.limits));
      if(monitoring.coverage){
        const coverage=document.createElement('details');
        coverage.append(text('summary','下書き・報告履歴の保存範囲'));
        for(const [key,label,guide] of [
          ['noteDrafts','ノート下書き','ノートの「下書きのバックアップ・復元」から保存してください。'],
          ['progressReports','進捗報告履歴','Driveの進捗報告のバックアップから保存してください。'],
        ]){
          const entry=monitoring.coverage[key];
          coverage.append(text('p',label+'：'+(entry?.count==null?'件数を確認できません':entry.count+'件'+(entry.limited?'以上':''))+'。新版の総合・自動バックアップに含まれます。個別保存も可能です。'+guide));
        }
        coverage.append(text('p','ここでの件数は現在の保存対象です。旧バックアップには含まれません。元サービスの全データや認証情報も総合バックアップには含みません。'));
        monitor.append(coverage);
      }
      if(monitoring.backup){
        const backup=monitoring.backup;
        monitor.append(text("p",backup.documentCoverage ? "直近の別保管バックアップ：ノート下書き "+backup.documentCoverage.noteDrafts+"件・進捗報告履歴 "+backup.documentCoverage.progressReports+"件を保存済み" : "直近の別保管バックアップでは、下書き・報告履歴の保存は未確認です。新版の保存成功後に件数を表示します。"));
        monitor.append(text('p',!backup.enabled?'別保管バックアップ：未有効':!backup.configured?'別保管バックアップ：保存先・鍵の設定待ち':(backup.stale || backup.error ? '要確認：' : '')+'別保管バックアップの保存内容時刻 '+time(backup.lastSuccess)+' ／ 最終試行 '+time(backup.lastAttempt)));
        if(backup.error)monitor.append(text('p',backup.error));
        if(backup.enabled && backup.nextSaveAt)monitor.append(text('p','次回保存予定：'+time(backup.nextSaveAt)+'（Cronや障害により遅れる場合があります）'));
        if(backup.capacity){
          const capacity=backup.capacity;
          monitor.append(text('p','保存前の確認：'+capacity.count+'件'+(capacity.complete?'':'以上')+' ／ 上限 '+backup.maximumObjects+'件 ／ 確認 '+time(capacity.checkedAt)));
          monitor.append(text('p',capacity.complete?'その時点の空き '+capacity.remaining+'件。保存後・外部での変更はこの件数に含みません。':'一覧が未完了のため、残り枠は確認できません。'));
          if(capacity.warning)monitor.append(text('p','要確認：バックアップ保存枠が少ないか、全件を確認できません。120件では通常の自動保存時に安全な整理対象がある場合だけ1件分の空きを確保します。空きを確認できない場合は保存を停止します。復旧できるコピーを確保してから保存先を確認してください。'));
        }else monitor.append(text('p','保存枠：未確認。次回の保存時に件数を確認します。'));
        if(!backup.enabled && backup.lastSuccess)monitor.append(text('p','手動バックアップの保存内容時刻 '+time(backup.lastSuccess)));
        if(backup.lastSuccessTrigger)monitor.append(text('p','保存の起動元：'+({manual:'本人の手動操作',cron:'通常Cron','cron-verification':'実Cron（初回検証の1回のみ前倒し）'}[backup.lastSuccessTrigger] || '確認待ち')));
        monitor.append(text('p','バックアップ用Google：'+(backup.drive?.email || '未接続')));
        monitor.append(text("p",backup.retention?.pending?"整理結果未確認 · 自動整理を停止中":backup.retentionEnabled?"自動整理あり · 対象は新版の通常Cron保存分のみ":"自動整理は無効です。保存済みファイルは移動しません。"));
        const audit=backup.retention;
        if(Number.isInteger(audit?.eligible) && !audit.pending){
          const moved=audit.movedAt===audit.checkedAt ? 1 : 0;
          monitor.append(text("p","自動整理の最終判定 "+time(audit.checkedAt)+" ／ 照合 "+audit.scanned+"件 ／ 対象 "+audit.eligible+"件 ／ ゴミ箱へ移動 "+moved+"件"));
        }
        if(backup.downloadable && backup.drive?.connected) monitor.append(generationPanel());
        if(backup.folder)monitor.append(text('p','保存先：'+backup.folder.name+(backup.folder.ready?'':'（作成結果の確認待ち）')));
      }
      if(monitoring.recovery){
        const recovery=monitoring.recovery;
        monitor.append(text('p','復旧目標：損失12時間以内・障害発生から12時間以内の復旧'));
        monitor.append(text('p',(recovery.stale || recovery.error ? '要確認：' : '') + '復旧地点の最終確認 ' + time(recovery.lastSuccess) + ' ／ 最終試行 ' + time(recovery.lastAttempt)));
        monitor.append(text('p',recovery.error || recovery.message));
      }
      monitor.append(text('p',monitoring.gmail?.connected?'通知専用Gmailは接続済みです。':'通知専用Gmailは未接続または再認可が必要です。'));
      if(monitoring.gmail?.lastRefresh)monitor.append(text('p','通知用トークンの自動更新成功 '+time(monitoring.gmail.lastRefresh)));
      for(const [label,path,action,prompt,enabled] of [
        ['バックアップ用Driveを認可・再接続','/auth/backup/start',null,'本人専用バックアップに使うGoogleアカウントを選びます。アプリが扱うDriveファイルの作成・参照権限を追加します。既存のチーム資料は変更しません。',monitoring.backup?.drive?.available],
        ['本人専用バックアップフォルダを作成・確認','/api/security','createBackupFolder','表示中のバックアップ用Googleアカウントのマイドライブ直下にpersonal-dashboard-backupsを新規作成します。既存フォルダは変更しません。作成結果未確認の場合は同じIDを照合します。',monitoring.backup?.drive?.connected],
        ['暗号化バックアップを今すぐ保存','/api/security','saveBackupNow','専用Driveフォルダへ暗号化したコピーを1件保存し、読み戻して照合します。自動保存の有効・無効は変更しません。結果未確認の保存がある場合は先に照合し、無条件に再送しません。',monitoring.backup?.configured],
        ['保存済み暗号化ファイルを取得','/api/security','downloadBackup','保存・照合済みの暗号化ファイルをDriveから再取得します。復号には別途保管した鍵が必要です。',monitoring.backup?.downloadable],
        ['バックアップ用Driveを解除','/api/security','disconnectBackup','バックアップ専用の認可情報を削除して保存を停止します。Driveのバックアップファイル・元資料・他の接続は削除しません。',monitoring.backup?.drive?.connected],
        ['通知用Gmailを認可・再接続' ,'/auth/notifications/start',null,'通知先と同じ本人のGoogleアカウントに、メール送信とメールアドレス確認を許可します。送信先はサーバー側の本人宛てに固定されます。',monitoring.gmail?.available],
        ['確認用通知を1件送る','/api/security','testNotification','本人宛てに固定文面の確認通知を送ります。同じ確認通知は24時間以内に再送しません。受信箱で通知IDを確認してください。',monitoring.configured],
        ['通知用Gmailを解除','/api/security','disconnectNotification','通知専用の接続を削除します。メール取得・Drive接続は変更しません。',monitoring.gmail?.connected],
      ]) {
        const button=text('button',label);button.type='button';button.className='button button-small';button.disabled=!enabled;
        button.onclick=async()=>{
          if(!await confirmAction(prompt,label))return;
          button.disabled=true;
          try {
            const reply=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(action?{action}:{})});
            if(action==='downloadBackup' && reply.ok){
              const url=URL.createObjectURL(await reply.blob());
              const link=document.createElement('a');link.href=url;link.download='personal-dashboard-scheduled-backup.json';link.click();
              setTimeout(()=>URL.revokeObjectURL(url),60_000);return;
            }
            const value=await reply.json();
            if(!reply.ok)throw Error(value.error||'通知設定を更新できません');
            if(value.authorizationUrl){
              const url=new URL(value.authorizationUrl);
              if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth')throw Error('認可先が不正です');
              window.location.assign(url.href);
            }else await refreshHealth();
          }catch(error){monitor.append(text('p',error.message));}
          finally{button.disabled=false;}
        };
        monitor.append(button);
      }

      const check=monitoring.receiptCheck;
      if(check){
        const label={checked:"照合完了",limited:"一部のみ照合 · 続きあり",unavailable:"通知先と同じアカウントをメール・予定に接続してください",error:"照合失敗 · メール接続と通信状態を確認してください"};
        monitor.append(text("p","受信箱の照合 "+({cron:"自動 · ",manual:"手動 · "}[check.source] || "")+time(check.at)+" · "+label[check.status]+" · 一致 "+check.matched+" / "+check.checked+"件"));
      }
      if(monitoring.gmailRequired && monitoring.alerts.some(item=>!item.receivedAt && ["unknown","accepted"].includes(item.status))){
        const verify=text("button","受信箱を照合する");
        verify.type="button";
        verify.onclick=async()=>{
          verify.disabled=true;
          try{
            const response=await fetch("/api/security",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"verifyNotifications"})});
            if(!response.ok)throw Error("受信箱を照合できません。再ログイン後に確認してください。");
            await refreshHealth();
          }catch(error){monitor.append(text("p",error.message));}
          finally{verify.disabled=false;}
        };
        monitor.append(verify,text("p","通知IDと検知日時を確認します。1分以内の再照合は前回の結果を表示します。既読変更・再送は行いません。"));
      }
      const failures={preparing:"送信準備に失敗",refresh:"送信前の認可更新に失敗",identity:"送信前の本人照合に失敗",rejected:"Gmailが送信を拒否",sending:"送信結果不明・自動再送停止"};
      for (const item of [...monitoring.alerts].reverse()){
        const row=document.createElement("article");
        const stage=item.recoveredAt?"復旧 "+time(item.recoveredAt):["cronStopped","backupCapacity"].includes(item.kind)?"復旧未確認":"";
        let delivery=failures[item.failureStage] || deliveryLabels[item.status];
        const reason={authentication:"Googleが更新認可を拒否",network:"通信失敗・応答不明",oauth:"Googleの認可応答エラー",other:"更新結果の検証または保存に失敗"};
        if(item.failureStage==="refresh" && reason[item.refreshReason])delivery+="（"+reason[item.refreshReason]+"）";
        if(item.recoveredAt && item.status==="pending")delivery="復旧により送信停止";
        if(item.receivedAt)delivery="受信箱で確認 "+time(item.receivedAt);
        row.append(text("p",[time(item.createdAt),item.label,stage,delivery,item.acknowledgedAt?"確認済み":""].filter(Boolean).join(" · ")));
        if(!item.acknowledgedAt){
          const ack=text("button","確認済みにする");
          ack.type="button";
          ack.onclick=async()=>{
            ack.disabled=true;
            try{
              const response=await fetch("/api/security",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"acknowledge",id:item.id})});
              if(!response.ok)throw Error("通知の確認に失敗しました");
              await refreshHealth();
            }catch(error){ack.disabled=false;row.append(text("p",error.message));}
          };
          row.append(ack);
        }
        monitor.append(row);
      }
      if (!monitoring.alerts.length) monitor.append(text("p","保存期間内の検知記録はありません。未監視の管理権限・費用・鍵の利用状況まで安全と確認した表示ではありません。"));
    }
    el("healthSummary").textContent = result.counts
      ? `復旧・再確認 ${result.counts.action}項目 ／ 範囲・候補の確認 ${result.counts.coverage}項目 ／ 保留 ${result.counts.deferred}項目。確認 ${time(result.checkedAt)}`
      :
      "要確認 " +
      result.attentionCount +
      "項目 ／ 保存状態の確認 " +
      time(result.checkedAt) +
      "。この操作は外部取得・再送を行いません。";
    el("healthSources").replaceChildren(
      ...result.sources.map((source) => {
        const row = document.createElement("details");
        row.className = "health-row";
        row.open = source.category === "action";
        row.dataset.state = source.state;
        row.dataset.service = source.service;
        if (source.accountId) row.dataset.accountId = source.accountId;
        row.append(
          text(
            "summary",
            source.label +
              (source.test ? "（試験用）" : "") +
              " · " +
              labels[source.state],
          ),
          text(
            "p",
            "最終試行 " +
              time(source.lastAttempt) +
              " ／ 最終成功 " +
              time(source.lastSuccess) +
              (source.count === null ? "" : " ／ 保存 " + source.count + "件") +
              (source.cron ? " ／ Cron起動 " + time(source.cron) : ""),
          ),
          text(
            "p",
            source.guidance +
              (source.errorCode ? "（" + source.errorCode + "）" : "") +
              (source.retryAt && source.recovery?.kind === "wait" ? " ／ 再試行可能 " + time(source.retryAt) : ""),
          ),
          text("p", source.recovery?.message || source.guidance),
        );
        if (source.progress) row.append(text("p", `取得順 ${source.progress.position}/${source.progress.total} ／ ${source.progress.phase} ／ 完了ページ ${source.progress.pages}` + (source.progress.nextAt ? " ／ 次回処理 " + time(source.progress.nextAt) : "")));
        if(source.service!=="automation")appendCoverage(row, source.coverage);
        row.append(openButton(source));
        return row;
      }),
    );
    const sourceRows = [...el("healthSources").children];
    el("healthSources").replaceChildren();
    for (const [category, label] of [["action", "復旧・再確認"], ["coverage", "取得範囲・候補の確認"], ["normal", "正常・取得中"], ["deferred", "保留中"], ["test", "試験用"]]) {
      const rows = sourceRows.filter((_, index) => (result.sources[index].category || "action") === category);
      if (!rows.length) continue;
      const group = document.createElement("details");
      group.open = category === "action";
      group.append(text("summary", `${label} ${rows.length}項目`), ...rows);
      el("healthSources").append(group);
    }
    el("healthPending").replaceChildren(
      ...result.pending.map((item) => {
        const row = document.createElement("article");
        row.className = "health-row";
        row.append(
          text(
            "h4",
            item.label +
              " · 未処理 " +
              item.count +
              "件" +
              (item.limited ? "以上・調査上限あり" : ""),
          ),
          text("p", item.guidance),
          openButton(item),
        );
        return row;
      }),
    );
    if (!result.pending.length)
      el("healthPending").append(
        text("p", "保存済みの未同期・結果未確認記録はありません。"),
      );
    el("healthJobs").textContent = result.jobs.length
      ? result.jobs
          .map(
            (job) =>
              job.label +
              "：次回処理 " +
              time(job.nextAt) +
              (job.delayed ? "（予定時刻から5分以上経過・要確認）" : ""),
          )
          .join(" ／ ")
      : "進行中の取得ジョブはありません。";
  } catch (error) {
    el("healthSummary").textContent =
      error.message + "。表示中の情報は最新とは限りません。";
  } finally {

    el("healthRefresh").disabled = false;
    el("healthSources").setAttribute("aria-busy", "false");
    for (const button of document.querySelectorAll("#healthSources button,#healthPending button")) {
      button.disabled = button.closest('[data-service="slack"][data-state="disconnected"]') !== null;
    }
  }
}
el("healthRefresh").onclick = refreshHealth;
el("openRecoveryStatus").onclick=async()=>{
  document.dispatchEvent(new CustomEvent("dashboard:settings-page",{detail:"status"}));
  await refreshHealth();
  const section=el("securityMonitoring");
  if(section) section.open=true;
  const target=section?.querySelector("summary") || el("healthRefresh");
  target.focus();
  target.scrollIntoView({block:"nearest"});
};
// 設定を開いた時だけ読む。通常のホーム表示で診断用の通信を増やさない。
new MutationObserver(() => {
  if (el("settingsDialog").open) refreshHealth();
}).observe(el("settingsDialog"), {
  attributes: true,
  attributeFilter: ["open"],
});


function generationPanel(){
  const panel=document.createElement("section");
  const button=text("button","保存世代と整理候補を確認");
  button.type="button";
  button.className="button button-small";
  const result=document.createElement("div");
  result.setAttribute("aria-live","polite");
  button.onclick=async()=>{
    button.disabled=true;
    result.replaceChildren(text("p","Driveの保存世代を確認中…"));
    try{
      const response=await fetch("/api/security",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"generations"})});
      const plan=await response.json();
      if(!response.ok)throw Error(plan.error || "保存世代を確認できません");
      result.replaceChildren(text("p","空き "+plan.remaining+"件 ／ 判定外 "+plan.other+"件。直近7日は全件、30日までは日別、90日までは週別、それ以前は月別の最新と最終照合分を保持。自動整理の条件に該当する通常保存分 "+plan.rows.filter(row=>row.automatic).length+"件。旧世代・手動分は本人が確認してください。"));
      for(const keep of [false,true]){
        const rows=plan.rows.filter(row=>row.keep===keep);
        const group=document.createElement("details");
        const size=rows.reduce((sum,row)=>sum+row.bytes,0);
        group.append(text("summary",(keep?"保持推奨":"整理候補")+" "+rows.length+"件 · "+(size/1048576).toFixed(1)+" MiB"));
        for(const row of rows){
          const link=text("a",time(row.created)+" ↗");
          link.href=row.url;link.target="_blank";link.rel="noopener noreferrer";
          const line=document.createElement("p");line.append(link);group.append(line);
        }
        result.append(group);
      }
    }catch(error){result.replaceChildren(text("p",error.message));}
    finally{button.disabled=false;}
  };
  panel.append(button,result);
  return panel;
}
