// 誤って選択した認証ファイルをアップロードする前に、ブラウザー内で拒否する。
export function assertBackupEnvelope(value) {
  if (value?.format === "personal-dashboard-scheduled-backup")
    throw Error("Driveの自動保存ファイルです。下の手動復元には使えません。USBの復旧鍵と組み合わせ、PCの分離環境で確認してください。送信していません。");
  if (value?.format === "personal-dashboard-recovery-key")
    throw Error("復旧鍵はPCでのみ使用します。この画面には読み込めません。送信していません。");
  const message =
    "このアプリのバックアップJSONを選択してください。認証・設定ファイルは送信できません。";
  const keys = new Set([
    "version",
    "ownerId",
    "createdAt",
    "scope",
    "tasks",
    "drive",
    "driveGroups",
    "driveGroupDisplay",
    "driveMeetings",
    "weeklySettings",
    "agenda",
    "noteTaskLinks",
    "automation",
    "documents",
    "taskPresentation",
  ]);
  if (
    !value ||
    ![1, 2, 3, 4].includes(value.version) ||
    typeof value.ownerId !== "string" ||
    !value.scope ||
    !Array.isArray(value.tasks) ||
    Object.keys(value).some((key) => !keys.has(key))
  )
    throw Error(message);
  function inspect(item, depth = 0) {
    if (!item || typeof item !== "object") return;
    if (depth > 20) throw Error(message);
    for (const [key, child] of Object.entries(item)) {
      if (/token|secret|cookie|session|credential/i.test(key))
        throw Error(message);
      inspect(child, depth + 1);
    }
  }
  inspect(value);
}
