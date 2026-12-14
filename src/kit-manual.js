import { InputError } from "./sync.js";
import {registerTaskCandidate} from './life-migration.js';
import { projectsFrom } from "./catalog.js";
import { kitTaskCandidates } from "./kit-sources.js";
import { kitRegistrationPreview } from "./kit-preview.js";
import { candidateDigest, registrationBody, registrationInventory } from "./task-registration.js";
const planKey = "kit:manual-plan";
const planLifetimeMs = 10 * 60_000;
// 本人の明示確認による単件操作だけを扱う。Cron設定・一括登録は変更しない。
export async function manualKit(env, storage, input, request, now = Date.now()) {
  if (!["kit-preview", "kit-register", "kit-reconcile"].includes(input.action)) throw new InputError("操作が不正です");
  const config = await storage.get("automation:config");
  const project = projectsFrom(env.PROJECT_CONFIG).find(p => p.project === config?.project);
  if (!project) throw new InputError("登録先Projectを確認してください");
  if (input.action === "kit-reconcile") {
    if (typeof input.id !== "string" || !/^[a-f0-9]{64}$/.test(input.id)) throw new InputError("登録記録を選択してください");
    const key = "automation:registration:" + project.project + ":" + input.id;
    const record = await storage.get(key);
    if (!record) throw new InputError("登録記録がありません。新規作成は行いません");
    const inventory = await registrationInventory(project.project, request);
    const marker = `<!-- personal-dashboard-task:${record.operationId} -->`;
    const matches = inventory.filter(item => item.content?.body?.includes(marker));
    const item = matches[0];
    const phase = matches.length === 1 && !item.isArchived && item.content.title === record.title && item.content.body === record.body
      ? "confirmed" : matches.length ? "conflict" : "unknown";
    await storage.put(key, { ...record, phase, itemId: item?.id || record.itemId, lastCheckedAt: now });
    return { phase, message: phase === "confirmed" ? "登録済みの内容がGitHubと一致しました。追加作成はしていません。" : "未確認または競合です。追加作成・上書きはしていません。GitHubの元タスクを確認してください。" };
  }
  const state = await storage.get("kit:state");
  const preview = kitRegistrationPreview(state, now);
  const prior = await storage.get(planKey);
  const key = input.action === "kit-preview" ? input.key : prior?.key;
  if (typeof key !== "string" || key.length > 1000) throw new InputError("課題を選択してください");
  const row = state?.cache?.assignments.find(r => JSON.stringify(r.identity) === key);
  if (!row || !preview.candidates.some(r => r.key === key)) throw new InputError("課題の状態・締切・取得状況を再確認してください");
  // 署名済み取込の本人確認操作。無人登録用の識別設定は変更しない。
  const candidates = await kitTaskCandidates({ ...env, KIT_IDENTITY_PROFILE: "native-v1" }, storage, true, now);
  const id = await candidateDigest("kit:" + JSON.stringify([state.source, row.identity.termId, row.identity.courseId, row.identity.assignmentId]));
  const candidate = candidates.find(c => c.id === id);
  if (!candidate?.ready || candidate.registrationBlocked) throw new InputError("取得元または課題の検証が未完了です");
  if (input.action === "kit-preview") {
    const token = crypto.randomUUID();
    await storage.put(planKey, { token, key, project: project.project, version: candidate.sourceVersion, expires: now + planLifetimeMs });
    return { token, title: candidate.title, project: project.title || "タスク", deadline: candidate.deadlineAt,
      body: registrationBody(candidate, "preview").replace(/<!--[^]*?-->/g, "").trim() };
  }
  if (!prior || input.token !== prior.token || prior.project !== project.project || prior.version !== candidate.sourceVersion || now > prior.expires)
    throw new InputError("確認内容が古いか変更されています。もう一度確認してください");
  const ledgerKey = "automation:registration:" + project.project + ":" + candidate.id;
  let record = await storage.get(ledgerKey);
  if (record?.phase === "confirmed") {
    const inventory = await registrationInventory(project.project, request);
    const matches = inventory.filter(item => item.content?.body?.includes(`<!-- personal-dashboard-source:${candidate.id} -->`));
    const item = matches[0];
    const unchanged = matches.length === 1 && item.id === record.itemId && !item.isArchived &&
      item.content.title === candidate.title && item.content.body === registrationBody(candidate, record.operationId);
    record = { ...record, phase: unchanged ? "confirmed" : "conflict", lastCheckedAt: now };
    await storage.put(ledgerKey, record);
  } else {
    record = await registerTaskCandidate(storage, project, candidate, request, now);
  }
  return { phase: record.phase, itemId: record.itemId || null,
    message: record.phase === "confirmed" ? "GitHubへの登録・照合が完了しました（既存の同じ課題は追加しません）。" : "結果未確認または競合です。同じ確認で再照合できます。別のタスクは登録しません。" };
}
