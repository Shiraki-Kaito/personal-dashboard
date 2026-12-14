// 旧版の台帳にもある生成本文の固定行を利用する。表示の分類のみで登録資格にはしない。
export function isKitRegistration(record) {
  return typeof record?.body === "string" &&
    record.body.startsWith("ダッシュボードが元情報から抽出した対応事項です。\n\n提出締切（時刻付き）:") &&
    record.body.includes("\n\n根拠: https://navi.mars.kanazawa-it.ac.jp/portal/student\n\n");
}

export function historicalKitItem(record) {
  const deadline = record.body.match(/提出締切（時刻付き）: (\S+) \/ Asia\/Tokyo/)?.[1];
  return { id: record.candidateId, title: record.title, course: "登録時の記録",
    deadline: deadline && Number.isFinite(Date.parse(deadline)) ? deadline : null,
    registrationPhase: record.phase, checkedAt: record.lastCheckedAt || null,
    outsideScope: true };
}
