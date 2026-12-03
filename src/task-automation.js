import { InputError } from "./sync.js";
import { validReporterAliases } from "./automation-names.js";
import { projectsFrom, catalog } from "./catalog.js";
import { transport } from "./github.js";
import { automationToken, connectionView } from "./automation-connection.js";
import { displayAccounts } from "./agenda-labels.js";
import { reportSourceCatalog } from "./progress-sources.js";
import { collectTaskCandidates } from "./task-sources.js";
import {
  registerCandidate,
  registrationInventory,
  registrationBody,
} from "./task-registration.js";
const configKey = "automation:config";
const maximumCandidates = 100;
const maximumRegistrations = 5;
const maximumRecords = 1000;
const intervalMs = 60 * 60_000;
const scanContinuationDelayMs = 60_000;
const maximumContinuationBatches = 67; // 200資料を3件ずつ一巡する上限。増減が続いても無制限に回さない。
function nextScanAt(result, config, now, batches) {
  return config.driveMode === "all" &&
    result.progress?.checked < result.progress?.total &&
    batches < maximumContinuationBatches
    ? now + scanContinuationDelayMs
    : null;
}

// 続きの取得ではGitHubを作成・更新しない。登録は毎時実行または本人の実行に限定する。
export async function continueAutomationScan(
  env,
  storage,
  { now = Date.now(), collect = collectTaskCandidates, send = fetch } = {},
) {
  const config = await storage.get(configKey);
  const run = await storage.get("automation:run");
  if (
    !config?.enabled ||
    config.driveMode !== "all" ||
    run?.configRevision !== config.revision ||
    !run?.nextScanAt ||
    run.nextScanAt > now
  )
    return null;
  const updated = {
    ...run,
    nextScanAt: null,
    lastScanAttempt: now,
    continuationBatches: (run.continuationBatches || 0) + 1,
  };
  await storage.put("automation:run", updated);
  try {
    await automationToken(env, storage, now, send);
    const result = await collect(env, storage, config, now);
    updated.progress = result.progress || null;
    updated.diagnostics = result.diagnostics || [];
    updated.notice = [
      ...result.notice,
      "続きの取得は読み取り専用です。新しい候補の登録判定は次の毎時処理または「今すぐ調査・登録」で行います。",
    ];
    updated.lastScanSuccess = now;
    updated.nextScanAt = nextScanAt(
      result,
      config,
      now,
      updated.continuationBatches,
    );
  } catch {
    updated.error =
      "Driveの継続調査に失敗しました。保存済みの調査を保持し、次の毎時処理または手動実行で再試行します";
  }
  await storage.put("automation:run", updated);
  return updated;
}
export async function stopAutomation(storage) {
  const config = await storage.get(configKey);
  if (config)
    await storage.put(configKey, {
      ...config,
      enabled: false,
      revision: crypto.randomUUID(),
    });
}
export async function automationView(env, storage) {
  const config = await storage.get(configKey);
  const drive = await storage.get("drive:cache");
  const sourceCatalog = reportSourceCatalog(drive);
  return {
    connection: await connectionView(storage),
    config: config || {
      revision: null,
      enabled: false,
      project: "",
      accountIds: [],
      sourceIds: [],
      driveMode: "selected",
      reporter: "",
      reporterAliases: [],
      driveScope: drive?.scope || null,
    },
    projects: projectsFrom(env.PROJECT_CONFIG).filter(
      (item) => item.mode === "production",
    ),
    accounts: (await displayAccounts(storage))
      .filter((item) => !item.disconnectedAt)
      .map(({ id, label, email }) => ({ id, label: label || email })),
    sources: sourceCatalog.filter((item) => item.supported),
    unsupportedSources: sourceCatalog
      .filter((item) => !item.supported)
      .map(({ id, name, folder, mimeType }) => ({
        id,
        name,
        folder,
        mimeType,
      })),
    run: (await storage.get("automation:run")) || null,
  };
}
export async function saveAutomation(env, storage, input, request) {
  const view = await automationView(env, storage);
  const value = input.config;
  if (
    !value ||
    typeof value.enabled !== "boolean" ||
    value.revision !== view.config.revision ||
    !view.projects.some((project) => project.project === value.project) ||
    !Array.isArray(value.accountIds) ||
    value.accountIds.length > 20 ||
    new Set(value.accountIds).size !== value.accountIds.length ||
    value.accountIds.some(
      (id) => !view.accounts.some((item) => item.id === id),
    ) ||
    ![undefined, "selected", "all"].includes(value.driveMode) ||
    !Array.isArray(value.sourceIds) ||
    value.sourceIds.length > 3 ||
    new Set(value.sourceIds).size !== value.sourceIds.length ||
    value.sourceIds.some(
      (id) => !view.sources.some((item) => item.id === id),
    ) ||
    typeof value.reporter !== "string" ||
    !validReporterAliases(value.reporterAliases) ||
    value.reporter.length > 40 ||
    /[\u0000-\u001f]/.test(value.reporter) ||
    ((value.sourceIds.length || value.driveMode === "all") &&
      !value.reporter.trim()) ||
    (!value.sourceIds.length &&
      !value.accountIds.length &&
      value.driveMode !== "all")
  )
    throw new InputError(
      "登録先・取得対象・本人表記・設定版を確認してください",
    );
  await registrationInventory(value.project, request);
  const drive = await storage.get("drive:cache");
  await storage.put(configKey, {
    project: value.project,
    enabled: value.enabled,
    accountIds: value.accountIds,
    sourceIds: value.driveMode === "all" ? [] : value.sourceIds,
    driveMode: value.driveMode || "selected",
    reporter: value.reporter.trim(),
    reporterAliases: (value.reporterAliases || []).map((name) => name.trim()),
    driveScope: drive?.scope || null,
    revision: crypto.randomUUID(),
  });
  return automationView(env, storage);
}
export async function runTaskAutomation(
  env,
  storage,
  {
    force = false,
    now = Date.now(),
    request = null,
    collect = collectTaskCandidates,
    send = fetch,
  } = {},
) {
  const config = await storage.get(configKey);
  if (!config?.enabled) return;
  const last = await storage.get("automation:run");
  if (force && last?.lastAttempt && now - last.lastAttempt < 60_000)
    return last;
  // 手動実行と定期実行を分ける。Cronの秒単位の揺れで次の時間帯を飛ばさない。
  if (
    !force &&
    last?.lastScheduledAttempt &&
    Math.floor(now / intervalMs) <=
      Math.floor(last.lastScheduledAttempt / intervalMs)
  )
    return;
  const run = {
    configRevision: config.revision,
    nextScanAt: null,
    continuationBatches: 0,
    lastAttempt: now,
    lastScheduledAttempt: force ? last?.lastScheduledAttempt || null : now,
    lastScheduledSuccess: last?.lastScheduledSuccess || null,
    lastSuccess: last?.lastSuccess || null,
    candidates: [],
    notice: [],
    error: null,
    nextCandidateOffset: last?.nextCandidateOffset || 0,
  };
  await storage.put("automation:run", run);
  try {
    const token = await automationToken(env, storage, now, send);
    const configProject = projectsFrom(env.PROJECT_CONFIG).find(
      (item) => item.project === config.project && item.mode === "production",
    );
    if (!configProject)
      throw new InputError("登録先Projectの設定が変更されています");
    const entries = await storage.list({
      prefix: "automation:registration:",
      limit: maximumRecords + 1,
    });
    if (entries.size >= maximumRecords)
      throw new InputError(
        "登録履歴1000件の上限です。履歴を消さず運用を確認してください",
      );
    const result = await collect(env, storage, config, now);
    run.notice = result.notice;
    run.diagnostics = result.diagnostics || [];
    run.progress = result.progress || null;
    run.nextScanAt = nextScanAt(result, config, now, 0);
    if (result.candidates.length > maximumCandidates)
      run.notice.push(
        "候補100件の上限を超えています。残りは次回以降の確認が必要です。",
      );
    const currentIds = new Set(
      result.candidates.map((candidate) => candidate.id),
    );
    const orphanRecords = [...entries.values()]
      .filter(
        (record) =>
          record.project === config.project &&
          record.phase !== "confirmed" &&
          !currentIds.has(record.candidateId),
      )
      .sort(
        (a, b) =>
          (a.lastCheckedAt || a.createdAt || 0) -
          (b.lastCheckedAt || b.createdAt || 0),
      );
    const candidateBudget =
      maximumRegistrations - (orphanRecords.length ? 1 : 0);
    let processed = 0;
    const api = request || transport(token);
    // 固定の先頭100件や確認待ち5件で後続が永久に止まらないよう、次回の開始点を保存する。
    const offset =
      run.nextCandidateOffset % Math.max(1, result.candidates.length);
    const ordered = [
      ...result.candidates.slice(offset),
      ...result.candidates.slice(0, offset),
    ];
    let visited = 0;
    for (const candidate of ordered.slice(0, maximumCandidates)) {
      if (processed >= candidateBudget) break;
      visited++;
      let phase = "review",
        itemId = null;
      const existing = entries.get(
        "automation:registration:" + config.project + ":" + candidate.id,
      );
      if (existing?.phase === "confirmed") {
        phase =
          existing.title === candidate.title &&
          existing.body === registrationBody(candidate, existing.operationId)
            ? "confirmed"
            : "source-changed";
        itemId = existing.itemId;
      } else if (
        (candidate.ready || existing) &&
        processed < maximumRegistrations
      ) {
        if (!existing && entries.size + processed >= maximumRecords) {
          phase = "queued";
          run.candidates.push({ ...candidate, phase, itemId });
          continue;
        }
        const registered = await registerCandidate(
          storage,
          config.project,
          candidate,
          api,
          now,
        );
        phase = registered.phase;
        itemId = registered.itemId || null;
        processed++;
      } else if (candidate.ready) phase = "queued";
      run.candidates.push({ ...candidate, phase, itemId });
    }
    run.nextCandidateOffset =
      (offset + visited) % Math.max(1, result.candidates.length);
    // 元メールが一覧外でも結果不明の作成を照合できるよう残す。
    for (const record of orphanRecords) {
      if (processed >= maximumRegistrations) break;
      const registered = await registerCandidate(
        storage,
        config.project,
        { id: record.candidateId },
        api,
        now,
      );
      processed++;
      run.candidates.push({
        id: record.candidateId,
        title: record.title,
        phase: registered.phase,
        itemId: registered.itemId || null,
        reason: "元情報は今回の取得一覧外です。以前の登録結果のみ照合しました",
      });
    }
    if (visited < result.candidates.length)
      run.notice.push("今回未確認の候補があります。次回は続きから調査します。");
    if (processed) {
      const refreshed = await catalog(configProject, api, storage, true);
      if (refreshed.error)
        run.notice.push(
          "登録後のProject一覧取得に失敗しました。タスク画面で再取得してください。",
        );
    }
    run.lastSuccess = now;
    if (!force) run.lastScheduledSuccess = now;
  } catch (error) {
    run.nextScanAt = null;
    run.error =
      error instanceof InputError
        ? error.message
        : "取得またはGitHub反映の照合に失敗しました。次回は登録済みか確認してから進めます";
  }
  await storage.put("automation:run", run);
  return run;
}
