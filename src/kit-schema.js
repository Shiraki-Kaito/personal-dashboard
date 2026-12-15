import { InputError } from "./sync.js";
export const kitMaximumBytes = 64 * 1024;
export const kitFreshMs = 6 * 60 * 60_000; // 取得頻度は未確定。安全側の暫定鮮度上限。
const fail = () => {
  throw new InputError("KIT取込の形式・日時・取得範囲を確認してください");
};
const object = (value, keys) => {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    fail();
};
const text = (value, maximum) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= maximum &&
  !/[\u0000-\u001f]/.test(value);
export const kitId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
export function kitDate(value) {
  return (
    typeof value === "string" &&
    /^20\d\d-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function kitInstant(value) {
  if (
    typeof value !== "string" ||
    !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/.test(value)
  )
    return false;
  const stamp = Date.parse(value);
  return (
    Number.isFinite(stamp) &&
    new Date(stamp + 9 * 3_600_000).toISOString().slice(0, 19) ===
      value.slice(0, 19)
  );
}
export function validateKitEnvelope(value) {
  object(value, [
    "version",
    "source",
    "runId",
    "sequence",
    "collectedAt",
    "range",
    "outcome",
    "errorCode",
    "assignments",
    "verification",
  ]);
  if (
    ![1, 2].includes(value.version) ||
    !kitId(value.source) ||
    !kitId(value.runId) ||
    !Number.isSafeInteger(value.sequence) ||
    value.sequence < 1 ||
    !kitInstant(value.collectedAt)
  )
    fail();
  object(value.range, ["from", "to"]);
  if (
    !kitDate(value.range.from) ||
    !kitDate(value.range.to) ||
    value.range.from > value.range.to ||
    Date.parse(value.range.to) - Date.parse(value.range.from) > 366 * 86400000
  )
    fail();
  if (
    !["complete", "partial", "failed"].includes(value.outcome) ||
    !Array.isArray(value.assignments) ||
    value.assignments.length > 200
  )
    fail();
  if (
    ![
      "none",
      "vpn",
      "login",
      "timeout",
      "parse",
      "pagination",
      "identity",
      "unknown",
    ].includes(value.errorCode)
  )
    fail();
  if (
    value.outcome === "failed" &&
    (!value.errorCode || value.errorCode === "none" || value.assignments.length)
  )
    fail();
  if (value.outcome === "complete" && value.errorCode !== "none") fail();
  if (
    value.version === 1 &&
    (value.verification !== undefined || value.errorCode === "identity")
  )
    fail();
  if (value.version === 2) {
    object(value.verification, ["readComplete", "unresolvedIdentityCount"]);
    const unresolved = value.verification.unresolvedIdentityCount;
    if (
      value.verification.readComplete !== true ||
      !Number.isSafeInteger(unresolved) ||
      unresolved < 0 ||
      unresolved > 200 ||
      !(
        (value.outcome === "complete" && unresolved === 0) ||
        (value.outcome === "partial" &&
          value.errorCode === "identity" &&
          unresolved > 0)
      ) ||
      value.assignments.some((row) => !row?.identity)
    )
      fail();
  }
  const ids = new Set();
  for (const row of value.assignments) {
    object(row, [
      "identity",
      "course",
      "title",
      "type",
      "startsAt",
      "deadline",
      "state",
      "statusText","formats","formatCheckedAt",
    ]);
    if ("formats" in row || "formatCheckedAt" in row) {
      if (!row.identity || row.type !== "レポート課題" || !Number.isSafeInteger(row.formatCheckedAt) ||
          row.formatCheckedAt <= 0 || !Array.isArray(row.formats) || row.formats.length > 7 ||
          row.formats.some(format => !["PDF","DOCX","PPTX","XLSX","ZIP","CSV","TXT"].includes(format))) fail();
    }
    if (
      row.state === "unsubmitted" &&
      !/^(未提出|Not submitted)$/i.test(row.statusText || "")
    )
      fail();
    if (
      row.state === "submitted" &&
      !/^(提出済|提出済み|Submitted)$/i.test(row.statusText || "")
    )
      fail();
    if (
      !text(row.course, 180) ||
      !text(row.title, 180) ||
      !text(row.type, 60) ||
      !text(row.statusText, 100) ||
      !["unsubmitted", "submitted", "unknown"].includes(row.state)
    )
      fail();
    if (
      (row.startsAt !== null && !kitInstant(row.startsAt)) ||
      (row.deadline !== null && !kitInstant(row.deadline)) ||
      (row.startsAt && row.deadline && row.startsAt > row.deadline)
    )
      fail();
    if (row.identity !== null) {
      object(row.identity, ["termId", "courseId", "assignmentId"]);
      if (
        !["termId", "courseId", "assignmentId"].every((key) =>
          kitId(row.identity[key]),
        )
      )
        fail();
      const id = JSON.stringify(
        ["termId", "courseId", "assignmentId"].map((key) => row.identity[key]),
      );
      if (ids.has(id)) fail();
      ids.add(id);
    }
  }
  if (new TextEncoder().encode(JSON.stringify(value)).length > kitMaximumBytes)
    fail();
  return value;
}

// v2は全範囲の読取完了と、ID未確定項目だけを除外したことを別々に証明する。
// 呼び出し前にvalidateKitEnvelopeで構造を検証する。
export function kitSnapshotUsable(value) {
  return (
    value?.outcome === "complete" ||
    (value?.version === 2 &&
      value.outcome === "partial" &&
      value.errorCode === "identity" &&
      value.verification?.readComplete === true &&
      value.verification.unresolvedIdentityCount > 0)
  );
}
