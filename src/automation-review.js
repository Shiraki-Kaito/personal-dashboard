import { InputError } from "./sync.js";
import { candidateDigest } from "./task-registration.js";

export const reviewPrefix = "automation:review:";
export const maximumReviews = 1000;
const validId = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function reviewKey(project, id) {
  return reviewPrefix + project + ":" + id;
}
export async function candidateVersion(candidate) {
  return candidateDigest(
    JSON.stringify(
      [
        "kind",
        "title",
        "due",
        "sourceUrl",
        "evidence",
        "observedDate",
        "sourceVersion",
      ].map((key) => candidate[key] ?? null),
    ),
  );
}
export async function reviewCandidate(candidate, review, config) {
  const version = await candidateVersion(candidate);
  if (!review) return { ...candidate, version, reviewRevision: null };
  if (candidate.registrationBlocked)
    return {
      ...candidate,
      version,
      ready: false,
      reviewRevision: review.revision,
      reviewChanged: true,
    };
  const current =
    review.version === version && review.configRevision === config.revision;
  if (!current)
    return {
      ...candidate,
      ready: false,
      version,
      reviewRevision: review.revision,
      reviewChanged: true,
      reason:
        "本人確認後に元情報または接続設定が変わりました。変更内容を再確認してください",
    };
  if (["hold","link"].includes(review.decision))
    return {...candidate,version,ready:false,reviewRevision:review.revision,
      held:review.decision==="hold",linkedItem:review.linkedItem,
      reason:review.decision==="hold"?"本人が保留中":"既存のタスクに関連付け済み。追加登録しません"};
  if (review.decision === "ignore")
    return {
      ...candidate,
      ready: false,
      excluded: true,
      version,
      reviewRevision: review.revision,
      reason: "本人が対応不要として保存しました",
    };
  return {
    ...candidate,
    title: review.title,
    due: review.due,
    status: review.status,
    ready: true,
    version,
    reviewRevision: review.revision,
    humanConfirmed: true,
    separate:review.separate===true,
    reason: "本人が担当・未完了・状態・期限を確認しました",
  };
}

// 画面が読んだ候補と判断の版を照合し、保存だけを行う。ここからGitHubへは送信しない。
export async function saveCandidateReview(
  storage,
  input,
  options,
  now = Date.now(),
) {
  const config = await storage.get("automation:config");
  const run = await storage.get("automation:run");
  if (
    !config ||
    !validId(input.id) ||
    input.configRevision !== config.revision ||
    !["accept", "ignore", "reset","hold","link"].includes(input.decision)
  )
    throw new InputError("設定または操作を再取得してください");
  const candidate = (run?.candidates || []).find(
    (item) => item.id === input.id,
  );
  // originalCandidateを保持し、確認後の表示タイトルを次の根拠として再利用しない。
  const original = candidate?.originalCandidate || candidate;
  if (input.decision === "accept" && original?.registrationBlocked)
    throw new InputError(
      "KITの識別・取得状態を検証するまで登録確認は保存できません",
    );
  if (
    !original ||
    run.configRevision !== config.revision ||
    input.version !== (await candidateVersion(original))
  )
    throw new InputError("候補が変わっています。再取得して確認してください");
  const key = reviewKey(config.project, input.id);
  const previous = await storage.get(key);
  if ((input.reviewRevision || null) !== (previous?.revision || null))
    throw new InputError(
      "別の画面で判断が変更されています。再取得してください",
    );
  const registered = await storage.get(
    "automation:registration:" + config.project + ":" + input.id,
  );
  if (registered)
    throw new InputError(
      "登録処理済み・結果不明の記録はここで変更できません。GitHubとの照合後にタスク画面で編集してください",
    );
  const match=candidate.duplicates?.find(item=>item.id===input.linkedItem);
  if(input.decision==="link" && (candidate.phase!=="duplicate-review" || !match || original.kind==="kit"))
    throw new InputError("最新の重複候補から選択してください");
  if(input.separate && (input.decision!=="accept" || candidate.phase!=="duplicate-review" ||
      original.kind==="kit" || input.title?.trim()===original.title))
    throw new InputError("別タスクには区別できる新しい名前が必要です");
  if (input.decision === "reset") {
    await storage.delete(key);
    return;
  }
  const reviews = await storage.list({
    prefix: reviewPrefix,
    limit: maximumReviews + 1,
  });
  if (!previous && reviews.size >= maximumReviews)
    throw new InputError(
      "本人確認の保存上限1000件です。既存の判断は保持しています",
    );
  if (
    input.decision === "accept" &&
    (typeof input.title !== "string" ||
      !input.title.trim() ||
      input.title.length > 180 ||
      /[\u0000-\u001f]/.test(input.title) ||
      !options.some((option) => option.id === input.status) ||
      !(
        input.due === null ||
        (typeof input.due === "string" &&
          /^20\d\d-\d\d-\d\d$/.test(input.due) &&
          Number.isFinite(Date.parse(input.due + "T00:00:00Z")) &&
          new Date(input.due + "T00:00:00Z").toISOString().slice(0, 10) ===
            input.due)
      ))
  )
    throw new InputError("タスク名・状態・期限を確認してください");
  await storage.put(key, {
    project: config.project,
    candidateId: input.id,
    configRevision: config.revision,
    version: input.version,
    revision: crypto.randomUUID(),
    decision: input.decision,
    ...(input.separate?{separate:true}:{}),
    ...(input.decision==="link"?{linkedItem:input.linkedItem}:{}),
    confirmedAt: now,
    ...(input.decision === "accept"
      ? { title: input.title.trim(), status: input.status, due: input.due }
      : {}),
  });
}
