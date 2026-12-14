// 通信障害、取得範囲の制限、未接続の保留を混同せず分類する。
export function healthCategory(source) {
  if (source.test) return "test";
  if (source.service === "slack" && source.state === "disconnected") return "deferred";
  if (["ok", "running", "queued"].includes(source.state)) return "normal";
  if (source.state === "limited") return "coverage";
  return "action";
}

export function healthCounts(sources, pending, jobs) {
  const counts = { action: 0, coverage: 0, deferred: 0, normal: 0, test: 0 };
  for (const source of sources) counts[healthCategory(source)]++;
  counts.action += pending.length + jobs.filter(job => job.delayed).length;
  return counts;
}

export function notificationWarning(monitoring, now) {
  if (monitoring.gmailRequired && !monitoring.gmail.connected)
    return monitoring.gmail.available ? "通知用Gmailを再接続してください" : "通知用Gmailのサーバー設定を確認してください";
  if (monitoring.cron?.overdue) return '毎時処理の完走を確認できません';
  const overdueMs = 2 * 60 * 60 * 1000; // 毎時送信の2回分
  const unresolved = monitoring.alerts.filter(item => !item.receivedAt && !item.acknowledgedAt && !item.recoveredAt && (
    ["unknown", "failed"].includes(item.status) ||
    (monitoring.gmailRequired && item.status==="accepted" && now-item.acceptedAt>=overdueMs) ||
    (item.status === "pending" && now - item.createdAt >= overdueMs)));
  return unresolved.length ? "到達を確認できない通知が" + unresolved.length + "件あります" : null;
}
