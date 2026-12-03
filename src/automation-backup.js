import { InputError } from "./sync.js";
import { validReporterAliases } from "./automation-names.js";

const registrationPrefix = "automation:registration:";
const maximumRecords = 1000;
const configFields = [
  "project",
  "accountIds",
  "sourceIds",
  "driveMode",
  "reporter",
  "reporterAliases",
  "driveScope",
];
const recordFields = [
  "project",
  "candidateId",
  "operationId",
  "title",
  "body",
  "createdAt",
];
const pick = (value, fields) =>
  Object.fromEntries(fields.map((key) => [key, value[key]]));
const identifier = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
const text = (value, maximum) =>
  typeof value === "string" && value.length <= maximum;
const uniqueIds = (values, maximum) =>
  Array.isArray(values) &&
  values.length <= maximum &&
  values.every(identifier) &&
  new Set(values).size === values.length;
const invalid = () => {
  throw new InputError("自動登録バックアップの形式・接続先が不正です");
};

// 資格情報や実行結果の表示キャッシュを読まず、再照合に必要な記録だけを保存する。
export async function createAutomationBackup(storage, scope) {
  const config = await storage.get("automation:config");
  const records = await storage.list({
    prefix: registrationPrefix,
    limit: maximumRecords + 1,
  });
  if (records.size > maximumRecords)
    throw new InputError("自動登録履歴がバックアップ上限1000件を超えています");
  const backup = {
    config: config ? pick(config, configFields) : null,
    records: [...records.values()].map((record) => pick(record, recordFields)),
  };
  automationRestoreEntries(backup, scope);
  return backup;
}

// 復元で認可・有効化は戻さない。登録済みという判断も引き継がず、正本との照合を要求する。
export function automationRestoreEntries(value, scope) {
  if (
    !value ||
    !Array.isArray(value.records) ||
    value.records.length > maximumRecords
  )
    invalid();
  const entries = new Map();
  const projectExists = (project) =>
    identifier(project) &&
    scope.projects.some((item) => item.project === project);
  if (value.config !== null) {
    const config = value.config;
    if (
      !config ||
      !projectExists(config.project) ||
      !uniqueIds(config.accountIds, 20) ||
      !uniqueIds(config.sourceIds, 3) ||
      ![undefined, "selected", "all"].includes(config.driveMode) ||
      !text(config.reporter, 40) ||
      !validReporterAliases(config.reporterAliases) ||
      /[\u0000-\u001f]/.test(config.reporter) ||
      ((config.sourceIds.length || config.driveMode === "all") &&
        !config.reporter.trim()) ||
      !(config.driveScope === null || config.driveScope === scope.drive)
    )
      invalid();
    entries.set("automation:config", {
      ...pick(config, configFields),
      enabled: false,
      revision: crypto.randomUUID(),
    });
  }
  for (const record of value.records) {
    if (
      !record ||
      !projectExists(record.project) ||
      typeof record.candidateId !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.candidateId) ||
      typeof record.operationId !== "string" ||
      !/^[a-f0-9-]{36}$/.test(record.operationId) ||
      !text(record.title, 1024) ||
      !text(record.body, 65536) ||
      !Number.isSafeInteger(record.createdAt) ||
      record.createdAt < 0
    )
      invalid();
    const key = registrationPrefix + record.project + ":" + record.candidateId;
    if (entries.has(key)) invalid();
    entries.set(key, {
      ...pick(record, recordFields),
      phase: "unknown",
      lastCheckedAt: null,
    });
  }
  return entries;
}
