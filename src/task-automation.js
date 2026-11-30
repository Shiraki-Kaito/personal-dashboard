import { InputError } from "./sync.js";
import { projectsFrom, catalog } from "./catalog.js";
import { ownerId, transport } from "./github.js";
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
  return {
    config: config || {
      revision: null,
      enabled: false,
      project: "",
      accountIds: [],
      sourceIds: [],
      reporter: "",
      driveScope: drive?.scope || null,
    },
    projects: projectsFrom(env.PROJECT_CONFIG).filter(
      (item) => item.mode === "production",
    ),
    accounts: (await displayAccounts(storage))
      .filter((item) => !item.disconnectedAt)
      .map(({ id, label, email }) => ({ id, label: label || email })),
    sources: reportSourceCatalog(drive).filter((item) => item.supported),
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
    !Array.isArray(value.sourceIds) ||
    value.sourceIds.length > 3 ||
    new Set(value.sourceIds).size !== value.sourceIds.length ||
    value.sourceIds.some(
      (id) => !view.sources.some((item) => item.id === id),
    ) ||
    typeof value.reporter !== "string" ||
    value.reporter.length > 40 ||
    /[\u0000-\u001f]/.test(value.reporter) ||
    (value.sourceIds.length && !value.reporter.trim()) ||
    (!value.sourceIds.length && !value.accountIds.length)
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
    sourceIds: value.sourceIds,
    reporter: value.reporter.trim(),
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
  } = {},
) {
  const config = await storage.get(configKey);
  if (!config?.enabled) return;
  const last = await storage.get("automation:run");
  if (force && last?.lastAttempt && now - last.lastAttempt < 60_000)
    return last;
  if (!force && last?.lastAttempt && now - last.lastAttempt < intervalMs)
    return;
  const session = await storage.get("session");
  const run = {
    lastAttempt: now,
    lastSuccess: last?.lastSuccess || null,
    candidates: [],
    notice: [],
    error: null,
  };
  await storage.put("automation:run", run);
  try {
    if (
      !session ||
      session.owner !== ownerId ||
      session.expires <= now ||
      (session.generation || "1") !== (env.SESSION_GENERATION || "1")
    )
      throw new InputError(
        "GitHubへの再ログインが必要です。自動登録を停止しています",
      );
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
    if (result.candidates.length > maximumCandidates)
      run.notice.push(
        "候補100件の上限を超えています。残りは次回以降の確認が必要です。",
      );
    let processed = 0;
    const api = request || transport(session.token);
    for (const candidate of result.candidates.slice(0, maximumCandidates)) {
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
    // 元メールが一覧外でも結果不明の作成を照合できるよう残す。
    for (const record of entries.values()) {
      if (
        record.project !== config.project ||
        record.phase === "confirmed" ||
        run.candidates.some((item) => item.id === record.candidateId)
      )
        continue;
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
    if (processed) {
      const refreshed = await catalog(configProject, api, storage, true);
      if (refreshed.error)
        run.notice.push(
          "登録後のProject一覧取得に失敗しました。タスク画面で再取得してください。",
        );
    }
    run.lastSuccess = now;
  } catch (error) {
    run.error =
      error instanceof InputError
        ? error.message
        : "取得またはGitHub反映の照合に失敗しました。次回は登録済みか確認してから進めます";
  }
  await storage.put("automation:run", run);
  return run;
}
