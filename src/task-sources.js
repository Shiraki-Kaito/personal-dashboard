import { agendaHome } from "./agenda-home.js";
import {
  reportSourceCatalog,
  readProgressSources,
} from "./progress-sources.js";
import { candidateDigest } from "./task-registration.js";
const dayMs = 86_400_000;
const recentMs = 7 * dayMs;
const today = (now) => new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);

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
    const ready =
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
        : "担当・依頼・日時・本文範囲または最新案内の確認が必要",
    });
  }
  return result;
}
export async function driveTaskCandidates(sources, now = Date.now()) {
  const groups = new Map();
  for (const source of sources)
    for (const fact of source.facts || []) {
      if (!fact.personal || !fact.taskKey) continue;
      const key = fact.taskKey;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ source, fact });
    }
  const result = [];
  for (const [key, entries] of groups) {
    entries.sort((a, b) =>
      (b.fact.date || "").localeCompare(a.fact.date || ""),
    );
    const { source, fact } = entries[0];
    if (fact.kind !== "next") continue;
    const conflicting = entries.some(
      (item) => item.fact.date === fact.date && item.fact.kind !== fact.kind,
    );
    const ready =
      source.status === "read" &&
      !(source.checks || []).length &&
      !conflicting &&
      fact.date &&
      fact.date <= today(now) &&
      Date.parse(fact.date) >= now - recentMs &&
      (!fact.due || fact.due >= today(now)) &&
      !/候補|未定|もし|場合|検討|キャンセル|取消/.test(fact.text);
    result.push({
      id: await candidateDigest("drive:" + key),
      kind: "drive",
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
        : "資料の読み取り範囲・担当・実施状況の確認が必要",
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
      ? catalog.filter((source) => config.sourceIds.includes(source.id))
      : [];
  const sources = config.sourceIds.length
    ? await readProgressSources(env, storage, selected, [config.reporter], send)
    : [];
  const driveReady =
    !cache?.error &&
    now - Date.parse(cache?.lastSuccess) <= 90 * 60_000 &&
    selected.length === config.sourceIds.length;
  const drive = await driveTaskCandidates(sources, now);
  if (!driveReady)
    for (const item of drive) {
      item.ready = false;
      item.reason = "Drive一覧が古いか取得範囲が不完全です";
    }
  return {
    candidates: [
      ...(await mailTaskCandidates(home, config.accountIds, now)),
      ...drive,
    ],
    notice: [
      !home.complete
        ? "メールは保存済み重要案件の範囲です。全メールを調査した結果ではありません。"
        : "",
      !driveReady && config.sourceIds.length
        ? "Driveの取得状態を確認してください。"
        : "",
      ...sources
        .flatMap((source) => source.checks || [])
        .map(
          () =>
            "選択資料の一部を読み取れませんでした。元資料を確認してください。",
        ),
    ]
      .filter(Boolean)
      .slice(0, 10),
  };
}
