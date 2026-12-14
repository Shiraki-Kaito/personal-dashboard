import { scanAutomationDrive } from "./automation-drive-scan.js";
import { kitTaskCandidates } from './kit-sources.js';
import { reporterNames } from "./automation-names.js";
import { agendaHome } from "./agenda-home.js";
import {
  reportSourceCatalog,
  readProgressSources,
} from "./progress-sources.js";
import { candidateDigest } from "./task-registration.js";
const dayMs = 86_400_000;
const recentMs = 7 * dayMs;
const today = (now) => new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);
// 行番号は段落挿入でも変わるため、判断対象の内容とは分離する。
function factIdentity(source, fact) {
  return JSON.stringify([
    source.id,
    Object.keys(fact)
      .filter((key) => key !== "index")
      .sort()
      .map((key) => [key, fact[key]]),
  ]);
}

export async function mailTaskCandidates(home, accountIds, now = Date.now()) {
  const result = [];
  for (const group of home.groups || []) {
    if (group.caseState?.status && group.caseState.status !== "open") continue;
    const sources = (group.currentSources || []).filter((source) =>
      accountIds.includes(source.accountId),
    );
    if (!sources.length) continue;
    const timings = (group.proposalTimings || []).filter(
      (item) => accountIds.includes(item.accountId) && item.kind === "deadline",
    );
    const timing = timings.length === 1 ? timings[0] : null;
    const entries = (group.entries || []).filter((entry) =>
      accountIds.includes(entry.accountId),
    );
    const mismatched = timing && (timing.accountId !== sources[0].accountId || !timing.messageId || timing.messageId !== sources[0].messageId);
    const stopSignal=sources.some(s=>s.suggestion?.hasReceiptStatement || /取消|キャンセル|中止|提出済|受付完了|対応不要/.test(s.title));
    const ready =
      !stopSignal && !mismatched &&
      sources.length === 1 &&
      !group.pending &&
      !group.chronologyUncertain &&
      timing?.confirmed &&
      timing.date >= today(now) &&
      !entries.some((entry) => entry.contentLimited || entry.sourceStale) &&
      !sources.some((source) => source.suggestion?.hasReceiptStatement) &&
      /提出する|返信・回答する/.test(timing.action || "") &&
      Date.parse(group.latestAt) <= now &&
      now - Date.parse(group.latestAt) < recentMs;
    const source = sources[0];
    const account = home.accounts.find((item) => item.id === source.accountId);
    if (!account) continue;
    const sourceUrl =
      "https://mail.google.com/mail/u/" +
      encodeURIComponent(account.email) +
      "/#all/" +
      encodeURIComponent(source.messageId);
    result.push({
      id: await candidateDigest("mail:" + group.caseKey),
      kind: "mail",
      stopSignal,
      sourceVersion: await candidateDigest(
        JSON.stringify([
          group.latestAt,
          sources.map((item) => [item.accountId, item.messageId, item.title]),
          timings,
        ]),
      ),
      title: ((timing?.action || "対応内容を確認") + "：" + group.label).slice(
        0,
        180,
      ),
      due: timing?.confirmed ? timing.date : null,
      sourceUrl,
      evidence: (timing?.evidence || source.title || "").slice(0, 300),
      ready: !!ready,
      reason: ready
        ? "最新の明確な依頼と確定期限"
        : [
            stopSignal && "中止・受付済みなどの可能性があります",
            mismatched && "確定期限の元メールと現在の依頼が一致しません",
            sources.length !== 1 && "複数のメールの依頼関係を確認してください",
            (group.pending || group.chronologyUncertain) &&
              "最新案内・処理状況の確認が必要です",
            !timing?.confirmed && "提出・返信の締切が未確定です",
            timing?.confirmed &&
              timing.date < today(now) &&
              "締切を過ぎています",
            entries.some(
              (entry) => entry.contentLimited || entry.sourceStale,
            ) && "本文の未取得部分または古い情報があります",
            sources.some((source) => source.suggestion?.hasReceiptStatement) &&
              "受付・提出済みの可能性があります",
            !/提出する|返信・回答する/.test(timing?.action || "") &&
              "提出・返信が必要な依頼と確定できません",
            (Date.parse(group.latestAt) > now ||
              now - Date.parse(group.latestAt) >= recentMs) &&
              "案内の日時・古さを確認してください",
          ]
            .filter(Boolean)
            .join(" ／ ") || "担当・依頼・日時・本文範囲の確認が必要",
    });
  }
  return result;
}
export async function driveTaskCandidates(sources, now = Date.now(), registered = new Set()) {
  const groups = new Map();
  for (const source of sources)
    for (const fact of source.facts || []) {
      if (!fact.taskKey) continue;
      const key = fact.taskKey.normalize("NFKC").toLowerCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ source, fact });
    }
  const result = [];
  for (const [key, entries] of groups) {
    entries.sort(
      (a, b) =>
        (b.fact.date || "").localeCompare(a.fact.date || "") ||
        Number(b.fact.kind === "next" && b.fact.personal) - Number(a.fact.kind === "next" && a.fact.personal) ||
        factIdentity(a.source, a.fact).localeCompare(
          factIdentity(b.source, b.fact),
        ),
    );
    const { source, fact } = entries[0];
    if (fact.kind !== "next" || !fact.personal) {
      const id=await candidateDigest("drive:"+key);
      if(registered.has(id))result.push({id,kind:"drive",title:fact.text.slice(0,180),sourceName:source.name,
        sourceUrl:"https://drive.google.com/file/d/"+encodeURIComponent(source.id)+"/view",
        sourceVersion:await candidateDigest(factIdentity(source,fact)),evidence:fact.text.slice(0,300),
        due:null,ready:false,registrationBlocked:true,stopSignal:true,reason:"担当変更・完了などの可能性。元資料を確認してください"});
      continue;
    }
    const conflicting = entries.some(
      (item) =>
        item.fact.date === fact.date &&
        (item.fact.kind !== fact.kind || item.fact.personal !== fact.personal || (item.fact.due || null) !== (fact.due || null)),
    );
    const ready =
      source.status === "read" &&
      !sources.some(
        (item) =>
          item.status !== "read" ||
          (item.checks || []).some(
            (check) =>
              check.scope !== "task" ||
              typeof check.taskKey !== "string" ||
              check.taskKey.normalize("NFKC").toLowerCase() === key,
          ),
      ) &&
      !conflicting &&
      fact.date &&
      fact.date <= today(now) &&
      Date.parse(fact.date) >= now - recentMs &&
      (!fact.due || fact.due >= today(now)) &&
      !/候補|未定|もし|場合|検討|キャンセル|取消/.test(fact.text);
    result.push({
      id: await candidateDigest("drive:" + key),
      kind: "drive",
      sourceVersion: await candidateDigest(
        JSON.stringify(
          entries.map((item) => factIdentity(item.source, item.fact)).sort(),
        ),
      ),
      sourceName: source.name || "Drive資料",
      observedDate: fact.date || null,
      title: fact.text.slice(0, 180),
      due: fact.due || null,
      sourceUrl:
        "https://drive.google.com/file/d/" +
        encodeURIComponent(source.id) +
        "/view",
      evidence: (fact.path + " / " + fact.text).slice(0, 300),
      ready: !!ready,
      reason: ready
        ? "最近の資料に本人担当のNext Actionを明記"
        : [
            sources.some((item) => item.status !== "read") &&
              "本文未取得・取得失敗の資料があります",
            sources.some((item) =>
              (item.checks || []).some(
                (check) =>
                  check.scope !== "task" || typeof check.taskKey !== "string",
              ),
            ) && "作業を特定できない確認事項があります",
            sources.some((item) =>
              (item.checks || []).some(
                (check) =>
                  check.scope === "task" &&
                  check.taskKey?.normalize("NFKC").toLowerCase() === key,
              ),
            ) && "同じ作業の確認事項があります",
            conflicting && "同じ日の状態・担当者・期限が食い違っています",
            !fact.date && "記録日が確認できません",
            fact.date > today(now) && "未来の日付の記録です",
            Date.parse(fact.date) < now - recentMs &&
              "記録が7日より前です。現在の状況を確認してください",
            fact.due &&
              fact.due < today(now) &&
              "期限を過ぎています。完了状況を確認してください",
            /候補|未定|もし|場合|検討|キャンセル|取消/.test(fact.text) &&
              "実行が確定していない記載です",
          ]
            .filter(Boolean)
            .join(" ／ ") || "資料の担当・実施状況の確認が必要",
    });
  }
  return result;
}
export async function collectTaskCandidates(
  env,
  storage,
  config,
  now = Date.now(),
  send = fetch,
) {
  const home = await agendaHome(storage, now);
  const cache = await storage.get("drive:cache");
  const catalog = reportSourceCatalog(cache);
  const selected =
    cache?.scope === config.driveScope
      ? catalog.filter(
          (source) =>
            config.driveMode === "all" || config.sourceIds.includes(source.id),
        )
      : [];
  const scan =
    config.driveMode === "all" && cache?.scope === config.driveScope
      ? await scanAutomationDrive(storage, config, catalog, now, (files) =>
          readProgressSources(env, storage, files, reporterNames(config), send),
        )
      : null;
  const sources = scan
    ? scan.sources
    : config.sourceIds.length
      ? await readProgressSources(
          env,
          storage,
          selected,
          reporterNames(config),
          send,
        )
      : [];
  const driveReady =
    !cache?.error &&
    now - Date.parse(cache?.lastSuccess) <= 90 * 60_000 &&
    (config.driveMode === "all"
      ? !!scan?.complete
      : selected.length === config.sourceIds.length);
  const registered = new Set([...(await storage.list({prefix:"automation:registration:"+config.project+":"})).values()].map(record=>record.candidateId));
  const drive = await driveTaskCandidates(sources, now, registered);
  if (!driveReady)
    for (const item of drive) {
      item.ready = false;
      item.reason =
        "Driveの未取得資料、取得失敗、または取得情報の古さを確認しています";
    }
  return {
    candidates: [
      ...(await mailTaskCandidates(home, config.accountIds, now)),
      ...drive,
      ...(await kitTaskCandidates(env,storage,config.kitEnabled,now)),
    ],
    diagnostics: scan?.diagnostics || [],
    progress: scan?.progress || null,
    notice: [
      scan?.notice || "",
      !home.complete
        ? "メールは保存済み重要案件の範囲です。全メールを調査した結果ではありません。"
        : "",
      !driveReady && (config.sourceIds.length || config.driveMode === "all")
        ? "Driveの対象資料を取得し終えるまで、Drive由来の自動登録を停止します。取得失敗・古い取得情報も停止対象です。"
        : "",
      ...sources
        .flatMap((source) => source.checks || [])
        .map(
          () =>
            "資料に読取範囲・書式・日付などの確認事項があります。資料別の理由を確認してください。",
        ),
    ]
      .filter((value, index, all) => value && all.indexOf(value) === index)
      .slice(0, 10),
  };
}
