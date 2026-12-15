import { readFile, writeFile, rename } from "node:fs/promises";
import { assignmentKey, validateLocalAssignment } from "./kit-local-state.mjs";
export const maximumStateBytes = 10 * 1024 * 1024;
// Keep task records; refuse growth beyond the limit instead of silently deleting them.
export function parseLocalState(text) {
  if (Buffer.byteLength(text) > maximumStateBytes) throw Error("capacity");
  const state = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (
    !state ||
    Object.keys(state).some(
      (k) =>
        ![
          "version",
          "items",
          "history",
          "lastAttempt",
          "lastSuccess",
          "error",
          "changes",
          "omittedChanges",
          "coverage",
          "supplemental",
        ].includes(k),
    )
  )
    throw Error("unknown field");
  if (
    state?.version !== 1 ||
    !state.items ||
    typeof state.items !== "object" ||
    Array.isArray(state.items) ||
    !Array.isArray(state.history)
  )
    throw Error("format");
  if (
    state.history.length > 168 ||
    (state.changes &&
      (!Array.isArray(state.changes) || state.changes.length > 1000))
  )
    throw Error("history-limit");
  for (const [key, item] of Object.entries(state.items)) {
    validateLocalAssignment(item.row);
    if (
      assignmentKey(item.row) !== key ||
      typeof item.firstSeen !== "string" ||
      typeof item.lastSeen !== "string"
    )
      throw Error("identity");
    if (
      Object.keys(item).some(
        (k) => !["row", "firstSeen", "lastSeen"].includes(k),
      ) ||
      Object.keys(item.row).some(
        (k) =>
          ![
            "identity",
            "course",
            "title",
            "type",
            "startsAt",
            "deadline",
            "status",
            "submitted",
            "identityReason","formats","formatCheckedAt","formatAttemptAt",
          ].includes(k),
      )
    )
      throw Error("unknown field");
  }
  if (
    state.omittedChanges !== undefined &&
    (!Number.isSafeInteger(state.omittedChanges) || state.omittedChanges < 0)
  )
    throw Error("invalid count");
  return state;
}
async function atomic(file, text) {
  await writeFile(file + ".tmp", text, { mode: 0o600 });
  await rename(file + ".tmp", file);
}
export async function saveLocalState(file, state) {
  const text = JSON.stringify(state);
  parseLocalState(text);
  let previous;
  try {
    previous = await readFile(file, "utf8");
    parseLocalState(previous);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  // Never overwrite the last successful backup with a failed poll snapshot.
  if (previous && !JSON.parse(previous.replace(/^\uFEFF/, "")).error)
    await atomic(file + ".previous", previous);
  await atomic(file, text);
}
