import { ownerId, RemoteError } from "./github.js";
const listQuery = `query($project:ID!,$cursor:String) {
  viewer { id }
  node(id:$project) { ... on ProjectV2 {
    id public owner { ... on User { id } }
    items(first:100,after:$cursor) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes { id isArchived content { __typename ... on DraftIssue { id title body } ... on Issue { id title body url state updatedAt } } }
    }
  } }
}`;
const createMutation = `mutation($input:AddProjectV2DraftIssueInput!){addProjectV2DraftIssue(input:$input){projectItem{id}}}`;
const maximumPages = 20;

// 正本の全ページを照合する。clientMutationIdは冪等キーとして扱わない。
export async function registrationInventory(project, request) {
  const items = [],
    ids = new Set(),
    cursors = new Set();
  let cursor = null,
    total = null;
  for (let page = 0; page < maximumPages; page++) {
    const data = await request(listQuery, { project, cursor }, true);
    const node = data.node;
    if (
      data.viewer?.id !== ownerId ||
      node?.id !== project ||
      node.owner?.id !== ownerId ||
      node.public !== false
    )
      throw new RemoteError("本人所有の非公開Projectだけに登録できます");
    const connection = node.items;
    if (
      !Array.isArray(connection?.nodes) ||
      !Number.isInteger(connection.totalCount)
    )
      throw new RemoteError("Project一覧が不完全です");
    total ??= connection.totalCount;
    if (total !== connection.totalCount)
      throw new RemoteError("取得中にProject件数が変わりました");
    for (const item of connection.nodes) {
      if (!item?.id || ids.has(item.id))
        throw new RemoteError("Project一覧が不整合です");
      ids.add(item.id);
      items.push(item);
    }
    if (connection.pageInfo?.hasNextPage === false) {
      if (items.length !== total)
        throw new RemoteError("Project件数が一致しません");
      return items;
    }
    cursor = connection.pageInfo?.endCursor;
    if (!cursor || cursors.has(cursor))
      throw new RemoteError("Projectページ取得が不完全です");
    cursors.add(cursor);
  }
  throw new RemoteError("Project照合の上限を超えました。登録は停止しました");
}
export async function candidateDigest(value) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
export function registrationBody(candidate, operationId) {
  const quote = (text) =>
    text.replace(/[\\`*_{}\[\]<>!#]/g, "\\$&").replaceAll("@", "@\u200b");
  if(candidate.kind==='manual')return [
    '本人がダッシュボードから追加したタスクです。',
    '登録時の案件: '+quote(candidate.group),
    '登録時の期限: '+(candidate.due || 'なし'),
    '現在の期限・状態はProject「タスク」で管理します。案件の表示分類はダッシュボードで変更できます。',
    `<!-- personal-dashboard-source:${candidate.id} -->`,
    `<!-- personal-dashboard-task:${operationId} -->`,
  ].join('\n\n');
  return [
    "ダッシュボードが元情報から抽出した対応事項です。",
    ...(candidate.kind==='kit' ? [`提出締切（時刻付き）: ${candidate.deadlineAt || '未確定'} / Asia/Tokyo。Projectの日付欄とは区別してください。`] : []),
    candidate.due
      ? "期限: " + candidate.due
      : candidate.humanConfirmed
        ? "期限: なし（本人確認済み）"
        : "期限: 元情報で確定できません",
    ...(candidate.humanConfirmed ? ["担当・対応内容は本人確認済みです。"] : []),
    "根拠: " + candidate.sourceUrl,
    "根拠の記載: " + quote(candidate.evidence.slice(0, 300)),
    candidate.humanConfirmed
      ? "本人が確認した状態・期限はProjectフィールドへ反映し、再取得して照合します。"
      : "期限は本文に記録しています。Projectの期限フィールドは必要に応じて編集してください。",
    `<!-- personal-dashboard-source:${candidate.id} -->`,
    `<!-- personal-dashboard-task:${operationId} -->`,
  ].join("\n\n");
}
// 比較にだけ正規化を使い、元のタイトルは変更しない。
function comparableTitle(value) {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
}

export function possibleDuplicate(content,candidate) {
  if (content?.title?.normalize("NFKC").trim() === candidate.title.normalize("NFKC").trim()) return true;
  if (!["mail","drive"].includes(candidate.kind)) return false;
  if (content?.title && comparableTitle(content.title) === comparableTitle(candidate.title)) return true;
  // 案件名が変わっても同じメールは確認待ち。議事録は1資料に複数の作業があり得る。
  return candidate.kind === "mail" && !!candidate.sourceUrl &&
    !!content?.body?.split(/\r?\n/).includes("根拠: " + candidate.sourceUrl);
}

// 呼び出し元のDO直列化が必要。結果不明のcreateは再送せず、照合のみ行う。
export async function registerCandidate(
  storage,
  project,
  candidate,
  request,
  now = Date.now(),
  {destination = 'project'} = {},
) {
  const key = "automation:registration:" + project + ":" + candidate.id;
  let record = await storage.get(key);
  if (record?.phase === "confirmed") return record;
  const inventory = await registrationInventory(project, request);
  if (record) {
    const marker = `<!-- personal-dashboard-task:${record.operationId} -->`;
    const matches = inventory.filter((item) =>
      item.content?.body?.includes(marker),
    );
    if (matches.length === 1) {
      const item = matches[0];
      record = {
        ...record,
        itemId: item.id,
        phase:
          item.isArchived ||
          item.content.title !== record.title ||
          item.content.body !== record.body
            ? "conflict"
            : "confirmed",
        lastCheckedAt: now,
      };
    } else
      record = {
        ...record,
        phase: matches.length > 1 ? "conflict" : "unknown",
        lastCheckedAt: now,
      };
    await storage.put(key, record);
    return record;
  }
  // ローカル履歴の復旧後も、正本に残した元情報IDから作成済みを回収する。
  const sourceMatches = inventory.filter((item) =>
    item.content?.body?.includes(
      `<!-- personal-dashboard-source:${candidate.id} -->`,
    ),
  );
  if (sourceMatches.length) {
    const item = sourceMatches[0];
    const operationId =
      item.content.body.match(
        /<!-- personal-dashboard-task:([a-f0-9-]{36}) -->/,
      )?.[1] || crypto.randomUUID();
    record = {
      operationId,
      candidateId: candidate.id,
      project,
      title: item.content.title,
      body: item.content.body,
      itemId: item.id,
      createdAt: now,
      lastCheckedAt: now,
      phase:
        sourceMatches.length === 1 &&
        !item.isArchived &&
        item.content.title === candidate.title &&
        item.content.body === registrationBody(candidate, operationId)
          ? "confirmed"
          : "conflict",
    };
    await storage.put(key, record);
    return record;
  }
  // 別件としての明示確認後も同名や元ID一致は再作成しない。
  const duplicates=inventory.filter(item=>possibleDuplicate(item.content,candidate) &&
    !(candidate.separate && candidate.humanConfirmed && candidate.kind==="mail" &&
      item.content?.title && comparableTitle(item.content.title)!==comparableTitle(candidate.title)));
  if(duplicates.length) return {phase:"duplicate-review",
    duplicates:duplicates.filter(item=>!item.isArchived && item.content?.title)
      .slice(0,5).map(item=>({id:item.id,title:item.content.title.slice(0,180)}))};
  const operationId = crypto.randomUUID();
  record = {
    operationId,
    destination,
    candidateId: candidate.id,
    project,
    title: candidate.title,
    body: registrationBody(candidate, operationId),
    phase: "unknown",
    createdAt: now,
  };
  await storage.put(key, record);
  try {
    await request(
      createMutation,
      {
        input: {
          projectId: project,
          title: record.title,
          body: record.body,
          clientMutationId: operationId,
        },
      },
      false,
    );
  } catch {
    /* 成否不明を保存済み。再送せず読取で確認する。 */
  }
  return registerCandidate(storage, project, candidate, request, now);
}
