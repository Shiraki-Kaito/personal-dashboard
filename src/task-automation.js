import { InputError } from "./sync.js";
import {registrationToken} from './task-token.js';
import {registerTaskCandidate} from './life-migration.js';
import { kitView } from "./kit-ingest.js";
import { validReporterAliases } from "./automation-names.js";
import { projectsFrom, catalog } from "./catalog.js";
import { transport, projectSettings } from "./github.js";
import {
  candidateVersion,
  reviewCandidate,
  reviewKey,
  saveCandidateReview,
} from "./automation-review.js";
import { initializeReviewedFields, followDeadline } from "./automation-fields.js";
import { connectionView } from "./automation-connection.js";
import { displayAccounts } from "./agenda-labels.js";
import { reportSourceCatalog } from "./progress-sources.js";
import { collectTaskCandidates } from "./task-sources.js";
import {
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
    await registrationToken(env, storage, now, send);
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
export async function automationView(env, storage, request = null) {
  const config = await storage.get(configKey);
  const drive = await storage.get("drive:cache");
  const sourceCatalog = reportSourceCatalog(drive);
  let reviewOptions = [],
    reviewOptionsError = null;
  const project = projectsFrom(env.PROJECT_CONFIG).find(
    (item) => item.project === config?.project,
  );
  if (request && project) {
    try {
      reviewOptions = (await projectSettings(project, request)).options || [];
    } catch {
      reviewOptionsError =
        "GitHubの状態一覧を取得できません。登録確認は再取得後に行ってください";
    }
  }
  const run = await storage.get("automation:run");
  if (run && config)
    run.candidates = await Promise.all(
      (run.candidates || []).map(async (candidate) => {
        const original = candidate.originalCandidate || candidate;
        const reviewed = await reviewCandidate(
          original,
          await storage.get(reviewKey(config.project, candidate.id)),
          config,
        );
        return {
          ...candidate,
          ...reviewed,
          originalCandidate: original,
          reason:
            candidate.itemId ||
            [
              "unknown",
              "conflict",
              "duplicate-review",
              "source-changed",
            ].includes(candidate.phase)
              ? candidate.reason
              : reviewed.reason,
          phase:
            reviewed.held ? "held" : reviewed.linkedItem ? "linked" :
            reviewed.excluded ? "excluded" : candidate.phase==="linked" || (candidate.phase==="held" && !candidate.itemId) ? "review" :
            candidate.itemId ||
            [
              "unknown",
              "conflict",
              "duplicate-review",
              "source-changed",
            ].includes(candidate.phase)
              ? candidate.phase
              : reviewed.excluded
                ? "excluded"
                : reviewed.reviewChanged
                  ? "review"
                  : reviewed.humanConfirmed
                    ? "approved"
                    : ["excluded", "approved"].includes(candidate.phase)
                      ? "review"
                      : candidate.phase,
        };
      }),
    );
  return {
    connection: await connectionView(storage),
    kit: await kitView(env, storage),
    history: (await storage.get("automation:history")) || [],
    savedReviews: [
      ...(
        await storage.list({
          prefix: "automation:review:" + config?.project + ":",
          limit: maximumRecords + 1,
        })
      ).values(),
    ].reduce((counts, review) => {
      counts[review.decision] = (counts[review.decision] || 0) + 1;
      return counts;
    }, {}),
    reviewOptions,
    reviewOptionsError,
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
    run: run || null,
  };
}
export async function saveAutomationReview(env, storage, input, request) {
  const config = await storage.get(configKey);
  const project = projectsFrom(env.PROJECT_CONFIG).find(
    (item) => item.project === config?.project && item.mode === "production",
  );
  if (!project) throw new InputError("登録先Projectを再確認してください");
  if(input.decision==="link"){
    const run=await storage.get("automation:run");
    const row=run?.candidates.find(c=>c.id===input.id);
    const expected=row?.duplicates?.find(item=>item.id===input.linkedItem);
    if(!expected)throw new InputError("重複候補を再取得してください");
    const live=await registrationInventory(project.project,request);
    if(!live.some(item=>item.id===expected.id && !item.isArchived && item.content?.title===expected.title))
      throw new InputError("候補の変更・消失を検出しました");
  }
  const settings =
    input.decision === "accept"
      ? await projectSettings(project, request)
      : { options: [] };
  await saveCandidateReview(storage, input, settings.options || []);
}
export async function saveAutomation(env, storage, input, request) {
  const view = await automationView(env, storage);
  const value = input.config;
  const lifeConfig = await storage.get('life:config');
  if(lifeConfig?.issuePrimary && value?.project !== lifeConfig.projectId)throw new InputError('lifeの登録先Projectは変更できません');
  if (
    !value ||
    ![undefined, true, false].includes(value.kitEnabled) ||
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
      !value.kitEnabled &&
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
    kitEnabled: value.kitEnabled === true,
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
  const stats = {
    at: now,
    scheduled: !force,
    registrationsAttempted: 0,
    retriesAttempted: 0,
    retriesResolved: 0,
    fieldsAttempted: 0,
    fieldsCompleted: 0,
  };
  try {
    const token = await registrationToken(env, storage, now, send);
    const lifeConfig = await storage.get('life:config');
    if(lifeConfig?.issuePrimary && lifeConfig.projectId !== config.project)throw new InputError('lifeと自動登録先Projectが一致しません');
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
    let fieldAttempts = 0;
    const attemptedFields = new Set();
    const api = request || transport(token);
    // 固定の先頭100件や確認待ち5件で後続が永久に止まらないよう、次回の開始点を保存する。
    const offset =
      run.nextCandidateOffset % Math.max(1, result.candidates.length);
    const ordered = [
      ...result.candidates.slice(offset),
      ...result.candidates.slice(0, offset),
    ];
    let visited = 0;
    for (const originalCandidate of ordered.slice(0, maximumCandidates)) {
      if (processed >= candidateBudget) break;
      visited++;
      const candidate = {
        ...(await reviewCandidate(
          originalCandidate,
          await storage.get(reviewKey(config.project, originalCandidate.id)),
          config,
        )),
        originalCandidate,
      };
      let phase = "review",
        itemId = null;
      const existing = entries.get(
        "automation:registration:" + config.project + ":" + candidate.id,
      );
      if (candidate.held && !existing) phase="held";
      else if (candidate.linkedItem && !existing) { phase="linked"; itemId=candidate.linkedItem; }
      else if (candidate.excluded && !existing) phase = "excluded";
      else if (existing?.phase === "confirmed" && !(existing.destination === 'life' && !existing.issueUrl)) {
        phase =
          existing.title === candidate.title &&
          existing.body === registrationBody(candidate, existing.operationId)
            ? "confirmed"
            : "source-changed";
        itemId = existing.itemId;
        const job=await storage.get("automation:fields:"+config.project+":"+candidate.id);
        if (phase==="source-changed" || candidate.registrationBlocked || candidate.stopSignal ||
            (job?.appliedVersion && job.appliedVersion!==candidate.version)) {
          phase=await followDeadline(storage,{...configProject,revision:config.revision},candidate,existing,api,fieldAttempts<maximumRegistrations);
          if(candidate.followAttempt){
            fieldAttempts++;
            stats.fieldsAttempted++;
            if(phase==="due-updated")stats.fieldsCompleted++;
          }
        }
      } else if (
        ((candidate.ready && !candidate.registrationBlocked) || existing) &&
        processed < maximumRegistrations
      ) {
        if (!existing && entries.size + processed >= maximumRecords) {
          phase = "queued";
          run.candidates.push({ ...candidate, phase, itemId });
          continue;
        }
        if (existing) stats.retriesAttempted++;
        else stats.registrationsAttempted++;
        const registered = await registerTaskCandidate(
          storage,
          configProject,
          candidate,
          api,
          now,
        );
        phase = registered.phase;
        if(registered.duplicates) candidate.duplicates=registered.duplicates;
        if (existing && phase === "confirmed") stats.retriesResolved++;
        itemId = registered.itemId || null;
        processed++;
      } else if (candidate.ready) phase = "queued";
      const lifeRegistration = await storage.get('automation:registration:' + config.project + ':' + candidate.id);
      if (
        !existing && (candidate.humanConfirmed || lifeRegistration?.destination === 'life') &&
        phase === "confirmed" &&
        itemId &&
        (
          await storage.get(
            "automation:fields:" + config.project + ":" + candidate.id,
          )
        )?.step !== 2
      ) {
        const fields =
          fieldAttempts < maximumRegistrations
            ? await initializeReviewedFields(
                storage,
                configProject,
                {...candidate,status:candidate.status ?? null,due:candidate.due ?? null},
                itemId,
                api,
              )
            : { complete: false, reason: "次回の状態・期限照合を待っています" };
        fieldAttempts++;
        if (fieldAttempts <= maximumRegistrations) stats.fieldsAttempted++;
        if (fields.complete) stats.fieldsCompleted++;
        attemptedFields.add(candidate.id);
        if (!fields.complete) {
          phase = "fields-pending";
          candidate.reason =
            "タスク作成は照合済み。状態・期限は未確定：" + fields.reason;
        }
      }
      run.candidates.push({ ...candidate, phase, itemId });
    }
    // 元情報が一覧外でも、作成済みタスクの未完了な状態・期限反映は残す。
    const fieldJobs = await storage.list({
      prefix: "automation:fields:" + config.project + ":",
      limit: maximumRecords + 1,
    });
    for (const job of fieldJobs.values()) {
      const current = run.candidates.find(
        (item) => item.id === job.candidate.id,
      );
      if (
        job.step === 2 ||
        current?.reviewChanged ||
        ["source-changed","held","kept","conflict"].includes(current?.phase) ||
        attemptedFields.has(job.candidate.id) ||
        fieldAttempts >= maximumRegistrations
      )
        continue;
      const decision = await storage.get(
        reviewKey(config.project, job.candidate.id),
      );
      if (job.candidate.humanConfirmed && (
        decision?.decision !== "accept" ||
        decision.revision !== job.candidate.reviewRevision ||
        decision.configRevision !== config.revision
      ))
        continue;
      const outcome = await initializeReviewedFields(
        storage,
        configProject,
        job.candidate,
        job.itemId,
        api,
      );
      fieldAttempts++;
      stats.fieldsAttempted++;
      if (outcome.complete) stats.fieldsCompleted++;
      if (!run.candidates.some((item) => item.id === job.candidate.id))
        run.candidates.push({
          ...job.candidate,
          itemId: job.itemId,
          phase: outcome.complete ? "confirmed" : "fields-pending",
          reason: outcome.complete
            ? "以前の登録と状態・期限を照合しました"
            : "作成済みタスクの状態・期限を再照合中：" + outcome.reason,
        });
    }
    run.nextCandidateOffset =
      (offset + visited) % Math.max(1, result.candidates.length);
    // 元メールが一覧外でも結果不明の作成を照合できるよう残す。
    for (const record of orphanRecords) {
      if (processed >= maximumRegistrations) break;
      stats.retriesAttempted++;
      const registered = await registerTaskCandidate(
        storage,
        configProject,
        { id: record.candidateId },
        api,
        now,
      );
      processed++;
      if (registered.phase === "confirmed") stats.retriesResolved++;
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
    if (processed || fieldAttempts) {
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
  const history = (await storage.get("automation:history")) || [];
  await storage.put(
    "automation:history",
    [
      ...history,
      {
        ...stats,
        failed: !!run.error,
        phases: run.candidates.reduce((counts, item) => {
          counts[item.phase] = (counts[item.phase] || 0) + 1;
          return counts;
        }, {}),
      },
    ].slice(-48),
  );
  return run;
}


// 画面の判断は元情報の版にだけ結び付ける。書き込みは次回の再取得後に行う。
export async function saveSourceChoice(storage,input) {
  const config=await storage.get(configKey);
  const run=await storage.get("automation:run");
  const item=run?.candidates?.find(row=>row.id===input.id);
  if(!config?.enabled || config.revision!==input.configRevision ||
      run?.configRevision!==config.revision || !item?.itemId ||
      !["source-changed","held","kept","apply-pending"].includes(item.phase) ||
      !["keep","hold","apply"].includes(input.choice) ||
      (input.choice==="apply" && !item.canApply) ||
      input.version!==await candidateVersion(item.originalCandidate || item))
    throw new InputError("元情報と最新の判断を再確認してください");
  const suffix=config.project+":"+item.id;
  const record=await storage.get("automation:registration:"+suffix);
  const key="automation:change:"+suffix;
  const previous=await storage.get(key);
  if(record?.phase!=="confirmed" || record.itemId!==item.itemId ||
      (previous?.revision||null)!==(input.changeRevision||null))
    throw new InputError("登録先または保存済み判断が変わりました");
  const revision=crypto.randomUUID();
  await storage.put(key,{itemId:item.itemId,version:input.version,choice:input.choice,
    configRevision:config.revision,revision});
  item.changeRevision=revision;
  item.phase={keep:"kept",hold:"held",apply:"apply-pending"}[input.choice];
  await storage.put("automation:run",run);
}
