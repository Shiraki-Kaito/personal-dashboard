import { candidateDigest } from "./task-registration.js";
import { kitFreshMs, kitSnapshotUsable } from "./kit-schema.js";
// 本人が指定した登録範囲。自己点検・未知の種別は取得しても登録しない。
export const kitRegistrationTypeAllowed = type => ["レポート課題", "ポートフォリオ"].includes(type);
export const kitDeadlineNeedsReview = (title) =>
  /締[め]?切|〆切|期限|deadline|due\s+date/i.test(title);
export async function kitTaskCandidates(
  env,
  storage,
  enabled,
  now = Date.now(),
) {
  if (!enabled) return [];
  const state = await storage.get("kit:state");
  const cache = state?.cache;
  if (!cache) return [];
  const fresh =
    !state.restored &&
    /^[a-f0-9]{64}$/.test(env.KIT_IMPORT_KEY || "") &&
    state.source === env.KIT_IMPORT_SOURCE &&
    state.last?.runId === cache.runId &&
    kitSnapshotUsable(cache) &&
    now >= Date.parse(cache.collectedAt) &&
    now - Date.parse(cache.collectedAt) <= kitFreshMs;
  const result = [];
  for (const row of cache.assignments) {
    if (!kitRegistrationTypeAllowed(row.type)) continue;
    if (!row.identity) continue; // 可変タイトルのハッシュを恒久IDにはしない。
    // 受付終了の延長と教員指定の締切は同じとは限らない。本文未取得では確定しない。
    const deadlineNeedsReview = kitDeadlineNeedsReview(row.title);
    const identity = [
      state.source,
      row.identity.termId,
      row.identity.courseId,
      row.identity.assignmentId,
    ];
    const ready =
      fresh &&
      env.KIT_IDENTITY_PROFILE === "native-v1" &&
      row.state === "unsubmitted" &&
      !deadlineNeedsReview &&
      !!row.deadline &&
      Date.parse(row.deadline) >= now;
    result.push({
      id: await candidateDigest("kit:" + JSON.stringify(identity)),
      kind: "kit",
      stopSignal: fresh && row.state === "submitted",
      sourceVersion: await candidateDigest(
        JSON.stringify([
          row.course,
          row.title,
          row.type,
          row.startsAt,
          row.deadline,
          row.state,
          row.statusText,
        ]),
      ),
      sourceName: row.course,
      title: `${row.course}：${row.title}`.slice(0, 180),
      due: row.deadline?.slice(0, 10) || null,
      deadlineAt: row.deadline,
      timeZone: "Asia/Tokyo",
      sourceUrl: "https://navi.mars.kanazawa-it.ac.jp/portal/student",
      evidence:
        `${row.title} / ${row.statusText} / 提出受付終了 ${row.deadline || "未確定"}（Asia/Tokyo）`.slice(
          0,
          300,
        ),
      ready,
      registrationBlocked:
        !fresh ||
        env.KIT_IDENTITY_PROFILE !== "native-v1" ||
        row.state !== "unsubmitted",
      reason: !fresh
        ? "KIT取得失敗・部分取得・古い情報・復元後の再取得待ち"
        : env.KIT_IDENTITY_PROFILE !== "native-v1"
          ? "安定した課題IDの実環境検証待ち"
          : row.state !== "unsubmitted"
            ? "提出済みまたは提出状態不明。自動完了・削除は行いません"
            : deadlineNeedsReview
              ? "課題名に締切の指定があります。提出受付終了日時と同じとは限らないため本人確認が必要です"
              : !row.deadline
                ? "締切日時を確認してください"
                : Date.parse(row.deadline) < now
                  ? "締切超過。現在の提出状況を確認してください"
                  : "未提出と確定締切を取得",
    });
  }
  return result;
}
