import { kitFreshMs, kitSnapshotUsable } from "./kit-schema.js";
import { kitDeadlineNeedsReview, kitRegistrationTypeAllowed } from "./kit-sources.js";

// 表示専用の候補整理。登録設定や登録台帳には触れない。
export function kitRegistrationPreview(state, now = Date.now()) {
  const cache = state?.cache;
  const at = Date.parse(cache?.collectedAt);
  const current = !!cache && !state.restored &&
    state.last?.runId === cache.runId && kitSnapshotUsable(cache) &&
    Number.isFinite(now) && now >= at && now - at <= kitFreshMs;
  const excluded = { submitted: 0, expired: 0, identity: 0, unknown: 0 };
  const candidates = [], review = [];
  for (const row of cache?.assignments || []) {
    if (!kitRegistrationTypeAllowed(row.type)) continue;
    if (!row.identity) { excluded.identity++; continue; }
    if (row.state === "submitted") { excluded.submitted++; continue; }
    if (row.deadline && Date.parse(row.deadline) <= now) { excluded.expired++; continue; }
    if (row.state !== "unsubmitted") { excluded.unknown++; continue; }
    const reason = !current ? "取得情報が古い、取得失敗、または復元後の確認待ちです"
      : kitDeadlineNeedsReview(row.title) ? "課題名の締切と提出受付終了の一致を確認してください"
      : !row.deadline ? "締切日時が未確定です" : null;
    const item = { key: JSON.stringify(row.identity), course: row.course, title: row.title, formats:row.formats, formatCheckedAt:row.formatCheckedAt, deadline: row.deadline, reason };
    (reason ? review : candidates).push(item);
  }
  const order = (a, b) => (Date.parse(a.deadline) || Infinity) - (Date.parse(b.deadline) || Infinity)
    || a.course.localeCompare(b.course, "ja") || a.title.localeCompare(b.title, "ja");
  candidates.sort(order); review.sort(order);
  return { registrationEnabled: false, current, evaluatedAt: new Date(now).toISOString(),
    candidates, review, excluded,
    held: state?.last?.unresolvedIdentityCount ?? cache?.verification?.unresolvedIdentityCount ?? 0 };
}
