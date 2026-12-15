import { kitId, kitInstant } from "../src/kit-schema.js";
import { kitAssignmentReference, kitCourseReference } from "./kit-identity.mjs";

export function assignmentKey(row) {
  const id = row.identity;
  if (!id || !["termId", "courseId", "assignmentId"].every((k) => kitId(id[k])))
    throw Error("identity");
  return [id.termId, id.courseId, id.assignmentId].join(":");
}

// Validate the same task contract at collection and backup-restoration boundaries.
export function validateLocalAssignment(row) {
  assignmentKey(row);
  if (row.formatAttemptAt !== undefined && !Number.isSafeInteger(row.formatAttemptAt)) throw Error("format check time");
  if (row.formats !== undefined || row.formatCheckedAt !== undefined) {
    if (!Number.isSafeInteger(row.formatCheckedAt) || !Array.isArray(row.formats) || row.formats.length > 7 ||
      row.formats.some(format => !["PDF","DOCX","PPTX","XLSX","ZIP","CSV","TXT"].includes(format))) throw Error("unverified format");
  }
  const submitted = ["提出済", "提出済み", "Submitted"].includes(row.status);
  if (
    !kitInstant(row.deadline) ||
    !["未提出", "Not submitted", "提出済", "提出済み", "Submitted"].includes(
      row.status,
    ) ||
    row.submitted !== submitted ||
    typeof row.title !== "string" ||
    !row.title.trim() ||
    (row.startsAt != null && !kitInstant(row.startsAt)) ||
    ["course", "type", "identityReason"].some(
      (k) => row[k] != null && typeof row[k] !== "string",
    ) ||
    Object.keys(row.identity).some(
      (k) => !["termId", "courseId", "assignmentId"].includes(k),
    )
  )
    throw Error("unverified row");
}

// A failed or partial poll preserves the last complete snapshot; disappearance is not completion.
export function mergeLocalPoll(previous, data, now) {
  const base = previous || { version: 1, items: {}, history: [] };
  if (base.version !== 1 || !base.items || !Array.isArray(base.history))
    throw Error("state");
  if (
    !data?.complete ||
    data.failedCourses !== 0 ||
    !Array.isArray(data.assignments) ||
    data.count !== data.assignments.length
  ) {
    return {
      ...base,
      lastAttempt: now,
      error: "incomplete",
      history: [...base.history, { at: now, ok: false }].slice(-168),
    };
  }
  const keys = data.assignments.map(assignmentKey);
  if (new Set(keys).size !== keys.length) throw Error("duplicate");
  const items = { ...base.items };
  const changes = [...(base.changes || [])];
  let added = 0,
    changed = 0;
  for (const row of data.assignments) {
    validateLocalAssignment(row);
    const key = assignmentKey(row),
      old = items[key];
    if (!old) added++;
    else if (JSON.stringify(old.row) !== JSON.stringify(row)) {
      changed++;
      const fields = {};
      for (const name of [
        "title",
        "deadline",
        "status",
        "submitted",
        "startsAt",
      ]) {
        if (old.row[name] !== row[name])
          fields[name] = {
            before: old.row[name] ?? null,
            after: row[name] ?? null,
          };
      }
      if (Object.keys(fields).length) changes.push({ key, at: now, fields });
    }
    items[key] = { row, firstSeen: old?.firstSeen || now, lastSeen: now };
  }
  return {
    version: 1,
    items,
    changes: changes.slice(-1000),
    omittedChanges:
      (base.omittedChanges || 0) + Math.max(0, changes.length - 1000),
    lastAttempt: now,
    lastSuccess: now,
    error: null,
    history: [
      ...base.history,
      { at: now, ok: true, added, changed, count: keys.length },
    ].slice(-168),
  };
}

// Compare normalized fields with the original displayed cells and the original course link arguments.
export function auditSourceRows(snapshot, courses, data) {
  let matched = 0;
  for (let i = 0; i < snapshot.rows.length; i++) {
    const raw = snapshot.rows[i],
      row = data.assignments[i];
    if (
      !row ||
      raw.cells[5] !== row.status ||
      raw.cells[4] !==
        row.deadline
          ?.replace("T", " ")
          .replaceAll("-", "/")
          .replace("+09:00", "")
    )
      throw Error("source mismatch");
    const id = row.identity;
    if (!id) throw Error("missing identity");
    const label =
      row.type === "ポートフォリオ" ? "達成度評価ポートフォリオ" : row.type;
    const links =
      courses
        .find((c) => c.action === raw.courseAction)
        ?.links.filter((l) => l.text === `【${label}】：${row.title}`) || [];
    const course = kitCourseReference(raw.courseAction);
    const reference =
      links.length === 1 && course
        ? kitAssignmentReference(links[0].href, course.termId, row.type)
        : null;
    if (
      links.length !== 1 ||
      !reference ||
      reference.termId !== id.termId ||
      reference.courseId !== id.courseId ||
      reference.assignmentId !== id.assignmentId
    )
      throw Error("source identity mismatch");
    if (row.submitted !== /^(提出済|提出済み|Submitted)$/.test(raw.cells[5]))
      throw Error("source state mismatch");
    matched++;
  }
  if (matched !== data.count) throw Error("source count mismatch");
  return {
    matched,
    deadlineMatched: matched,
    statusMatched: matched,
    identityMatched: matched,
  };
}
