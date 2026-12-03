import { InputError } from "./sync.js";

const parserVersion = 6; // 状態欄のない対応事項表を作業単位で保留するため再解析する。
const stateKey = "automation:driveScan";
const batchSize = 3;
const maximumSources = 200;
const sourcePrefix = "automation:driveSource:";
// 本文そのものではなく判定用の事実を保存。資料別上限と全体上限を分離する。
const maximumSourceBytes = 256 * 1024;
const maximumTotalBytes = 8 * 1024 * 1024;
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
const retentionMs = 48 * 60 * 60_000;

// 接続済み範囲の資料を分割して読み、全資料の照合が揃うまで登録を止める。
export async function scanAutomationDrive(storage, config, catalog, now, read) {
  const files = catalog.filter((file) => file.supported);
  if (files.length > maximumSources)
    throw new InputError(
      "Drive自動調査は200資料までです。省略して全件扱いにはしません",
    );
  let state = await storage.get(stateKey);
  const saved = await storage.list({
    prefix: sourcePrefix,
    limit: maximumSources + 1,
  });
  if (
    state?.parserVersion !== parserVersion ||
    state?.revision !== config.revision ||
    state?.scope !== config.driveScope
  )
    state = {
      parserVersion,
      revision: config.revision,
      scope: config.driveScope,
      entries: [],
    };
  const current = new Map(files.map((file) => [file.id, file]));
  const entries = new Map(
    (state.entries || []).map((entry) => [entry.source.id, entry]),
  );
  for (const entry of saved.values()) {
    if (
      entry.parserVersion === parserVersion &&
      entry.revision === config.revision &&
      entry.scope === config.driveScope
    )
      entries.set(entry.source.id, entry);
  }
  state.entries = [...entries.values()].filter((entry) => {
    const file = current.get(entry.source.id);
    return (
      file &&
      file.modifiedTime === entry.modifiedTime &&
      file.folder === entry.folder &&
      now >= entry.at &&
      now - entry.at < retentionMs
    );
  });
  const stored = new Map(
    state.entries.map((entry) => [entry.source.id, entry]),
  );
  // 未取得を優先し、失敗資料だけで後続が止まらないよう最終試行順で巡回する。
  const oldestFirst = [...files].sort(
    (a, b) =>
      (stored.get(a.id)?.at ?? 0) - (stored.get(b.id)?.at ?? 0) ||
      a.id.localeCompare(b.id),
  );
  const batch = oldestFirst.slice(0, batchSize);
  // 全資料を一度試した後だけ、失敗の復旧用に最大1枠を確保する。
  // 残りは古い資料の再確認に使い、恒久的な失敗で更新確認を止めない。
  if (files.every((file) => stored.has(file.id))) {
    const failed = oldestFirst.find(
      (file) => stored.get(file.id).source.status !== "read",
    );
    if (failed && !batch.some((file) => file.id === failed.id)) {
      batch[batch.length - 1] = failed;
    }
  }
  const results = await read(batch);
  for (const file of batch) {
    const source = results.find((item) => item.id === file.id);
    if (!source) throw new InputError("Drive資料の取得応答が不足しています");
    let entry = {
      parserVersion,
      revision: config.revision,
      scope: config.driveScope,
      at: now,
      modifiedTime: file.modifiedTime,
      folder: file.folder,
      source: {
        id: source.id,
        status: source.status,
        checks: source.checks || [],
        facts: source.facts || [],
      },
    };
    const totalWithoutEntry = [...stored.values()].reduce(
      (sum, item) => sum + (item.source.id === file.id ? 0 : bytes(item)),
      0,
    );
    if (
      bytes(entry) > maximumSourceBytes ||
      totalWithoutEntry + bytes(entry) > maximumTotalBytes
    ) {
      entry = {
        ...entry,
        source: {
          id: file.id,
          status: "unread",
          facts: [],
          checks: [
            {
              code: "storage_limit",
              sourceId: file.id,
              message:
                "この資料の解析結果が保存容量上限を超えました。省略して判定せず、後続の資料を調査します",
            },
          ],
        },
      };
    }
    stored.set(file.id, entry);
  }
  state.entries = [...stored.values()];
  // 移行・差替え・古い解析キャッシュの整理を一緒に確定する。元資料や登録台帳は削除しない。
  await storage.transaction(async (tx) => {
    for (const entry of state.entries) {
      const key = sourcePrefix + entry.source.id;
      if (!saved.has(key) || stored.get(entry.source.id) !== saved.get(key))
        await tx.put(key, {
          ...entry,
          parserVersion,
          revision: config.revision,
          scope: config.driveScope,
        });
    }
    for (const key of saved.keys())
      if (!stored.has(key.slice(sourcePrefix.length))) await tx.delete(key);
    await tx.put(stateKey, {
      parserVersion,
      revision: config.revision,
      scope: config.driveScope,
      splitStorage: true,
    });
  });
  const sources = state.entries.map((entry) => ({
    ...entry.source,
    name: current.get(entry.source.id)?.name || entry.source.id,
    readAt: entry.at,
  }));
  const readCount = sources.filter((source) => source.status === "read").length;
  const verifiedCount = sources.filter(
    (source) => source.status === "read" && !source.checks.length,
  ).length;
  const diagnostics = sources
    .filter((source) => source.status !== "read" || source.checks.length)
    .map((source) => ({
      id: source.id,
      name: current.get(source.id)?.name || source.id,
      status: source.status,
      sourceUrl:
        "https://drive.google.com/file/d/" +
        encodeURIComponent(source.id) +
        "/view",
      readAt: source.readAt,
      issueCount: source.checks.length,
      blocking:
        source.status !== "read" ||
        source.checks.some((check) => check.scope !== "task"),
      details: source.checks.slice(0, 12).map((check) => ({
        message: check.message,
        heading: check.heading || "",
        task: String(check.taskKey || check.text || "").slice(0, 180),
        scope: check.scope === "task" ? "task" : "source",
      })),
      issues: source.checks.length
        ? [...new Set(source.checks.map((check) => check.message))].slice(0, 3)
        : ["本文の取得失敗。閲覧権限・追加認可・元資料を確認してください"],
    }));
  return {
    sources,
    complete: readCount === files.length,
    diagnostics,
    progress: {
      total: files.length,
      read: readCount,
      checked: sources.length,
      unsupported: catalog.length - files.length,
      sourceErrors: sources.filter((source) => source.status !== "read").length,
    },
    notice: `Drive全体調査：本文取得 ${readCount}/${files.length}資料、確認事項なし ${verifiedCount}資料、未対応形式 ${catalog.length - files.length}件。毎回最大${batchSize}資料を巡回します。未対応形式の本文は調査していません。`,
  };
}
