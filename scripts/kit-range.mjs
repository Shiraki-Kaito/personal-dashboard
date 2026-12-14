import { kitDate } from "../src/kit-schema.js";
import { assignmentKey } from "./kit-local-state.mjs";
export const rangeQueryLimit = 7; // Bound university load and the seven-minute job deadline.
export function defaultKitRange(now = Date.now()) {
  const today = now + 9 * 3600000;
  const date = (n) => new Date(today + n * 86400000).toISOString().slice(0, 10);
  return { from: date(-30), to: date(60) };
}
export async function collectKitRange(
  range,
  read,
  { limit = rangeQueryLimit, now = Date.now } = {},
) {
  if (
    !kitDate(range.from) ||
    !kitDate(range.to) ||
    range.from > range.to ||
    Date.parse(range.to) - Date.parse(range.from) > 366 * 86400000
  )
    throw Error("Invalid range");
  const pending = [range],
    completed = [],
    unresolved = [],
    items = new Map();
  let queries = 0;
  const deadline = now() + 300000;
  while (pending.length && queries < limit && now() < deadline) {
    const part = pending.shift();
    queries++;
    try {
      const data = await read(part);
      if (
        !data.complete ||
        data.failedCourses !== 0 ||
        data.count !== data.assignments?.length
      )
        throw Error("Incomplete range");
      const local = new Set();
      for (const row of data.assignments) {
        const key = assignmentKey(row);
        if (local.has(key)) throw Error("Duplicate ID");
        local.add(key);
        if (
          items.has(key) &&
          JSON.stringify(items.get(key)) !== JSON.stringify(row)
        )
          throw Error("Conflicting snapshots");
      }
      for (const row of data.assignments) items.set(assignmentKey(row), row);
      completed.push(part);
    } catch (error) {
      if (error.code === "KIT_RANGE_LIMIT" && part.from < part.to) {
        const first = Date.parse(part.from),
          last = Date.parse(part.to);
        const mid =
          first + Math.floor((last - first) / 86400000 / 2) * 86400000;
        pending.unshift(
          { from: part.from, to: new Date(mid).toISOString().slice(0, 10) },
          {
            from: new Date(mid + 86400000).toISOString().slice(0, 10),
            to: part.to,
          },
        );
      } else
        unresolved.push({
          ...part,
          reason:
            error.code === "KIT_RANGE_LIMIT"
              ? "single-day-limit"
              : "unverified",
        });
    }
  }
  unresolved.push(...pending.map((part) => ({ ...part, reason: "budget" })));
  return {
    identityProfile: "native-v1",
    complete: unresolved.length === 0,
    failedCourses: unresolved.length,
    count: items.size,
    assignments: [...items.values()],
    coverage: {
      requested: range,
      completed,
      unresolved,
      queries,
      scope: "portal-default-types",
    },
  };
}
