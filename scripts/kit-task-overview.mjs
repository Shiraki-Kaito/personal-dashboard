import { kitInstant } from "../src/kit-schema.js";

const upcomingWindowMs = 7 * 24 * 60 * 60 * 1000;

// 保存済み課題を表示用に分類する。提出状態や台帳は変更しない。
export function taskOverview(state, now = Date.now()) {
  if (!Number.isFinite(now)) throw Error("Invalid overview time");
  const groups = {
    overdue: [],
    upcoming: [],
    later: [],
    unknown: [],
    unverified: [],
  };
  for (const entry of Object.values(state.items || {})) {
    if (!state.lastSuccess || entry.lastSeen !== state.lastSuccess) {
      groups.unverified.push(entry);
      continue;
    }
    if (entry.row.submitted === true) continue;
    if (entry.row.submitted !== false || !kitInstant(entry.row.deadline)) {
      groups.unknown.push(entry);
      continue;
    }
    const deadline = Date.parse(entry.row.deadline);
    groups[
      deadline < now
        ? "overdue"
        : deadline <= now + upcomingWindowMs
          ? "upcoming"
          : "later"
    ].push(entry);
  }
  for (const entries of Object.values(groups)) {
    entries.sort((a, b) => {
      const date = (entry) =>
        kitInstant(entry.row.deadline)
          ? Date.parse(entry.row.deadline)
          : Infinity;
      return (
        date(a) - date(b) ||
        String(a.row.title).localeCompare(String(b.row.title), "ja")
      );
    });
  }
  return groups;
}
